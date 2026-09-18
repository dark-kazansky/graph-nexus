/**
 * Shared source-tree helpers, introduced when `src/` moved from a flat directory into domain folders
 * (`src/core/`, `src/layout/layered/`, `src/webgl/`, …). Before the move every tool did
 * `readdirSync('src')` and matched `../src/<name>.js`; both assumptions broke silently — a flat readdir
 * sees only folders, and the reference regex does not match a folder segment — so the audits reported
 * zero modules while claiming success. These helpers are the single place that knows the layout.
 *
 * A "module" is any `.js` under `src/` except the `index.js` barrel and the `src/data/` data tables,
 * which are not behavioural modules and never carried a suite of their own. Callers that want the barrel
 * or the data files included can pass `{ all: true }`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Every module file under `src/`, recursively.
 * @returns {{ name: string, file: string, path: string, dir: string }[]}
 *   name: bare module name without extension (`adjacencyGraph`)
 *   file: basename with extension (`adjacencyGraph.js`) — what the old flat tools keyed on
 *   path: repo-relative path (`src/core/adjacencyGraph.js`)
 *   dir:  repo-relative folder (`src/core`)
 */
export function listSrcModules({ all = false } = {}) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) { walk(full); continue; }
      if (!entry.endsWith('.js')) continue;
      const rel = relative('.', full);
      if (!all) {
        if (entry === 'index.js') continue;
        if (rel.startsWith('src/data/') || rel.startsWith(`src${'/'}data/`)) continue;
      }
      out.push({ name: entry.replace(/\.js$/, ''), file: entry, path: rel, dir: relative('.', dir) });
    }
  };
  walk('src');
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every `src/` module a test/suite file references, as bare `name.js` strings — folder-agnostic, so it
 * matches both the old `../src/X.js` and the new `../src/core/X.js`. The capture is the LAST path
 * segment before `.js`, which is the module basename in both layouts.
 */
export function referencedModules(text) {
  const names = new Set();
  // Folder segments may contain hyphens (`graph-core/`, `layout-core/`); the module basename may not.
  for (const m of text.matchAll(/['"`]\.\.\/src\/(?:[A-Za-z0-9_-]+\/)*([A-Za-z0-9_]+)\.js/g)) {
    names.add(`${m[1]}.js`);
  }
  return names;
}

/** Read a module's source by bare name, wherever it now lives. */
export function readModule(name) {
  const found = listSrcModules({ all: true }).find(m => m.name === name || m.file === name);
  if (!found) throw new Error(`no src module named ${name}`);
  return readFileSync(found.path, 'utf8');
}
