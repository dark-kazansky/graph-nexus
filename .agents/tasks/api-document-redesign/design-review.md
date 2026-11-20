# Design Review: API Document UI/UX Redesign

## Prior Review Re-check

1. **Closed:** The design now specifies immutable byte-for-byte recovery, SHA-256 manifests, transactional build snapshots, automatic rollback, and retention through independent review.
2. **Closed:** The proposed search query and term caps were removed.
3. **Closed:** Search now requires an array and validates optional `g` and `x` types.
4. **Closed:** The combobox contract now defines option roles, deterministic IDs, `aria-selected`, and synchronized `aria-activedescendant` state.
5. **Closed:** The authored-content contract now includes every ordered main-content `href` and complete ordered search entries, including `x`.
6. **Closed:** Off-canvas navigation is gated by `drawer-ready`, and `/` opens the mobile drawer before focusing search.
7. **Closed:** Table wrappers now have focusability, region semantics, generated labels, focus styling, and a keyboard-scroll check.
8. **Closed:** WebGL support labels are generated idempotently and narrowly allowed by the preservation contract.
9. **Closed:** The design now requires matched before/after screenshots and a manifest.
10. **Closed:** Post-implementation review now uses separate Markdown and JSON artifacts.
11. **Closed:** The contract tool now has snapshot/compare interfaces, schema fields, exit codes, reporting, and a metadata allowlist.
12. **Closed:** The compact TOC now uses native `details`/`summary` at defined breakpoints.

## Findings

1. **MEDIUM — The pre-edit safety sequence depends on tools that do not exist until implementation edits create them.** In **Existing Architecture and Protected Baseline** and **Verification and Independent Review**, recovery, contract capture, and baseline screenshots must run before the first implementation edit, but `protect_docs.py`, `check_site_contract.py`, and `verify_docs_ui.mjs` are all new planned files and are absent from `API Document/tools`. The screenshot script may also contain post-redesign assertions that the current markup cannot satisfy. **Concrete fix:** define a bootstrap phase that may add only these new safety tools before any pre-existing file is edited or any generator runs. Require review/compile checks of the bootstrap tools, then run recovery capture, contract snapshot, and `verify_docs_ui.mjs capture-before` in a capture-only mode that does not require redesigned selectors. Only after those artifacts succeed may normal implementation begin.

2. **MEDIUM — The preservation contract omits authored landing content and shell navigation destinations.** In **Preservation Contract**, `site/index.html` uses `main` as its route-specific authored selector, but the current hero is a sibling before `main` and contains visible copy plus the Nexus and Chrono API links. The per-route link inventory also excludes the generated header, sidebar, variant switch, and previous/next destinations, even though the design promises unchanged link destinations. A rewrite could alter or remove those destinations while the contract still passes. **Concrete fix:** snapshot `section.hero` and `main` together for `site/index.html`, including ordered text and `href` values. For documentation routes, record baseline destinations by shell component and require each original destination to remain unchanged; narrowly allow only the specified duplicate Home/Nexus/Chrono drawer links and newly generated in-page heading/TOC links. Also compare `tools/nav.json` byte-for-byte or as an ordered semantic structure.

3. **NIT — Several screenshot states are not fixed enough to reproduce the same before/after view.** In **Verification and Independent Review**, populated search, keyboard focus, and reduced-motion captures name viewport classes but not the exact route, query, selected result, focus target, or scroll position. The manifest records what happened after selection, but it does not prevent different choices between runs. **Concrete fix:** define those values in the matrix before capture, for example route `graph-nexus/basics/chart-basics.html`, query `layout`, selected option `0`, focus target selector, and `scrollY=0`; make the after capture consume the same manifest entries rather than regenerate them.

## Verified Assumptions

- The site currently has 220 files, including 97 HTML routes; 95 routes contain `<main class="doc-content">`.
- Git tracks 54 paths under `API Document`; the baseline records extensive pre-existing untracked documentation work and no staged patch.
- The only tracked documentation diffs currently shown are `assets/search-index.js` and the protected fractional-second/AM-PM additions in both Chrono scales pages.
- `tools/build.sh` runs `make_signatures.py`, `make_api_index.py`, `make_landing.py`, `build_docs.py`, link checking, and API coverage checking. Those generators write HTML, `tools/nav.json`, and `assets/search-index.js` as described.
- `tools/nav.json` and `build_docs.py` own shared route order and generated shell navigation. `assets/doc.css` and `assets/docs.js` are shared across documentation routes, while `site/style.css` imports the shared stylesheet.
- Playwright 1.64.1 is present in `package-lock.json`.
- The revised design does not claim to use or install the unavailable “ui ux pro” skill or an unverified package.

## Unverified/Wrong Assumptions

- The stated pre-first-edit capture sequence is not currently executable because all three required safety/capture tools are absent.
- Treating `site/index.html main` as the landing page’s complete authored region is wrong; the hero content and API links are outside `main`.
- WCAG 2.2 AA conformance, responsive behavior, browser interactions, and visual quality remain implementation targets. They were not run or treated as verified during this design-only review.
