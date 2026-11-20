#!/usr/bin/env python3
"""One-off: build tools/nav.json from the sidebar markup duplicated in pages.

After this runs, nav.json is the single source of truth and this script is no
longer needed.
"""
import glob
import json
import re

GROUP = re.compile(
    r'<div class="doc-nav-group"><h4>(.*?)</h4><ul>(.*?)</ul></div>', re.S)
ITEM = re.compile(r'<li><a href="([^"]+)"[^>]*>(.*?)</a></li>')


def read_groups(path):
    src = open(path, encoding='utf-8').read()
    start = src.find('<nav class="doc-nav">')
    nav = src[start:src.find('</nav>', start)]
    groups = []
    for title, body in GROUP.findall(nav):
        pages = [{'href': h, 'title': t} for h, t in ITEM.findall(body)]
        groups.append({'title': title, 'pages': pages})
    return groups


def normalise(groups, product_dir):
    """Rewrite '../basics/x.html' style hrefs to product-relative paths."""
    for g in groups:
        for p in g['pages']:
            href = p['href'].replace('../', '')
            p['href'] = href
    return groups


manifest = {
    'products': [
        {
            'id': 'graph-nexus',
            'name': 'Nexus Graph',
            'dir': 'graph-nexus',
            'groups': normalise(
                read_groups('graph-nexus/basics/chart-basics.html'),
                'graph-nexus'),
        },
        {
            'id': 'chrono-graph-nexus',
            'name': 'Chrono Nexus Graph',
            'dir': 'chrono-graph-nexus',
            'groups': normalise(
                read_groups('chrono-graph-nexus/js/docs.html'),
                'chrono-graph-nexus'),
        },
    ]
}

with open('tools/nav.json', 'w', encoding='utf-8') as fh:
    json.dump(manifest, fh, indent=2)
    fh.write('\n')

for prod in manifest['products']:
    n = sum(len(g['pages']) for g in prod['groups'])
    print(f"{prod['id']}: {len(prod['groups'])} groups, {n} pages")
