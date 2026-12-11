"""List refactor candidates in one uncommitted Python change, so the refactorer acts on
a list instead of hunting for one. Read-only: it never edits a file.

    python .claude/tools/refactor_scan.py <worktree> [--level 1-10] [--plan <plan.md>] [--json]

The level (default 5) widens what it looks at; see level_limits() and reach_of().
Reports, within that reach: unused top-level names, blocks copied within the
change or from existing code, new functions that look like an existing helper (reuse),
functions and modules over the size limits, pure helpers (the old-vs-new check applies
to them), and added lines per file (for review chunks). Standard library only.
"""

from __future__ import annotations

import ast
import io
import json
import keyword
import re
import subprocess
import sys
import tokenize
from pathlib import Path

LIMITS = {
    "function_lines": 60,  # a longer function the change writes or mostly rewrites
    "file_lines": 300,  # a module the change pushes past this
    "clone_tokens": 40,  # identical token run (names and strings ignored) to count as a copy
    "reuse_min_tokens": 20,  # shorter new functions are not compared
    "reuse_gram": 4,  # token n-gram size for the reuse score
    "reuse_score": 0.5,  # share of a new function's n-grams found in one existing function
    "reuse_max_ratio": 3,  # ignore existing functions over 3x the new one's size
    "reuse_shared_names": 3,  # and the two must share this many real names...
    "reuse_shared_share": 0.25,  # ...and this share of the new function's names
}
ROOTS = ("app", "scripts", "tests")
IMPURE = {
    "session", "db", "request", "httpx", "requests", "open", "now", "utcnow", "time",
    "random", "uuid4", "environ", "getenv", "settings", "http_client", "commit",
    "execute", "print",
}


def is_test(p: str) -> bool:
    return p.startswith("tests/") or "/tests/" in p or Path(p).name.startswith("test_")


def git(d: str, *a: str) -> str:
    return subprocess.run(
        ["git", "-C", d, *a], capture_output=True, text=True, encoding="utf-8", errors="replace", check=True
    ).stdout


def changed_lines(d: str) -> dict[str, set[int]]:
    """rel path -> changed line numbers (new side), for every changed file."""
    out: dict[str, set[int]] = {}
    file = None
    for line in git(d, "diff", "HEAD", "-U0", "--no-color", "--no-ext-diff").split("\n"):
        if line.startswith("+++ "):
            file = None if line == "+++ /dev/null" else line[6:]
            if file:
                out[file] = set()
            continue
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", line)
        if m and file:
            start, n = int(m[1]), 1 if m[2] is None else int(m[2])
            out[file].update(range(start, start + n))
    for f in filter(None, git(d, "ls-files", "--others", "--exclude-standard").split("\n")):
        if f.startswith("factory/"):
            continue
        try:
            text = (Path(d) / f).read_text(encoding="utf-8", errors="replace")
            n = len(text.split("\n")) - (1 if text.endswith("\n") else 0)  # no line for the last newline
        except OSError:
            continue
        out[f] = set(range(1, n + 1))
    return {f: s for f, s in out.items() if s and not f.startswith("factory/")}


def tokens(src: str, first_line: int = 1) -> list[tuple[str, int]]:
    """(normalized token, line): names -> ID, strings -> STR; comments and layout dropped."""
    out = []
    try:
        for t in tokenize.generate_tokens(io.StringIO(src).readline):
            if t.type in (tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT,
                          tokenize.DEDENT, tokenize.ENDMARKER):
                continue
            s = t.string
            if t.type == tokenize.NAME and not keyword.iskeyword(s):
                s = "ID"
            elif t.type == tokenize.STRING or tokenize.tok_name.get(t.type) == "FSTRING_MIDDLE":
                s = "STR"
            out.append((s, first_line + t.start[0] - 1))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        pass
    return out


def raw_names(src: str) -> set[str]:
    """The real (not normalized) names a function uses, keywords and builtins left out."""
    return {n for n in re.findall(r"[A-Za-z_]\w*", src) if not keyword.iskeyword(n)} - {
        "self", "cls", "None", "True", "False", "str", "int", "dict", "list", "set", "len", "return"}


def shares_names(a: str, b: str, limits: dict) -> bool:
    na, nb = raw_names(a), raw_names(b)
    common = len(na & nb)
    return common >= limits["reuse_shared_names"] and common >= limits["reuse_shared_share"] * len(na)


def grams(toks: list[tuple[str, int]], n: int) -> set[str]:
    return {" ".join(x[0] for x in toks[i:i + n]) for i in range(len(toks) - n + 1)}


def parse(rel: str, text: str) -> dict:
    lines = text.split("\n")
    info = {"text": text, "lines": len(lines), "fns": [], "top": []}
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return info
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            info["fns"].append({
                "name": node.name, "file": rel, "start": node.lineno, "end": node.end_lineno,
                "text": "\n".join(lines[node.lineno - 1:node.end_lineno]),
                "async": isinstance(node, ast.AsyncFunctionDef),
                "decorated": bool(node.decorator_list),
                "names": {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
                | {n.attr for n in ast.walk(node) if isinstance(n, ast.Attribute)},
            })
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            info["top"].append({"name": node.name, "line": node.lineno, "decorated": bool(node.decorator_list)})
        elif isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for t in targets:
                if isinstance(t, ast.Name):
                    info["top"].append({"name": t.id, "line": node.lineno, "decorated": False})
    top_level = {(f["name"], f["line"]) for f in info["top"]}
    for fn in info["fns"]:
        fn["top"] = (fn["name"], fn["start"]) in top_level or any(
            fn["name"] == n and fn["start"] - 5 <= ln <= fn["start"] for n, ln in top_level
        )
    return info


def pick(fn: dict) -> dict:
    return {k: fn[k] for k in ("file", "start", "end", "name")}


def level_limits(level: int = 5) -> dict:
    """From level 6 up, smaller copies are reported; from 9 up, weaker reuse matches too."""
    return {**LIMITS, "clone_tokens": 28 if level >= 6 else LIMITS["clone_tokens"],
            "reuse_score": 0.4 if level >= 9 else LIMITS["reuse_score"]}


def reach_of(level: int = 5) -> str:
    if level >= 10:
        return "all of app/ and scripts/"
    if level >= 9:
        return "the folders of the changed files"
    if level >= 7:
        return "the changed files and the modules they import or are imported by"
    if level >= 6:
        return "whole changed files"
    return "the changed lines"


def module_file(mod: str, files: set) -> str | None:
    """`app.services.orders` -> `app/services/orders.py` (or its package __init__)."""
    base = mod.replace(".", "/")
    for cand in (f"{base}.py", f"{base}/__init__.py"):
        if cand in files:
            return cand
    return None


def imports_of(rel: str, text: str, files: set) -> set:
    """Files under the repo that `rel` imports (absolute `app.` imports and relative ones)."""
    out = set()
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return out
    pkg = rel.rsplit("/", 1)[0].replace("/", ".")
    for node in ast.walk(tree):
        mods = []
        if isinstance(node, ast.Import):
            mods = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:
                parts = pkg.split(".")
                parts = parts[: len(parts) - (node.level - 1)] if node.level > 1 else parts
                base = ".".join([*parts, base] if base else parts)
            mods = [base] + [f"{base}.{a.name}" for a in node.names]
        for m in mods:
            f = module_file(m, files)
            if f:
                out.add(f)
    return out


def widen(added: dict, info: dict, files: list, level: int) -> dict:
    """Widen the lines the scan treats as in the change to the level's reach."""
    if level <= 5:
        return added
    scope = {f for f in added if f in info and not is_test(f)}
    if level >= 10:
        scope = {f for f in files if not is_test(f)}
    elif level >= 9:
        dirs = {f.rsplit("/", 1)[0] for f in scope}
        scope = {f for f in files if f.rsplit("/", 1)[0] in dirs and not is_test(f)}
    elif level >= 7:
        fileset = set(files)
        core = set(scope)
        for f in core:
            scope |= imports_of(f, info[f]["text"], fileset)
        for g, i in info.items():
            if not is_test(g) and imports_of(g, i["text"], fileset) & core:
                scope.add(g)
    out = dict(added)
    for f in scope:
        if not is_test(f):
            out[f] = set(range(1, info[f]["lines"] + 1))
    return out


def plan_budget(plan_text: str) -> list[dict]:
    """The `## File budget` table of a plan: `| file | job | max lines |` rows."""
    parts = re.split(r"^## File budget[^\n]*$", plan_text, maxsplit=1, flags=re.M)
    if len(parts) < 2:
        return []
    out = []
    for line in re.split(r"^## ", parts[1], maxsplit=1, flags=re.M)[0].split("\n"):
        cells = [c.strip() for c in line.split("|") if c.strip()]
        if len(cells) < 2:
            continue
        file = cells[0].replace("`", "")
        digits = re.sub(r"\D", "", cells[-1])
        if digits and int(digits) > 0 and re.search(r"[./]", file):
            out.append({"file": file, "max": int(digits)})
    return out


def scan(d: str, level: int = 5, plan: str | None = None) -> dict:
    limits = level_limits(level)
    added = changed_lines(d)  # what the change adds: sizes and limits use this
    files = sorted(
        str(p.relative_to(d)).replace("\\", "/")
        for r in ROOTS if (Path(d) / r).is_dir()
        for p in (Path(d) / r).rglob("*.py")
        if "__pycache__" not in p.parts
    )
    info = {f: parse(f, (Path(d) / f).read_text(encoding="utf-8", errors="replace")) for f in files}
    changed = widen(added, info, files, level)  # what the scan looks at

    # Unused top-level names the change adds (decorated ones are used by their decorator).
    unused = []
    for f, lines in changed.items():
        i = info.get(f)
        if not i or is_test(f):
            continue
        for t in i["top"]:
            name = t["name"]
            if t["line"] not in lines or t["decorated"] or name.startswith("__") or name == "router":
                continue
            word = re.compile(rf"\b{re.escape(name)}\b")
            elsewhere = any(word.search(o["text"]) for g, o in info.items() if g != f)
            local = len(word.findall(i["text"])) > 1
            if not elsewhere and not local:
                unused.append({"file": f, "line": t["line"], "name": name})

    def fn_changed(fn: dict) -> int:
        lines = changed.get(fn["file"], set())
        return sum(1 for ln in range(fn["start"], fn["end"] + 1) if ln in lines)

    code_fns = [fn for i in info.values() for fn in i["fns"] if not is_test(fn["file"])]
    long_fns, new_fns, old_fns = [], [], []
    for fn in code_fns:
        n, length = fn_changed(fn), fn["end"] - fn["start"] + 1
        if n * 4 >= length and length > limits["function_lines"]:
            long_fns.append({**pick(fn), "lines": length, "limit": limits["function_lines"], "changed_lines": n})
        (new_fns if n * 2 >= length else old_fns).append(fn)

    # Reuse: a function whose token n-grams are mostly found in one other function.
    # Up to level 5: new code against existing code. Levels 6-8: code the change adds
    # against any other function. From 9 up: anything in reach against anything.
    # Each pair is listed once.
    k = limits["reuse_gram"]
    pool = code_fns if level >= 6 else old_fns
    old_grams = [(fn, grams(tokens(fn["text"]), k)) for fn in pool
                 if fn["file"].startswith("app/") and not fn["decorated"]]
    seen_pairs: set = set()
    reuse = []

    def added_to(fn: dict) -> bool:
        lines = added.get(fn["file"], set())
        return any(ln in lines for ln in range(fn["start"], fn["end"] + 1))

    source = new_fns if level >= 9 or level <= 5 else [fn for fn in code_fns if added_to(fn)]
    for fn in source:
        toks = tokens(fn["text"])
        if len(toks) < limits["reuse_min_tokens"] or fn["decorated"]:
            continue
        g = grams(toks, k)
        best = None
        for ofn, og in old_grams:
            if ofn is fn or (ofn["file"], ofn["start"], fn["file"], fn["start"]) in seen_pairs:
                continue
            if len(og) < len(g) / 4 or len(og) > len(g) * limits["reuse_max_ratio"]:
                continue
            score = len(g & og) / len(g)
            if (score >= limits["reuse_score"] and (not best or score > best[0])
                    and shares_names(fn["text"], ofn["text"], limits)):
                best = (score, ofn)
        if best:
            seen_pairs.add((fn["file"], fn["start"], best[1]["file"], best[1]["start"]))
            reuse.append({**pick(fn), "like": pick(best[1]), "score": round(best[0], 2)})

    # Copied blocks: a run of >= clone_tokens identical normalized tokens, one side in the change.
    w = limits["clone_tokens"]
    ftoks: dict[str, list] = {}
    index: dict[str, list] = {}
    for f, i in info.items():
        if is_test(f):
            continue
        toks = tokens(i["text"])
        ftoks[f] = toks
        for j in range(len(toks) - w + 1):
            index.setdefault(" ".join(x[0] for x in toks[j:j + w]), []).append((f, j))
    pairs: dict[tuple, dict] = {}
    for f, lines in changed.items():
        toks = ftoks.get(f)
        if not toks:
            continue
        for j in range(len(toks) - w + 1):
            if toks[j][1] not in lines:
                continue
            for of, oj in index.get(" ".join(x[0] for x in toks[j:j + w]), []):
                if of == f and abs(oj - j) < w:
                    continue
                (af, ai), (bf, bi) = sorted([(f, j), (of, oj)])
                ta, tb = ftoks[af], ftoks[bf]
                p = pairs.setdefault((af, bf, ai - bi), {
                    "a": {"file": af, "from": ta[ai][1], "to": ta[ai + w - 1][1]},
                    "b": {"file": bf, "from": tb[bi][1], "to": tb[bi + w - 1][1]}, "tokens": 0,
                })
                p["a"]["from"] = min(p["a"]["from"], ta[ai][1])
                p["a"]["to"] = max(p["a"]["to"], ta[ai + w - 1][1])
                p["b"]["from"] = min(p["b"]["from"], tb[bi][1])
                p["b"]["to"] = max(p["b"]["to"], tb[bi + w - 1][1])
                p["tokens"] += 1

    def near(x: dict, y: dict) -> bool:
        return x["file"] == y["file"] and x["from"] <= y["to"] + 3 and y["from"] <= x["to"] + 3

    copies: list[dict] = []
    for p in sorted(pairs.values(), key=lambda p: -p["tokens"]):
        m = next((c for c in copies if near(c["a"], p["a"]) and near(c["b"], p["b"])), None)
        if not m:
            copies.append(p)
            continue
        for s in ("a", "b"):
            m[s]["from"] = min(m[s]["from"], p[s]["from"])
            m[s]["to"] = max(m[s]["to"], p[s]["to"])
        m["tokens"] = max(m["tokens"], p["tokens"])

    long_files, size, pure = [], [], []
    for f, lines in sorted(added.items()):
        kind = "tests" if is_test(f) else "sql" if f.endswith(".sql") else "docs" if f.endswith(".md") else "code"
        size.append({"file": f, "added": len(lines), "kind": kind})
        i = info.get(f)
        if i and not is_test(f) and i["lines"] > limits["file_lines"] >= i["lines"] - len(lines):
            long_files.append({"file": f, "lines": i["lines"], "added": len(lines)})
    for f in sorted(changed):
        i = info.get(f)
        if not i or is_test(f):
            continue
        names = [
            fn["name"] for fn in i["fns"]
            if fn["top"] and not fn["async"] and not fn["decorated"] and fn_changed(fn) > 0
            and not (fn["names"] & IMPURE) and f.startswith("app/")
        ]
        if names:
            pure.append({"file": f, "names": names})
    size.sort(key=lambda s: -s["added"])
    over_budget = []
    if plan and Path(plan).is_file():
        for b in plan_budget(Path(plan).read_text(encoding="utf-8", errors="replace")):
            f = Path(d) / b["file"]
            if f.is_file():
                n = len(f.read_text(encoding="utf-8", errors="replace").split("\n"))
                if n > b["max"]:
                    over_budget.append({"file": b["file"], "lines": n, "max": b["max"]})

    def total(kind: str) -> int:
        return sum(s["added"] for s in size if s["kind"] == kind)

    return {
        "level": level,
        "reach": reach_of(level),
        "limits": limits,
        "totals": {"files": len(size), "code": total("code"), "tests": total("tests"), "sql": total("sql"), "docs": total("docs")},
        "unused": unused, "copies": copies, "reuse": reuse, "long_functions": long_fns,
        "long_files": long_files, "over_budget": over_budget, "pure": pure, "size": size,
    }


def format_report(r: dict, d: str) -> str:
    lim, t = r["limits"], r["totals"]
    out = [f"# Refactor scan: {d}",
           f"Level {r['level']}: looks at {r['reach']}",
           f"Changed: {t['files']} files (+{t['code']} code, +{t['tests']} tests, +{t['sql']} sql, +{t['docs']} docs lines)"]

    def sec(title: str, rows: list[str]) -> None:
        out.extend(["", f"## {title} ({len(rows)})", *(rows or ["- none"])])

    sec("Unused names", [f"- {u['file']}:{u['line']} `{u['name']}` — no use anywhere: remove" for u in r["unused"]])
    by_pair: dict[str, list[str]] = {}
    for c in r["copies"]:
        by_pair.setdefault(f"{c['a']['file']} ≈ {c['b']['file']}", []).append(
            f"{c['a']['from']}-{c['a']['to']} ≈ {c['b']['from']}-{c['b']['to']} ({c['tokens'] + lim['clone_tokens'] - 1} tokens)")
    shown = 30 if r["level"] >= 6 else 12
    if len(by_pair) > shown:
        out.extend(["", f"(copied blocks: showing the {shown} largest of {len(by_pair)} file pairs)"])
    sec(f"Copied blocks (>= {lim['clone_tokens']} tokens alike; names and strings ignored)", [
        f"- {k}: {'; '.join(v[:4])}{f'; +{len(v) - 4} more' if len(v) > 4 else ''}"
        for k, v in list(by_pair.items())[:shown]])
    sec("New code that looks like an existing helper (reuse it?)", [
        f"- {x['file']}:{x['start']} `{x['name']}` ≈ {x['like']['file']}:{x['like']['start']} `{x['like']['name']}` (score {x['score']})"
        for x in r["reuse"]])
    sec("Over the limits", [
        *(f"- function {f['file']}:{f['start']} `{f['name']}` {f['lines']} lines (limit {f['limit']}; {f['changed_lines']} changed)"
          for f in r["long_functions"]),
        *(f"- file {f['file']} {f['lines']} lines (limit {lim['file_lines']}; +{f['added']})" for f in r["long_files"]),
        *(f"- plan budget: {f['file']} {f['lines']} lines (the plan allows {f['max']})" for f in r["over_budget"]),
    ])
    sec("Pure helpers (the old-vs-new check applies if you change them)",
        [f"- {p['file']}: {', '.join(p['names'])}" for p in r["pure"]])
    sec("Added lines by file (for review chunks)", [f"- {s['file']} +{s['added']} ({s['kind']})" for s in r["size"]])
    return "\n".join(out)


def _one_line(s: str, n: int) -> str:
    t = " ".join(s.split())
    return t if len(t) <= n else t[: n - 1] + "…"


def _doc(node: ast.AST) -> str:
    doc = ast.get_docstring(node) or ""
    return _one_line(re.split(r"(?<=\.)\s|\n\s*\n", doc.strip())[0], 90) if doc else ""


INDEX_DEFAULT = ["app/services", "app/core", "app/schemas", "app/models", "app/api/deps.py"]


def index(d: str, folders: list[str] | None = None) -> list[dict]:
    """Existing code a plan can reuse instead of writing it again: every public
    top-level function and class under the given folders, as `name(args)` or
    `class Name(bases)` with the first sentence of its docstring. Tests are left out. By
    default the endpoint modules are left out too (their routes are rarely reused, and
    with them the list passes what one shell call shows); name `app/api` to add them.
    The planner reads it before it sets the file budget."""
    roots = [f.replace("\\", "/").rstrip("/") for f in (folders or INDEX_DEFAULT)]
    rows = []
    for path in sorted(Path(d).rglob("*.py")):
        rel = path.relative_to(d).as_posix()
        if is_test(rel) or not any(rel == r or rel.startswith(r + "/") for r in roots):
            continue
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except (SyntaxError, UnicodeDecodeError):
            continue
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("_"):
                prefix = "async " if isinstance(node, ast.AsyncFunctionDef) else ""
                text = f"{prefix}{node.name}({_one_line(ast.unparse(node.args), 80)})"
            elif isinstance(node, ast.ClassDef) and not node.name.startswith("_"):
                bases = ", ".join(ast.unparse(b) for b in node.bases)
                methods = [m.name for m in node.body
                           if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and not m.name.startswith("_")]
                text = f"class {node.name}({_one_line(bases, 40)})" + (f": {_one_line(', '.join(methods), 80)}" if methods else "")
            else:
                continue
            rows.append({"file": rel, "line": node.lineno, "text": text, "doc": _doc(node)})
    return rows


def format_index(rows: list[dict], d: str) -> str:
    files = list(dict.fromkeys(r["file"] for r in rows))
    out = [f"# Existing code to reuse: {d} ({len(rows)} names in {len(files)} files)"]
    for f in files:
        out.append(f)
        out.extend(f"  {r['line']} {r['text']}" + (f" — {r['doc']}" if r["doc"] else "") for r in rows if r["file"] == f)
    return "\n".join(out)


if __name__ == "__main__" and "--index" in sys.argv:
    if len(sys.argv) < 3 or sys.argv[1].startswith("--"):
        sys.exit("usage: python refactor_scan.py <checkout> --index [folder ...]")
    folders = [a for a in sys.argv[sys.argv.index("--index") + 1:] if not a.startswith("--")]
    sys.stdout.reconfigure(encoding="utf-8")
    print(format_index(index(sys.argv[1], folders or None), sys.argv[1]))
elif __name__ == "__main__":
    lvl = int(sys.argv[sys.argv.index("--level") + 1]) if "--level" in sys.argv else 5
    plan_path = sys.argv[sys.argv.index("--plan") + 1] if "--plan" in sys.argv else None
    if len(sys.argv) < 2 or sys.argv[1].startswith("--") or not 1 <= lvl <= 10:
        sys.exit("usage: python refactor_scan.py <worktree> [--level 1-10] [--plan <plan.md>] [--json]")
    result = scan(sys.argv[1], lvl, plan_path)
    if "--json" in sys.argv:
        print(json.dumps(result, indent=2))
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(format_report(result, sys.argv[1]))
