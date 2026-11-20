# API Document redesign: UI/UX Pro Max report

Separate from `../api-document-redesign/design.md` (the earlier, generator-level design). This report covers the UI/UX Pro Max pass made on top of the merged single-site docs (Timeline now lives under `graph-nexus/timeline/`).

## Skill queries and what was used

| Query | Result used |
|---|---|
| `--design-system` "developer documentation API reference SDK navy minimal" (variance 3, motion 2, density 6) | Pattern: FAQ/Documentation Landing (search first). Style: Minimalism & Swiss, light and dark supported. Type: JetBrains Mono + IBM Plex Sans. Avoid: buried endpoints, broken version switching. |
| `ux` sidebar navigation / deep linking | Sticky nav must not obscure content; URLs reflect state. |
| `ux` search keyboard focus | "No results" needs suggestions, not a dead end. |
| `ux` code block overflow / table handling | Use scrollable regions, never break the page layout. |
| `ux` table of contents / smooth scroll | Anchored headings must clear the sticky header. |

Not adopted: the skill's green accent and near-black base palette. MSB brand reds stay as the accent (brand requirement); only the dark-mode tokens were derived from the skill's slate scale.

## Changes made

1. **Typography**: IBM Plex Sans for UI, JetBrains Mono for code, via CSS variables `--font-sans` / `--font-mono`. Google Fonts link updated in `tools/build_docs.py` and `site/index.html`; system fonts remain the offline fallback.
2. **Dark mode**: `prefers-color-scheme: dark` token overrides in `assets/doc.css`. Hard-coded white backgrounds were replaced with `--surface`. Link/current colour in dark mode is `#ff6b70` because the light-mode red fails contrast on navy. Syntax colours and zebra tables have dark variants. Logo gets a white chip so it stays legible.
3. **Code blocks**: copy button (`.doc-copy`) added by `assets/docs.js`. It uses the Clipboard API with an `execCommand` fallback, shows "Copied", is always visible on touch devices, and is keyboard reachable. Scrollable `<pre>` blocks get `tabindex="0"` and a visible focus ring.
4. **Navigation**: `scroll-margin-top` on every anchored element so headings clear the header; 36px sidebar targets (44px on coarse pointers); search "no results" now suggests terms.
5. **Motion**: `prefers-reduced-motion` disables smooth scroll and transitions.

## Verification

- `sh tools/build.sh`: 142 pages, 0 broken references, 0 API drift.
- Playwright (Chromium), light and dark at 1300px, mobile at 390px: no page errors, no horizontal page overflow, 10 copy buttons on the sampled page.
- Screenshots: `ds-light.png`, `ds-dark.png`, `ds-mobile.png` in this folder.
- Fonts could not load from Google in the test environment, so screenshots show the fallback stack.

## Open recommendations (not done)

- **Sidebar is long**: 15 collapsed groups since the merge. Suggest two top-level tabs or a collapsible "Timeline" parent with its eight groups nested.
- **Landing page** (`site/index.html`): the skill's pattern puts a prominent search box in the hero; currently search is only in the sidebar.
- **Contrast audit**: dark mode tokens were chosen for ~7:1 on links; a full automated pass (axe) was not run.
- **Version/variant switch**: the Plain JS / React toggle is solid; consider remembering the choice across pages.

## Update: chosen direction "modern, simple, future, AI"

Skill queries: `--design-system "AI developer documentation modern minimal futuristic"` (variance 4, motion 3, density 6) and `style "futuristic AI minimal"`. Selected style: **AI-Native UI** (light and dark supported), with Minimalism & Swiss as the structural base. This supersedes the MSB-red accent and the IBM Plex / JetBrains choice above.

| Token | Light | Dark |
|---|---|---|
| Brand / links | `#6d28d9` (violet) | `#a78bfa` |
| Accent | `#0e7490` (cyan) | `#22d3ee` |
| Text / surface | `#1e1b4b` on `#ffffff` | `#e7e5ff` on `#0a0818` |
| Panels / borders | `#f8f6ff` / `#e4def9` | `#120f2a` / `#2a2650` |

- **Type:** Space Grotesk for headings, nav group labels and the product name; DM Sans for body; JetBrains Mono for code.
- **Decoration, kept to two things:** a violet-to-cyan hairline under the header, and a soft violet focus ring on cards. H1s use a subtle navy-to-violet gradient (disabled in forced-colors mode).
- **Landing page:** the hero is a fixed deep-indigo field with violet and cyan glows in both themes. Cards and buttons were made token-driven so the dark theme no longer shows white cards.
- Files: `assets/doc.css`, `site/style.css`, font link in `tools/build_docs.py` and `site/index.html`.
- Checks: `tools/build.sh` passes (142 pages, 0 broken links, 0 API drift). Playwright light and dark: no page errors, no horizontal overflow. Screenshots `ai-page-*.png` and `ai-home-*.png` are in this folder.
- Trade-off: the docs no longer use the MSB brand red (the MSB logo remains). Revert by restoring the old `:root` brand tokens if brand alignment is required.

## Update: sidebar sections and landing search (open items closed)

- **Sidebar:** two collapsible top-level sections, "Graph Nexus" and "Timeline". Only the section containing the current page is open; the Timeline group titles drop the repeated "Timeline ·" prefix. Page count in view went from 15 groups to 2 headings plus the open section's groups. Change in `render_sidebar` (`tools/build_docs.py`) and `.doc-nav-section` styles in `assets/doc.css`.
- **Landing search:** the home hero has the same search widget as the sidebar (`site/index.html` loads `search-index.js` and `docs.js`). Verified in Chromium: typing "markers" returns 3 results, no page errors.
- Search result group labels no longer repeat "Timeline".
- Screenshots: `nav-new.png`, `hero-search.png`.
- Still open: remember the Plain JS / React choice across pages; automated contrast audit.

## Update: variant memory and contrast audit

- **Variant memory:** choosing Plain JS or React on a Timeline page is saved in `localStorage` (`msb-docs-variant`). Landing on the other flavour (for example from a sidebar link, which defaults to Plain JS) redirects once to the saved one and keeps the URL hash. `localStorage` failures (file://, private mode) are ignored. Tested over HTTP in Chromium: default, click React, revisit JS redirects to React, click Plain JS stays, saved JS honoured; no page errors. Code in `assets/docs.js`.
- **Contrast audit:** new `tools/check_contrast.mjs` (computed colours, WCAG AA 4.5:1 text, 3:1 large text, light and dark). First run on a sample failed 50 elements; the full run over 96 pages x 2 schemes initially also flagged 25 syntax tokens. Fixes: `--grey-light` darkened to `#5b677c`; `--teal` to `#086a77`; new `--amber-text` (`#8a6100`, `#f2b24c` in dark); dark teal `#5eead4`; skip link uses `--surface` text so it is readable in dark mode; inline `style="color:#8a6100"` on DEPRECATED flags replaced by the `.required-deprecated` class in the HTML. Result: 48,854 text elements, 0 failing. 200 elements over gradients or images are skipped because one background colour cannot be derived (the gradient H1s and the landing hero are checked by eye only).
- Run it with `NODE_PATH=node_modules node "API Document/tools/check_contrast.mjs" [--all]` from the repo root.
