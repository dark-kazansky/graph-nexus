# Adjudication of the three `PORT DEVIATION` sites

Question asked of each site: **is there evidence that the artifact's literal text cannot be what
shipped?** KeyLines shipped and worked, so a reading that makes the shipped code throw, or makes it
sample the wrong texture, is a reading of *damage* rather than of intent. "The port's version is
nicer" is not evidence and is not used below.

Summary:

| # | Site | Recommendation | Confidence |
|---|------|----------------|------------|
| 1 | `svgShapes.js:195` / `pdfShapes` bezier style fallback | **CONFIRM** | High |
| 2 | `exportSetup.js:54` gradient stops | **CONFIRM** | High |
| 3 | `textureAtlas.js` image bank index start | **REVERSE** | High |

---

## 1. The bezier segment-style fallback — CONFIRM (high confidence)

### The literal artifact text

`test.js:16672-16674`:

```js
function p(t, e) {
  const {segments: n, strokeWidth: o, dashing: i} = e;
  n.forEach(e => {
    const {xs: r, ys: s, strokeStyle: a, offset: l} = e, c = sA("path", {d: `M ...`, fill: "none", ...f(a || "combo".strokeStyle, o, i, l)});
```

and the PDF twin at `16383`:

```js
v(t, a || "combo".strokeStyle, o, i, l);
```

Executed literally: `"combo"` is a primitive string, `String.prototype` has no `strokeStyle`, so
`"combo".strokeStyle` is `undefined`. It does not throw. A segment whose own `strokeStyle` is falsy
therefore reaches `strokeAttributes(undefined, ...)`, and the SVG path is emitted with `stroke:
undefined` — i.e. the fallback branch is dead weight that does nothing at all. Not fatal, but the
`a || …` guard exists only to supply a value, and a minifier does not synthesise a member access on a
string literal to produce `undefined` (`a || 0`, or dropping the alternative entirely, is what any
optimiser would emit).

### Corruption class — identified, and mechanically decodable

This is the identifier-to-string substitution class documented at the head of
`tests/audit-substitutions.mjs`: constant folding resolved array indexing against the three
module-level arrays declared on line 6 (`e`, `n`, `o`) even where a **local of the same name**
shadowed them, and inlined the element as a string literal.

`audit-substitutions.mjs:34` — `const NESTED_FACTORIES = ['combo', 'getGraphEngine', 'graph', 'map'];`
registered as array **`n`**. So `"combo"` decodes to exactly one origin: **`n[0]`**.

At 16672 the local `n` is `const {segments: n, …} = e`, and it is in scope inside the `forEach`
callback (the callback's parameter is `e`, not `n`). `n[0]` is therefore `segments[0]`, and the
decoded line is `segments[0].strokeStyle` — the port's reading, not a reconstruction but a decode.
`audit-corruption` classifies the same two lines under `non-string method on string` (11 sites), the
class whose worked examples it already trusts.

### Independent corroboration from another site

`test.js:6049` is the same literal in the same class:

```js
if ("any" !== o.direction) for (let t = 0; t < "combo".links.length; t++) if (l("combo".links[t])) return "disconnected";
```

There the local `n` was the components array, and the port read it as `found[0].links`
(`src/shortestPath.js:213-219`, with the corruption noted in the doc comment). That site is *provably*
broken as written — `undefined.length` throws a `TypeError` in a public `shortestPath({mode:'auto'})`
call — so the decode `"combo" → n[0]` is confirmed at index 0 by a site where the artifact's literal
text demonstrably cannot have shipped. The bezier site is the same string, the same array, the same
index, with a local `n` in scope.

### Evidence against

Only one point, and it is weak: the bezier site is not *self*-refuting the way 6049 is. `stroke:
undefined` renders as an unstroked path rather than an exception, so a reader with no decoder table
cannot rule the literal text out from behaviour alone. The decoder table removes that gap: index 0 is
not chosen for plausibility, it is read off `NESTED_FACTORIES`.

### Recommendation

**CONFIRM.** `segments[0].strokeStyle` is the decoded original, and the suite assertion
(`'inherits the first segment style'`) pins the decode. Confidence **high**: the index is
mechanically determined, the local `n` is in scope, and the same literal at 6049 independently fixes
the same array and index at a site that provably could not have shipped as written. This is stronger
than GAPS.md currently claims — the entry describes it as "an inference from consistency", and it is
better than that.

---

## 2. `drawExportBackground`'s gradient stops — CONFIRM (high confidence)

### The literal artifact text

`test.js:17749`:

```js
(null === (o = n.gradient) || undefined === o ? undefined : o.stops) && (r = n.gradient.stops.sort((t, e) => n.gradient.r - e.r).map(t => ({offset: n.gradient.r, ...Fn(n.gradient.c)})));
```

Traced literally, with `n` = the chart options object:

1. `n.gradient.r` is `undefined` (the gradient object carries `stops`, not `r`), so the comparator is
   `undefined - e.r` = **`NaN`** for every pair. A comparator returning `NaN` is treated as "leave as
   is" by V8's TimSort in the small-array case, so the observable effect is not a crash but an
   unspecified order — and, importantly, `sort` mutates the caller's `options.gradient.stops` array
   in place either way.
2. `offset: n.gradient.r` gives **every** stop `offset: undefined`.
3. `Fn(n.gradient.c)` colour-parses `undefined` **once, identically for every stop**, so all stops
   get one colour.

The result is `stops.length > 1` with every entry identical and offset-less: a "gradient" that is one
flat colour whose geometry is unspecified.

### Corruption class — collection-for-element substitution

This is the third family in `audit-substitutions.mjs` (the "callback naming the collection instead of
the element" family, 11 sites, 9 high-confidence). It is not *reported* at 17749 because the
detector's regex requires the callback parameter to be entirely unused and stops the body at the
first `)`: the `sort` callback does use its second parameter `e`, and the `map` body contains a nested
call `Fn(...)`. So the site is in the class but outside the detector's window — worth stating
plainly, because "the audit doesn't flag it" is not the same as "the audit clears it".

### Constraints from surviving sites — three, all independent

**a. The intact sibling comparators.** Two other gradient-stop sorts survive undamaged, and both are
element-vs-element:

```
test.js:16338   stops.sort((t, e) => t.offset - e.offset).forEach(t => {   // PDF gradient
test.js:16632   stops.sort((t, e) => t.offset - e.offset).forEach(t => {   // SVG <linearGradient>
```

Both consume the array that `SA` (17749) produces. So the first operand at 17749 was `t.<prop>`,
matching the surviving `e.r` — i.e. `a.r - b.r`.

**b. The on-screen background path reads `.r` and `.c` per element.** `Ut` (15369) dispatches the
*same* `options.gradient.stops` two ways: `Mh(t, a.stops, …)` for canvas, `SA` for export. `Mh` at
`test.js:8155-8160` is undamaged:

```js
for (let t = 0; t < e.length; t++) r.addColorStop(e[t].r, En(e[t].c, n));
```

and its DOM twin `Ih` (8166): `o += En(r.c, n); o += ` ${100 * r.r}%`;`.

That settles the stop shape from outside the damaged expression: a public-API stop is `{ r, c }`, read
**per element**. `stop.r` and `stop.c` in the port are not inferences, they are what the surviving
consumer of the identical input does. It also rules the artifact's text out as shipped behaviour in a
strong sense: the same configuration that produces a correct on-screen gradient through `Mh` would
export a flat band through `SA`, which is not a defect that survives in a product whose export is
advertised as matching the chart.

**c. `offset` is consumed as a per-stop position downstream.** `offset: undefined` flows into the SVG
writer at 16631-16632, which sorts by `offset` and writes it into `<stop offset="…">` — producing
`offset="undefined"`, an invalid SVG attribute — and into the PDF writer at 16336-16344.

### Evidence against

Only that the damage produces no syntax error and no thrown exception, so there is no corruption
*signature* in the narrow sense; the case rests on the surviving sibling reads. Given (b) that is a
distinction without much force here — `Mh` is not a consistency argument, it is a second reader of the
same data structure.

### Recommendation

**CONFIRM** all three repairs (`a.r - b.r`, `stop.r`, `stop.c`). Confidence **high**, on the strength
of `Mh`/`Ih` reading `.r`/`.c` off individual stops of the same collection.

One thing worth recording separately, not a deviation and not changed: the port's
`options.gradient.stops.sort(...)` still sorts the **caller's array in place**, exactly as the
artifact does. That is faithful, and it means `drawExportBackground` mutates the options object it is
handed. Related to, but distinct from, the `pdfLinearGradient` ordering defect already documented in
GAPS.md.

---

## 3. `packImageAtlas`'s bank index — REVERSE (high confidence)

This is the one where the port got it wrong. The artifact's `r = 4` is not damage; **4 is the texture
unit of the first image bank**, and the port's `0` breaks the shader.

### The literal artifact text and its arithmetic

`test.js:15635`: `let o = 4, i = 4, r = 4, s = 0;` — then `d = dv(c, 0, e, mv)` (15637),
`a.textureBank = r` (15663), a new bank via `r++; n.push(...); d = dv(c, r, e, mv)` (15650-15654), and
the tail (15705-15709):

```js
n.push(yv(d.canvas));
r++;
for (; r < 7;) {
  const t = dv(1, r++, false, mv);
  n.push(yv(t.canvas));
}
```

Counted with `r = 4`, single-bank case: `n[0]` = the real canvas (tagged bank 4), `r` → 5, the pad
loop pushes `n[1]` (id 5) and `n[2]` (id 6), `r` → 7. **Three banks**, and the array index of each is
exactly `bankTag - 4`. (GAPS.md's count of three is right; the `src` comment's "starting at 4 yields
four" is wrong, as GAPS.md already notes.)

With `r = 0`: seven banks, tags 0..6.

### What consumes the bank count and the bank tag — this is decisive

**The fragment shader dispatches the tag as a literal sampler index, and only 0..6 exist.**
`src/data/shaderSources.js` → `triangle-fragment`, decoded, function `bT()`:

```glsl
int E = f(v_textureBank.x);
if (E >= 0) {
  if (E == 0) { bk = texture2D(u_image[0], …); bu = bL(bk, bu, 1.0); }
  else if (E == 1) { … u_image[1] … bL(…) }
  else if (E == 2) { … u_image[2] … bL(…) }
  else if (E == 3) { … u_image[3] … bL(bk, bu, 0.0) }
  else if (E == 4) { bu = texture2D(u_image[4], v_texCoord.xy, bV) * bU; }
  else if (E == 5) { bu = texture2D(u_image[5], v_texCoord.xy, bV) * bU; }
  else if (E == 6) { bu = texture2D(u_image[6], v_texCoord.xy, bV) * bU; }
}
```

Banks 0-2 and 3 go through `bL` — `bj(v_textureBank.y, …)` picks one **colour channel** of the sample
and `bn` treats it as a coverage mask. That is the glyph/font-icon path. Only 4, 5 and 6 sample an
image as an image. So an image tagged `textureBank = 0` would be rendered as a single-channel alpha
mask out of the **text** atlas. The port's reading does not merely renumber banks; it routes every
image through the glyph branch and reads it from the wrong texture.

Everything else in the stack agrees with 4-6:

- `src/webglShaders.js:100-102` — "Units 0-2 are the text atlas's banks, 3 is the font-icon atlas,
  **4-6 are image atlases**", with `const IMAGE_ATLAS_FIRST_UNIT = 4;`
- `bindTextures` (`webglShaders.js:704-712`) uploads `imageAtlases[index]` to unit
  `index + IMAGE_ATLAS_FIRST_UNIT`, and the anchor texture to unit 7. Seven image atlases would be
  uploaded to units 4..10 — clobbering the anchor texture at 7 and running off the end of the
  8-unit budget (`TEXTURE_UNITS = 8`, `webglRendererCore.js:55`).
- **The count is fixed at three by the artifact's own fallback.** `webglRendererCore.js:615-618`
  pushes `PLACEHOLDER_ATLAS_COUNT = 3` placeholders when the scene has no images, with the comment
  "The triangle shader samples a fixed number of image atlases, so the draw loop cannot run with
  fewer bound than the shader declares." Verified in the artifact (28036-28319), where it is three
  literal pushes:

  ```js
  if (0 === a.length) { a.push(E()); a.push(E()); a.push(E()); }
  ```

  So the artifact itself says the image-atlas count the draw loop needs is **three** — which is
  precisely what `r = 4` produces, and not what `r = 0` produces.
- The glyph packer, the surviving parallel function, caps its own banks at
  `ATLAS_BANK_LIMIT = 2` (`webglPrimitiveWriters.js:163`), i.e. text banks 0-2 — with the comment
  "The shader samples three banks unconditionally". And `webglPrimitiveWriters.js:563` reads
  `if (glyph.textureBank < 3)`, treating `< 3` as "is a text bank". Font icons take
  `FONT_ICON_TEXTURE_BANK` = 3 (`webglAtlasLayers.js:233`). Units 0-3 are fully occupied before
  `packImageAtlas` gets a say.

### The port's three arguments, checked

From `src/textureAtlas.js:232-245`:

1. *"the first canvas is created explicitly as bank 0"* — the second argument to `createDebugCanvas`
   is only a DOM id suffix: `canvas.id = \`webglDebug${kind}Canvas${bankIndex}\``
   (`imageRecolouring.js:63-67`). It has no functional effect. The artifact's literal `0` at 15637
   against tag `4` is a cosmetic inconsistency in a debug id, not a statement about bank numbering.
2. *"the pad loop runs while `bankIndex < 7`, and only reaches seven banks if counting starts at 0"* —
   this assumes the target is seven **image** banks. It is not; 7 is the total sampler count
   (`uniform sampler2D u_image[7]`, units 0-6), and `r < 7` pads image banks up to the last available
   unit, 6. Starting at 4 and stopping below 7 is exactly the 4/5/6 window.
3. *"`bankIndex` is incremented before each new canvas is created with that same index, a relationship
   that only holds if it begins at 0"* — that relationship holds for any starting value; the
   increment-then-create order is independent of the initial value.

So all three arguments dissolve, and the "constant coalescing merged three 4s" hypothesis is not
needed: `o = 4, i = 4, r = 4` is two pixel insets and a first texture unit that happen to share a
value. That coincidence is what made the site look like damage.

### Evidence for the port's reading

For completeness, the one real oddity: the debug-canvas ids. With `r = 4` the first canvas is
`…Canvas0` and the pads are `…Canvas5`, `…Canvas6`; with `r = 0` the ids run 0..6 cleanly. That is a
cosmetic argument about a debug affordance, and it is outweighed by the shader dispatch and the
three-placeholder count.

### Recommendation

**REVERSE.** `let bankIndex = 0;` should be `let bankIndex = 4;` in
`src/textureAtlas.js` (line 246), and `BANK_COUNT = 7` (line 46) is correctly 7 only as the *loop
bound* — the function then returns three banks, not seven, so the `@returns` line "exactly
`BANK_COUNT` texture banks" is wrong either way and should read "the image banks for units
`IMAGE_ATLAS_FIRST_UNIT`..6".

Confidence **high**. Unlike the other two, this one has an artifact-internal count that decides it:
the draw loop's own fallback pushes three image atlases, and the shader has exactly three image
sampler slots.

**Not applied here, deliberately.** The brief forbids editing `src/` unless the evidence says the
port is wrong — it does — but the change is not self-contained: `tests/suite-webgl.mjs:2493` and
`:2567` assert `banks.length === 7`, and `tests/` is out of scope for this task. Reversing `src/`
alone would leave the suite red. Recommend the pair be changed together, in one commit, with the
suite's assertion becoming `banks.length === 3` plus a new assertion that the first bank's
`textureBank` tag is `4`. Until then this stays as written, flagged.
