#!/usr/bin/env python3
"""Repair internal anchor links.

Three kinds of breakage are fixed:
  1. Links to sections that moved when the monolithic chrono docs page was split
     (resolved through tools/anchor-map.json).
  2. Links whose fragment differs from the target id only by letter case.
  3. Links to the old docs.html#section URLs.

Anything it cannot resolve is reported and left alone.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ID = re.compile(r'\sid="([^"]+)"')
HREF = re.compile(r'href="([^"]*#[^"]+)"')


def all_pages():
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in ('.git', 'tools', '.deepeval')]
        for name in sorted(files):
            if name.endswith('.html'):
                yield os.path.join(base, name)


def main():
    apply = '--apply' in sys.argv
    ids = {p: set(ID.findall(open(p, encoding='utf-8').read()))
           for p in all_pages()}
    lower = {p: {i.lower(): i for i in v} for p, v in ids.items()}
    anchor_map = json.load(
        open(os.path.join(ROOT, 'tools/anchor-map.json'), encoding='utf-8'))

    fixed = unresolved = 0
    for path in all_pages():
        src = open(path, encoding='utf-8').read()
        here = os.path.dirname(path)
        variant = os.path.basename(here)
        moved = anchor_map.get(variant, {})
        out = src

        for ref in sorted(set(HREF.findall(src))):
            if ref.startswith(('http', 'mailto')):
                continue
            target, _, fragment = ref.partition('#')
            dest = os.path.normpath(os.path.join(here, target)) if target else path
            if dest in ids and fragment in ids[dest]:
                continue

            new = None
            # Case-only mismatch against the intended page.
            if dest in lower and fragment.lower() in lower[dest]:
                new = f'{target}#{lower[dest][fragment.lower()]}'
            # Section moved to another page of the same variant.
            elif fragment in moved:
                page = moved[fragment]
                prefix = '' if not target or os.path.basename(target) == 'docs.html' \
                    else os.path.dirname(target) + '/'
                new = f'{prefix}{page}#{fragment}'
                check = os.path.normpath(os.path.join(here, page))
                if check not in ids or fragment not in ids[check]:
                    new = None

            if new and new != ref:
                out = out.replace(f'href="{ref}"', f'href="{new}"')
                fixed += 1
                print(f'{os.path.relpath(path, ROOT)}: {ref} -> {new}')
            elif not new:
                unresolved += 1
                print(f'{os.path.relpath(path, ROOT)}: {ref}  UNRESOLVED')

        if out != src and apply:
            open(path, 'w', encoding='utf-8').write(out)

    print(f'{fixed} fixed, {unresolved} unresolved '
          f'({"written" if apply else "dry run"})')


if __name__ == '__main__':
    main()
