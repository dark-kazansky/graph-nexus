#!/usr/bin/env python3
"""Repair JavaScript identifiers that a brand rename broke inside code samples.

The rename turned the identifier `KeyLines` into `Nexus Graph` (with a space),
which is not a valid JS identifier. Prose inside comments should keep the
spaced brand name; actual code must use `NexusGraph`.
"""
import glob
import re
import sys

CODE_BLOCK = re.compile(r'<(?:pre|code)\b[^>]*>.*?</(?:pre|code)>', re.S)
TAG = re.compile(r'<[^>]+>')

# Occurrence is code (not prose) when the brand name is used as an identifier.
IDENTIFIER_CONTEXT = re.compile(
    r'Nexus Graph(?=\s*(?:\.|\(|,|;|\)|\}|=|:|$))'
    r'|(?<=import )Nexus Graph'
    r'|(?<=const )Nexus Graph'
    r'|(?<=namespace \')Nexus Graph'
    r'|(?<=\{)Nexus Graph'
)

PROSE_LINE = re.compile(r'^\s*(?://|/\*|\*|&lt;!--|<!--)')


def logical_line(raw, pos):
    """The code line (tags stripped) containing raw offset `pos`."""
    start = raw.rfind('\n', 0, pos) + 1
    end = raw.find('\n', pos)
    end = len(raw) if end == -1 else end
    return TAG.sub('', raw[start:end])


def strip_with_map(raw):
    """Return (text without tags, list mapping text index -> raw index)."""
    text, index = [], []
    i = 0
    while i < len(raw):
        if raw[i] == '<':
            end = raw.find('>', i)
            if end != -1:
                i = end + 1
                continue
        text.append(raw[i])
        index.append(i)
        i += 1
    return ''.join(text), index


def fix_block(raw):
    text, index = strip_with_map(raw)
    raw_to_text = {r: t for t, r in enumerate(index)}
    out, cursor, changes = [], 0, 0
    for m in re.finditer(r'Nexus Graph', raw):
        line = logical_line(raw, m.start())
        # Comment lines and human-readable strings keep the brand name.
        if PROSE_LINE.match(line) or 'aria-label' in line or '`' in line:
            continue
        # Only rewrite when the surrounding text uses it as an identifier.
        pos = raw_to_text.get(m.start())
        if pos is None:
            continue
        window = text[max(0, pos - 10):pos + 24]
        if not IDENTIFIER_CONTEXT.search(window):
            continue
        out.append(raw[cursor:m.start()])
        out.append('NexusGraph')
        cursor = m.end()
        changes += 1
    out.append(raw[cursor:])
    return ''.join(out), changes


def main():
    dry = '--apply' not in sys.argv
    total = 0
    for path in sorted(glob.glob('*/*/*.html')):
        src = open(path, encoding='utf-8').read()
        new = src
        count = 0
        for block in set(CODE_BLOCK.findall(src)):
            fixed, n = fix_block(block)
            if n:
                new = new.replace(block, fixed)
                count += n * src.count(block)
        # DOM ids are code too, not prose.
        new, n = re.subn(r"'Chrono Nexus Graph-timeline'",
                         "'chrono-graph-nexus-timeline'", new)
        count += n
        if new != src:
            total += count
            print(f'{path}: {count} fixed')
            if not dry:
                open(path, 'w', encoding='utf-8').write(new)
    print(f'total {total} ({"dry run" if dry else "written"})')


if __name__ == '__main__':
    main()
