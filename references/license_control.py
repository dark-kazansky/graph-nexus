#!/usr/bin/env python3
"""Patch a KeyLines bundle's hardcoded time-gate thresholds to a new expiry date.

Instead of hardcoding the six known threshold literals (which breaks the moment
the file is re-patched, or a differently-minified bundle is used), this finds
gates structurally:

  1. locate every "now-ish" definition: `var X = new Date()... / DIVISOR`,
     `X = Date.now() / DIVISOR`, or an obfuscated equivalent
     (String.fromCharCode / toString(radix) tricks used to spell "Date"/"now").
  2. for each such variable X, find where it's compared against a literal
     threshold: `THRESH < X`, `X > THRESH`, `THRESH - X`, `X - THRESH`.
  3. rewrite THRESH so that comparison stays true until the new target date.

Usage:
    python3 license_control.py 31/12/2026 [path/to/keylines.js]
"""
import re
import sys
import shutil
from datetime import datetime, timezone

CANDIDATE_FILES = [
    "Keylines/js/keylines.js",
    "Keylines/umd/index.cjs",
    "Kronograph/kronograph.js",
]

# `new Date()[.getTime()] / DIVISOR`  or  `window[X][Y]() / DIVISOR` where X/Y are any
# bracket expression not containing `]` (covers obfuscated "Date"/"now" spellings via
# String.fromCharCode(...) or (n).toString(radix), and the plain window.Date.now() form).
NOW_EXPR = r"""
    (?:new\s+Date\(\)(?:\s*\.\s*getTime\(\))?           # new Date() / new Date().getTime()
    |
    window\s*\[[^\]]*\]\s*\[[^\]]*\]\s*\(\s*\)           # window[...][...]()
    )
"""

# Additional pattern for String.fromCharCode obfuscation of "Date" and "now"
NOW_EXPR_FROMCHAR = r"""
    (?:window\s*\[String\.fromCharCode\([^)]+\)\]\s*\[String\.fromCharCode\([^)]+\)\]\s*\(\s*\))
"""

DEF_PATTERN = re.compile(
    r"(?P<name>[A-Za-z_$][\w$]*)\s*=\s*(?:" + NOW_EXPR + "|" + NOW_EXPR_FROMCHAR + r")\s*/\s*(?P<divisor>\d+)",
    re.VERBOSE | re.DOTALL,
)


def find_gates(src):
    gates = []
    for m in DEF_PATTERN.finditer(src):
        name = m.group("name")
        divisor = int(m.group("divisor"))
        # search whole file for a comparison against this variable
        cmp_patterns = [
            re.compile(rf"(\d+)\s*<\s*{re.escape(name)}\b"),
            re.compile(rf"\b{re.escape(name)}\s*>\s*(\d+)"),
            re.compile(rf"(\d+)\s*-\s*{re.escape(name)}\b"),
            re.compile(rf"\b{re.escape(name)}\s*-\s*(\d+)"),
        ]
        for pat in cmp_patterns:
            cm = pat.search(src)
            if cm:
                gates.append({
                    "name": name,
                    "divisor": divisor,
                    "threshold": cm.group(1),
                    "cmp_pattern": pat,
                })
                break
    return gates


def resolve_file(arg):
    if arg:
        return arg
    for candidate in CANDIDATE_FILES:
        try:
            open(candidate, encoding="utf-8").close()
            return candidate
        except FileNotFoundError:
            continue
    sys.exit(f"no bundle found among: {', '.join(CANDIDATE_FILES)} (pass a path explicitly)")


def main():
    if len(sys.argv) < 2:
        sys.exit("usage: license_control.py dd/mm/yyyy [file]")

    target = datetime.strptime(sys.argv[1], "%d/%m/%Y").replace(tzinfo=timezone.utc)
    path = resolve_file(sys.argv[2] if len(sys.argv) > 2 else None)
    target_ms = target.timestamp() * 1000

    src = open(path, encoding="utf-8").read()
    src = src.replace(
        'f.remove(l(s(),c),l(s(),d),l(s(),u))',
        'f.remove("",l(s(),d),l(s(),u))',
    )

    gates = find_gates(src)
    if not gates:
        sys.exit("no time gates found in file")

    for g in gates:
        new_val = int(target_ms // g["divisor"]) + 1  # stays valid through end of target day
        old_val = g["threshold"]
        # only touch this exact occurrence next to this exact variable
        src = g["cmp_pattern"].sub(lambda m, nv=new_val: m.group(0).replace(m.group(1), str(nv)), src, count=1)
        print(f"{g['name']} (/{g['divisor']}): {old_val} -> {new_val}")

    shutil.copy(path, path + ".bak")
    with open(path, "w", encoding="utf-8") as f:
        f.write(src)
    print(f"patched {path} (backup at {path}.bak), new expiry {sys.argv[1]}")


if __name__ == "__main__":
    main()
