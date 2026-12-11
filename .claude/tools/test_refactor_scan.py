"""python -m pytest -q .claude/tools/test_refactor_scan.py  (tooling, not in the app's tests/)"""

import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from refactor_scan import (  # noqa: E402
    format_index,
    format_report,
    index,
    level_limits,
    plan_budget,
    reach_of,
    scan,
    tokens,
)

NORM = '''def _norm(value: object) -> str:
    """Lowercase, trimmed id."""
    return str(value or "").strip().lower()


def scope_key(tenant_id, client_id, kind):
    key = f"{tenant_id}:{_norm(client_id)}:{kind}"
    return key.replace(" ", "_").strip(":").lower()[:120]
'''
# A copy of an existing helper under a new name (a real `_id` case), plus leftovers.
NEW = '''from app.services.scope import scope_key


def _id(value: object) -> str:
    return str(value or "").strip().lower()


def build_key(tenant_id, client_id, kind):
    key = f"{tenant_id}:{_id(client_id)}:{kind}"
    return key.replace(" ", "_").strip(":").lower()[:120]


def never_called(x):
    return x + 1


@router.get("/x")
def route():
    return scope_key(1, 2, 3) + build_key(1, 2, 3)
'''
BLOCK = '''def {name}(rows):
    out = []
    for r in rows:
        if r["n"] > 10:
            out.append(r["id"].upper())
        elif r["n"] > 5:
            out.append(r["id"].lower())
        else:
            out.append(r["id"].strip())
    return ",".join(sorted(x for x in out if x))
'''


def repo(tmp: Path, base: dict, change: dict) -> str:
    def put(files):
        for f, text in files.items():
            (tmp / f).parent.mkdir(parents=True, exist_ok=True)
            (tmp / f).write_text(text, encoding="utf-8")

    def g(*a):
        subprocess.run(["git", "-C", str(tmp), *a], check=True, capture_output=True)

    g("init", "-q")
    g("config", "user.email", "test@example.com")
    g("config", "user.name", "test")
    put(base)
    g("add", "-A")
    g("commit", "-qm", "base")
    put(change)
    return str(tmp)


def test_tokens_normalize_names_and_strings():
    assert [t for t, _ in tokens('x = foo("a")')] == ["ID", "=", "ID", "(", "STR", ")"]


def test_finds_reuse_unused_and_copies_only_in_the_change(tmp_path):
    d = repo(
        tmp_path,
        {"app/services/scope.py": NORM, "app/old/a.py": BLOCK.format(name="old_a"),
         "app/old/b.py": BLOCK.format(name="old_b")},
        {"app/services/jobs.py": NEW, "app/services/copy.py": BLOCK.format(name="copy_of_a")},
    )
    r = scan(d)
    assert any(x["name"] == "_id" and x["like"]["name"] == "_norm" for x in r["reuse"]), r["reuse"]
    assert any(x["name"] == "build_key" and x["like"]["name"] == "scope_key" for x in r["reuse"]), r["reuse"]
    assert not any(x["name"] == "route" for x in r["reuse"])  # decorated: a route, not a helper
    assert sorted(u["name"] for u in r["unused"]) == ["copy_of_a", "never_called"]
    assert any("app/services/copy.py" in (c["a"]["file"], c["b"]["file"]) for c in r["copies"])
    assert not any(c["a"]["file"].startswith("app/old/") and c["b"]["file"].startswith("app/old/")
                   for c in r["copies"])
    assert {"_id", "build_key", "never_called"} <= set(
        next(p["names"] for p in r["pure"] if p["file"] == "app/services/jobs.py"))
    assert "## New code that looks like an existing helper" in format_report(r, d)


def test_clean_tree_reports_nothing(tmp_path):
    r = scan(repo(tmp_path, {"app/services/scope.py": NORM}, {}))
    assert r["totals"]["files"] == 0
    assert (r["reuse"], r["copies"], r["unused"]) == ([], [], [])


def test_long_function_and_file_only_when_the_change_caused_them(tmp_path):
    def long(name, n):
        return f"def {name}():\n" + "    v = 1\n" * n + "    return v\n"

    old = long("already_long", 70) + "\n" * 250
    r = scan(repo(tmp_path, {"app/old.py": old},
                  {"app/new.py": long("new_long", 70), "app/old.py": old + "# one more\n"}))
    assert [f["name"] for f in r["long_functions"]] == ["new_long"]
    assert r["long_files"] == []  # old.py was over 300 before the change


def test_level_widens_the_reach_and_keeps_the_size_report(tmp_path):
    # The change edits one line inside use.py. Its neighbour lib.py (imported by it) has a
    # pre-existing unused function; other.py in the same folder and far.py elsewhere too.
    use = "from app.a.lib import used\n\n\ndef run():\n    return used() + {n}\n\n\ndef idle():\n    return 0\n"
    d = repo(
        tmp_path,
        {
            "app/a/use.py": use.format(n=1),
            "app/a/lib.py": "def used():\n    return 1\n\n\ndef stale():\n    return 2\n",
            "app/a/other.py": "def lonely():\n    return 3\n",
            "app/b/far.py": "def far_away():\n    return 4\n",
        },
        {"app/a/use.py": use.format(n=2)},
    )

    def names(level):
        return sorted(u["name"] for u in scan(d, level)["unused"])

    assert names(5) == []  # the changed line defines nothing
    assert names(6) == ["idle", "run"]  # whole changed file
    assert names(7) == ["idle", "run", "stale"]  # plus the module it imports
    assert names(9) == ["idle", "lonely", "run", "stale"]  # plus its folder
    assert names(10) == ["far_away", "idle", "lonely", "run", "stale"]  # everything
    assert all(scan(d, lvl)["totals"]["code"] == 1 for lvl in (1, 5, 10))


def test_thresholds_loosen_with_the_level():
    assert level_limits(5)["clone_tokens"] == 40
    assert level_limits(6)["clone_tokens"] == 28
    assert level_limits(8)["reuse_score"] == 0.5
    assert level_limits(9)["reuse_score"] == 0.4
    assert reach_of(1) == reach_of(5) != reach_of(6)


def test_plan_file_budget_is_read_and_checked(tmp_path):
    plan = ("# Plan\n\n## File budget\n| file | job | max lines |\n|---|---|---|\n"
            "| `app/services/jobs.py` | reads | 3 |\n| app/schemas/jobs.py | schema | 50 |\n\n"
            "## Risks\n| app/x.py | not a budget | 1 |\n")
    change = {"app/services/jobs.py": "a = 1\nb = 2\nc = 3\nd = 4\n", "app/schemas/jobs.py": "x = 1\n",
              "plan.md": plan}
    d = repo(tmp_path, {"README.md": "x\n"}, change)
    r = scan(d, 5, str(tmp_path / "plan.md"))
    assert r["over_budget"] == [{"file": "app/services/jobs.py", "lines": 5, "max": 3}]
    assert "plan budget: app/services/jobs.py 5 lines (the plan allows 3)" in format_report(r, d)
    assert scan(d, 5)["over_budget"] == []


def test_budget_with_a_reuses_column_reads_the_last_cell_as_the_limit():
    plan = ("## File budget\n| file | job | reuses | max lines |\n|---|---|---|---|\n"
            "| `app/services/jobs.py` | reads | `scope_key`, `AccessScope` | 150 |\n| app/x.py | other | none | 80 |\n")
    assert plan_budget(plan) == [{"file": "app/services/jobs.py", "max": 150}, {"file": "app/x.py", "max": 80}]


def test_index_lists_public_functions_and_classes_not_tests_or_private(tmp_path):
    d = repo(tmp_path, {
        "app/services/scope.py": NORM + '\n\nasync def fetch_all(ids: list[str], *, size: int = 50):\n    """Fetch in bulk. Then more."""\n',
        "app/schemas/jobs.py": "class JobOut(BaseModel):\n    def label(self):\n        return 1\n\n    def _hidden(self):\n        return 2\n",
        "app/api/v1/endpoints/jobs.py": "def list_jobs():\n    return []\n",
        "tests/test_scope.py": "def test_x():\n    pass\n",
    }, {})
    rows = index(d)
    assert [f"{r['file']}:{r['line']} {r['text']}" for r in rows] == [
        "app/schemas/jobs.py:1 class JobOut(BaseModel): label",
        "app/services/scope.py:6 scope_key(tenant_id, client_id, kind)",
        "app/services/scope.py:11 async fetch_all(ids: list[str], *, size: int=50)",
    ]
    assert rows[2]["doc"] == "Fetch in bulk."
    assert [r["text"] for r in index(d, ["app/api"])] == ["list_jobs()"]
    assert format_index(rows, d).startswith(f"# Existing code to reuse: {d} (3 names in 2 files)\napp/schemas/jobs.py\n  1 class JobOut")
