#!/usr/bin/env python3
"""One-off: split the single oversized Chrono Nexus Graph docs page into one page
per topic, and rewrite tools/nav.json to match.

The source page held 62 <h2> sections under 22 flat sidebar groups, all served
from one 72 KB URL. Each of those groups becomes a page; the pages are then
gathered into a handful of top-level sections so the sidebar can be scanned.
Section ids are preserved, and tools/anchor-map.json records where each old
anchor moved to.
"""
import html
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PRODUCT = 'chrono-graph-nexus'
NAV_GROUP = re.compile(
    r'<div class="doc-nav-group"><h4>(.*?)</h4><ul>(.*?)</ul></div>', re.S)

# A few original group titles read poorly as page titles.
RETITLE = {
    'Nexus Graph': 'Nexus Graph Integration',
    'Updating Chrono Nexus Graph': 'Updating',
}

# Top-level sidebar sections, in order, referring to original group titles.
SECTIONS = [
    ('Getting Started', ['Getting Started', 'Updating Chrono Nexus Graph']),
    ('Timeline', ['Timeline Basics', 'Timeline Customization', 'Scales']),
    ('Items', ['Entities', 'Events', 'Markers', 'Time Series Charts',
               'Heatmap', 'Font Icons']),
    ('Data and Time', ['Handling Data', 'Updating Data', 'Handling Time',
                       'Time Zones']),
    ('Interaction', ['Handling Events', 'State Management', 'Instance Methods']),
    ('Integration', ['Nexus Graph', 'Export', 'Migration']),
    ('About', ['Architecture', 'Accessibility', 'Obfuscation Requirements']),
]


def slug(text):
    text = re.sub(r'[^\w\s-]', '', text.lower())
    return re.sub(r'[\s_]+', '-', text).strip('-')


def read_source(variant):
    path = os.path.join(ROOT, PRODUCT, variant, 'docs.html')
    src = open(path, encoding='utf-8').read()
    start = src.find('<nav class="doc-nav">')
    nav = src[start:src.find('</nav>', start)]
    groups = []
    for title, block in NAV_GROUP.findall(nav):
        ids = re.findall(r'href="#([^"]+)"', block)
        groups.append({'title': html.unescape(title), 'sections': ids})
    body_start = src.find('<main class="doc-content">')
    body = src[src.index('>', body_start) + 1:src.find('</main>', body_start)]
    return groups, body


def section_slices(body):
    """Split the body at each <h2 id=...> boundary."""
    marks = [(m.start(), m.group(1))
             for m in re.finditer(r'<h2 id="([^"]+)"', body)]
    out = {}
    for i, (pos, sid) in enumerate(marks):
        end = marks[i + 1][0] if i + 1 < len(marks) else len(body)
        out[sid] = body[pos:end].strip()
    return out


PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>{title}</title>
<link rel="stylesheet" href="../../assets/doc.css">
</head>
<body>
<main class="doc-content">
<h1>{h1}</h1>
{content}
</main>
</body>
</html>
"""


def page_name(original_title):
    name = slug(RETITLE.get(original_title, original_title))
    return 'overview' if name in ('api', 'docs') else name


def build(variant):
    groups, body = read_source(variant)
    sections = section_slices(body)
    built = {}
    for group in groups:
        title = RETITLE.get(group['title'], group['title'])
        filename = page_name(group['title']) + '.html'
        chunks = [sections[sid] for sid in group['sections'] if sid in sections]
        content = '\n'.join(chunks)
        if len(chunks) == 1:
            # Don't repeat the title as both h1 and h2; keep the id reachable.
            content = re.sub(
                r'^<h2 id="([^"]+)"[^>]*>.*?</h2>\s*',
                lambda m: f'<span id="{m.group(1)}"></span>\n',
                content, count=1, flags=re.S)
        open(os.path.join(ROOT, PRODUCT, variant, filename), 'w',
             encoding='utf-8').write(PAGE.format(
                 title=f'{title} | Graph Nexus', h1=html.escape(title),
                 content=content))
        built[group['title']] = {'href': filename, 'title': title,
                                 'sections': group['sections']}
    print(f'{variant}: wrote {len(built)} pages from {len(sections)} sections')
    return built


def main():
    built = {v: build(v) for v in ('js', 'react')}

    anchor_map = {}
    for variant, pages in built.items():
        for page in pages.values():
            for sid in page['sections']:
                anchor_map.setdefault(variant, {})[sid] = page['href']
    json.dump(anchor_map,
              open(os.path.join(ROOT, 'tools/anchor-map.json'), 'w',
                   encoding='utf-8'), indent=2)

    known = set(built['js']) | set(built['react'])
    listed = {t for _, titles in SECTIONS for t in titles}
    missing = known - listed
    if missing:
        raise SystemExit(f'ungrouped pages: {sorted(missing)}')

    # The sidebar is defined once; the builder resolves it per variant and drops
    # entries that a variant does not provide.
    def entry(title):
        page = built['js'].get(title) or built['react'][title]
        return {'href': page['href'], 'title': page['title']}

    groups = [{'title': 'Overview',
               'pages': [{'href': 'docs.html', 'title': 'Documentation Home'},
                         {'href': 'api.html', 'title': 'API Reference'}]}]
    for section_title, titles in SECTIONS:
        groups.append({'title': section_title,
                       'pages': [entry(t) for t in titles if t in known]})

    nav_path = os.path.join(ROOT, 'tools/nav.json')
    manifest = json.load(open(nav_path, encoding='utf-8'))
    for product in manifest['products']:
        if product['id'] == PRODUCT:
            product['variants'] = ['js', 'react']
            product['variantLabels'] = {'js': 'Plain JS', 'react': 'React'}
            product['groups'] = groups
    json.dump(manifest, open(nav_path, 'w', encoding='utf-8'), indent=2)
    print(f'nav.json: {len(groups)} sections, '
          f'{sum(len(g["pages"]) for g in groups)} pages per variant')


if __name__ == '__main__':
    main()
