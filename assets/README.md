# Graph Nexus assets

Everything here is either Graph Nexus's own work or open-source with its
licence file alongside.

| Folder | What | Licence |
|---|---|---|
| `icons/` | Graph Nexus icon set (14 SVGs, 64x64) | Graph Nexus |
| `flags/4x3`, `flags/1x1` | 271 country / region flags (SVG), from flag-icons 7.6 | MIT, `flags/LICENSE` |
| `fonts/Muli`, `fonts/Raleway` | text fonts | SIL OFL 1.1, `OFL.txt` |
| `fonts/fontawesome` | Font Awesome Free 6.7 webfonts + CSS | fonts OFL 1.1, CSS MIT, icons CC BY 4.0, `LICENSE.txt` |
| `fonts/material-icons` | Material Icons webfont + CSS | Apache 2.0, `LICENSE` |
| `vendor/leaflet` | Leaflet 1.9.4 (ESM + classic build, CSS, marker images) for map mode | BSD-2-Clause, `LICENSE` |

## Usage

Node images (icons or flags):

    GraphNexus.paths({ images: 'assets/' });
    chart.load({ items: [
      { type: 'node', id: 'a', u: 'icons/person.svg' },
      { type: 'node', id: 'b', u: 'flags/4x3/gb.svg' },
    ] });

Text fonts: include `fonts/fonts.css`, then `chart.options({ fontFamily: 'Muli' })`.

Font icons: include `fonts/fontawesome/css/all.min.css` (or
`fonts/material-icons/material-icons.css`), then

    chart.options({ iconFontFamily: 'Font Awesome 6 Free' });
    chart.setProperties({ id: 'a', fi: { t: GraphNexus.getFontIcon('fa-solid fa-user'), c: '#fff' } });

Material Icons uses ligatures: `fi: { t: 'home', ff: 'Material Icons' }`.

Map mode loads `vendor/leaflet` automatically when the app does not supply
Leaflet. With the source build (`src/`) it is found relative to the module;
with `dist/` builds set `GraphNexus.paths({ assets: '/path/to/assets/' })`.
