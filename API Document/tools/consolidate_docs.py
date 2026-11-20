#!/usr/bin/env python3
"""One-off migration that consolidates redundant documentation pages.

Merges:
- Supported Platforms -> Third Party Libraries
- Popular Databases -> Loading Data
- Timeline Customization -> Timeline Basics (JS and React)
- React Handling Data -> shared Plain JS Handling Data

Run from the repository root, then run sh tools/build.sh.
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def path(rel):
    return os.path.join(ROOT, rel)


def read(rel):
    return open(path(rel), encoding='utf-8').read()


def write(rel, text):
    open(path(rel), 'w', encoding='utf-8').write(text)


def main_body(src):
    start = re.search(r'<main[^>]*class="doc-content"[^>]*>', src)
    if not start:
        raise ValueError('missing doc content')
    end = src.find('</main>', start.end())
    body = src[start.end():end]
    body = re.sub(r'<nav class="page-nav".*?</nav>\s*$', '', body, flags=re.S)
    body = re.sub(r'<div class="variant-toggle".*?</div>\s*', '', body, count=1, flags=re.S)
    body = re.sub(r'<a class="heading-anchor".*?</a>', '', body, flags=re.S)
    return body.strip()


def replace_body(rel, body):
    src = read(rel)
    start = re.search(r'<main[^>]*class="doc-content"[^>]*>', src)
    end = src.find('</main>', start.end())
    write(rel, src[:start.end()] + '\n' + body.strip() + '\n' + src[end:])


def rewrite_links(mapping):
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in ('.git', '.deepeval')]
        for name in files:
            if not name.endswith(('.html', '.json', '.py', '.md')):
                continue
            file = os.path.join(base, name)
            src = open(file, encoding='utf-8').read()
            new = src
            for old, replacement in mapping.items():
                new = new.replace(old, replacement)
            if new != src:
                open(file, 'w', encoding='utf-8').write(new)

    # Relative links need context-aware rewrites.
    rel_rules = {
        '../about/supported-platforms.html': '../integrations/third-party-libraries.html#platform-support',
        '../../graph-nexus/about/supported-platforms.html': '../../graph-nexus/integrations/third-party-libraries.html#platform-support',
        '../integrations/popular-databases.html': '../basics/loading-data.html#database-compatibility',
        '../../graph-nexus/integrations/popular-databases.html': '../../graph-nexus/basics/loading-data.html#database-compatibility',
        'timeline-customization.html': 'timeline-basics.html#customization',
        'react/handling-data.html': 'js/handling-data.html',
        '../../chrono-graph-nexus/react/handling-data.html': '../../chrono-graph-nexus/js/handling-data.html',
    }
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in ('.git', '.deepeval')]
        for name in files:
            if not name.endswith(('.html', '.json')):
                continue
            file = os.path.join(base, name)
            src = open(file, encoding='utf-8').read()
            new = src
            for old, replacement in rel_rules.items():
                new = new.replace(old, replacement)
            if new != src:
                open(file, 'w', encoding='utf-8').write(new)


def update_nav():
    nav_path = path('tools/nav.json')
    manifest = json.load(open(nav_path, encoding='utf-8'))
    for product in manifest['products']:
        if product['id'] == 'graph-nexus':
            for group in product['groups']:
                group['pages'] = [p for p in group['pages'] if p['href'] not in (
                    'about/supported-platforms.html',
                    'integrations/popular-databases.html')]
                for page in group['pages']:
                    if page['href'] == 'integrations/third-party-libraries.html':
                        page['title'] = 'Platforms and Dependencies'
        if product['id'] == 'chrono-graph-nexus':
            for group in product['groups']:
                group['pages'] = [p for p in group['pages']
                                  if p['href'] != 'timeline-customization.html']
                for page in group['pages']:
                    if page['href'] == 'timeline-basics.html':
                        page['title'] = 'Timeline Essentials'
                    if page['href'] == 'handling-data.html':
                        page['sharedVariant'] = 'js'
    with open(nav_path, 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, indent=2)
        fh.write('\n')


def main():
    # 1. Platforms + dependencies.
    libraries = main_body(read('graph-nexus/integrations/third-party-libraries.html'))
    license_list = libraries[libraries.find('<p>However, this website'):]
    platform_body = '''
<h1>Platforms and Dependencies</h1>
<p class="lede">Browser compatibility, runtime dependencies, and licenses for Nexus Graph deployments.</p>
<h2 id="platform-support">Platform support</h2>
<p>For the current list of supported devices, operating systems, and browsers, see
Compatibility and Supported Platforms.</p>
<h2 id="runtime-dependencies">Runtime dependencies</h2>
<p>Nexus Graph has no required third-party runtime dependencies. It does not extend built-in JavaScript types and keeps its API within its own namespace to avoid global conflicts.</p>
<p>Two optional features require additional libraries:</p>
<ul>
<li><a href="../basics/map-mode.html">Map mode</a> uses <a href="https://leafletjs.com/">Leaflet</a>; OpenStreetMap tiles are used by default.</li>
<li><a href="../features/pdf-export.html">PDF export</a> uses <a href="https://pdfkit.org/">PDFKit</a> and can also use <a href="https://github.com/alafr/SVG-to-PDFKit">SVG-to-PDFKit</a>.</li>
</ul>
<h2 id="documentation-site-licenses">Documentation site licenses</h2>
''' + license_list
    replace_body('graph-nexus/integrations/third-party-libraries.html', platform_body)

    # 2. Database compatibility belongs with data loading.
    loading = main_body(read('graph-nexus/basics/loading-data.html'))
    loading = loading.replace('<h2 id="compatibility">Compatibility</h2>',
                              '<h2 id="database-compatibility">Database compatibility</h2>')
    loading = loading.replace(
        '<p>For examples of integrating with databases, see our <a href="https://nexusgraph.io/demos.htm#databases">Database Demos</a>.</p>',
        '<p>Graph databases are particularly well suited to connected data, but Nexus Graph is not tied to a database model. See the <a href="https://nexusgraph.io/demos.htm#databases">database demos</a> for examples, or follow the <a href="../integrations/neo4j-tutorial.html">Neo4j tutorial</a> for an end-to-end integration.</p>')
    replace_body('graph-nexus/basics/loading-data.html', loading)

    # 3. Timeline basics and customization form one short conceptual guide.
    for variant in ('js', 'react'):
        basic_rel = f'chrono-graph-nexus/{variant}/timeline-basics.html'
        custom_rel = f'chrono-graph-nexus/{variant}/timeline-customization.html'
        basics = main_body(read(basic_rel))
        custom = main_body(read(custom_rel))
        basics = re.sub(r'^<h1>.*?</h1>', '<h1>Timeline Essentials</h1>', basics, count=1)
        custom = re.sub(r'^<h1>.*?</h1>', '', custom, count=1).strip()
        merged = (basics + '\n<h2 id="customization">Customization</h2>\n'
                  '<p>Use timeline options to adapt appearance and interaction to your data and workflow.</p>\n'
                  + custom)
        replace_body(basic_rel, merged)

    update_nav()
    rewrite_links({})
    print('Consolidated five redundant routes into canonical guides.')


if __name__ == '__main__':
    main()
