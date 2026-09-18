/**
 * Drawing chart primitives into a PDFKit document.
 *
 * The counterpart to `svgShapes.js`. PDFKit is an imperative drawing API much closer to canvas than SVG is,
 * so these set state on the document and then paint, rather than building elements.
 *
 * Artifact provenance (16311-16420):
 *
 *   `p` -> `beginTransparencyGroup`  `m` -> `endTransparencyGroup`  `x` -> `pdfLinearGradient`
 *   `v` -> `applyStroke`             `A` -> `applyFill`             `w` -> `applyOutline`
 *   `M` -> `paint`                   `I` -> `drawArc`               `E` -> `drawBezier`
 *   `k` -> `drawCircle`              `C` -> `drawRectangle`
 */

import { toHex } from '../core/color.js';
import { arcPath, roundedRectanglePath } from '../core/svgPaths.js';

/** Radians to degrees, for PDFKit's `rotate`. */
const DEGREES_PER_RADIAN = 180 / Math.PI;

/** Below this dash length, use round caps so a dotted line reads as dots. */
const ROUND_CAP_DASH_THRESHOLD = 1;

/**
 * Redirects the document's output into an offscreen transparency group.
 *
 * PDF has no equivalent of drawing to a second canvas and compositing it, so the background is captured as a
 * **Form XObject** with a transparency group, which can then be painted once at a chosen opacity.
 *
 * This works by swapping the document's `page` for a stand-in whose `write` appends to the XObject instead,
 * and resetting the transformation matrix so the group's contents are in its own coordinate space. The
 * original page and matrix are stashed for `endTransparencyGroup` to restore.
 *
 * The stand-in **shares** the real page's `fonts`, `xobjects`, `ext_gstates` and `patterns` collections
 * rather than copying them: resources registered while drawing the group must end up on the group's
 * resource dictionary, which is what `endTransparencyGroup` copies across.
 *
 * Reaches into PDFKit internals (`_ctm`, `_groupCount`, `page.write`) because the library exposes no public
 * API for this. Preserved as-is; it is the reason PDF export is coupled to a PDFKit version.
 *
 * @param {object} doc a PDFKit document
 * @param {number} width
 * @param {number} height
 * @returns {object} the group handle, to pass to `endTransparencyGroup`
 */
export function beginTransparencyGroup(doc, width, height) {
  doc._groupCount = (doc._groupCount || 0) + 1;

  const group = {
    name: `G${doc._groupCount}`,
    resources: doc.ref({}),
    xobj: doc.ref({
      Subtype: 'Form',
      BBox: [0, 0, width, height],
      Group: { S: 'Transparency', I: true },
    }),
    savedMatrix: doc._ctm,
    savedPage: doc.page,
  };

  // Identity matrix: the group has its own coordinate space.
  doc._ctm = [1, 0, 0, 1, 0, 0];

  doc.page = {
    width: doc.page.width,
    height: doc.page.height,
    write: chunk => { group.xobj.write(chunk); },
    // Shared, not copied — see above.
    fonts: doc.page.fonts,
    xobjects: doc.page.xobjects,
    ext_gstates: doc.page.ext_gstates,
    patterns: doc.page.patterns,
  };

  return group;
}

/**
 * Closes a transparency group and optionally paints it.
 *
 * Resources are copied onto the group's dictionary **only when non-empty**: PDF readers reject an empty
 * resource entry, so writing `Font: {}` would produce an invalid document rather than an ignored one.
 *
 * `paintIt` false discards the group — used when a background was started but superseded before being
 * committed, where painting it would double-draw.
 *
 * @param {object} doc
 * @param {object} group from `beginTransparencyGroup`
 * @param {boolean} paintIt
 * @param {number} [opacity]
 */
export function endTransparencyGroup(doc, group, paintIt, opacity = 1) {
  if (Object.keys(doc.page.fonts).length) group.resources.data.Font = doc.page.fonts;
  if (Object.keys(doc.page.xobjects).length) group.resources.data.XObject = doc.page.xobjects;
  if (Object.keys(doc.page.ext_gstates).length) group.resources.data.ExtGState = doc.page.ext_gstates;
  if (Object.keys(doc.page.patterns).length) group.resources.data.Pattern = doc.page.patterns;

  group.resources.end();
  group.xobj.end();

  doc._ctm = group.savedMatrix;
  doc.page = group.savedPage;

  if (paintIt) {
    doc.fillOpacity(opacity);
    doc.page.xobjects[group.name] = group.xobj;
    doc.addContent(`/${group.name} Do`);
  }
}

/**
 * Builds a PDFKit linear gradient.
 *
 * Note the **three** stop groups. PDF gradients extend by clamping to their end stops, but PDFKit needs
 * explicit stops at 0 and 1 to define that clamp — so the first stop's colour is pinned at offset 0 and the
 * last stop's at offset 1, with the caller's own stops in between. A gradient whose stops run from 0.3 to
 * 0.7 therefore renders as flat colour outside that band rather than as an undefined region.
 *
 * ⚠️ **LATENT BUG IN THE ORIGINAL: the two clamps are not symmetrical.** The offset-0 stop is read from
 * `stops[0]` **before** the sort, so it takes the caller's *first* stop; the offset-1 stop is read **after**,
 * so it correctly takes the *highest*. When stops arrive out of order — which is the only reason the sort
 * exists — the low clamp gets the wrong colour:
 *
 *     stops [0.7 blue, 0.3 red]  ->  clamp below 0.3 is BLUE, should be red
 *
 * Invisible whenever stops are already ascending, which is presumably why it survived. NOT CHANGED: no
 * corruption signature, so this is the original's own defect, and moving the read after the sort is a
 * behaviour change. Tests pin both the broken out-of-order case and the correct ordered one.
 *
 * @param {object} doc
 * @param {object} gradient
 * @returns {object} a PDFKit gradient, usable as a fill or stroke colour
 */
export function pdfLinearGradient(doc, gradient) {
  const pdfGradient = doc.linearGradient(
    gradient.direction.start.x, gradient.direction.start.y,
    gradient.direction.end.x, gradient.direction.end.y,
  );

  const first = gradient.stops[0];
  pdfGradient.stop(0, `#${toHex(first.colour)}`, first.opacity);

  gradient.stops
    .sort((a, b) => a.offset - b.offset)
    .forEach(stop => {
      pdfGradient.stop(stop.offset, `#${toHex(stop.colour)}`, stop.opacity);
    });

  const last = gradient.stops[gradient.stops.length - 1];
  pdfGradient.stop(1, `#${toHex(last.colour)}`, last.opacity);

  return pdfGradient;
}

/**
 * Sets the stroke state for a line-like primitive.
 *
 * `lineCap('butt')` is set explicitly every time rather than relying on the default, because a previous
 * primitive may have left it as `round` — PDFKit state persists across draws.
 *
 * `undash()` in the else branch matters for the same reason: without it a dashed primitive would leave every
 * later solid line dashed.
 *
 * @param {object} doc
 * @param {object} strokeStyle
 * @param {number} width
 * @param {{dash: number, gap: number, dashOffset?: number}} [dashing]
 * @param {number} [extraDashOffset]
 */
export function applyStroke(doc, strokeStyle, width, dashing, extraDashOffset = 0) {
  if (strokeStyle.type === 'gradient') {
    doc.strokeColor(pdfLinearGradient(doc, strokeStyle));
  } else {
    doc.strokeColor(`#${toHex(strokeStyle.colour)}`, strokeStyle.opacity);
  }

  doc.lineWidth(width).lineCap('butt');

  if (dashing) {
    doc.dash(dashing.dash, { space: dashing.gap, phase: (dashing.dashOffset || 0) + extraDashOffset });
    if (dashing.dash < ROUND_CAP_DASH_THRESHOLD) doc.lineCap('round');
  } else {
    doc.undash();
  }
}

/**
 * Sets the fill colour, reporting whether there is anything to fill.
 *
 * The boolean is what `paint` uses to decide between `fill`, `stroke` and `fillAndStroke` — PDFKit has no
 * "no-op fill", so the decision has to be made before painting.
 *
 * @param {object} doc
 * @param {{colour: string, opacity: number}} [fill]
 * @returns {boolean}
 */
export function applyFill(doc, fill) {
  if (fill) {
    doc.fillColor(`#${toHex(fill.colour)}`, fill.opacity);
    return true;
  }
  return false;
}

/**
 * Sets the outline state for a filled shape, reporting whether there is anything to stroke.
 *
 * A zero-width stroke reports false, so nothing is drawn rather than a hairline.
 *
 * @param {object} doc
 * @param {{colour: string, opacity: number, width: number}} [stroke]
 * @param {{dash: number, gap: number}} [dashing]
 * @returns {boolean}
 */
export function applyOutline(doc, stroke, dashing) {
  if (stroke && stroke.width > 0) {
    doc.strokeColor(`#${toHex(stroke.colour)}`, stroke.opacity)
      .lineWidth(stroke.width)
      .lineCap('butt');

    if (dashing) doc.dash(dashing.dash, { space: dashing.gap });
    else doc.undash();

    return true;
  }
  return false;
}

/**
 * Paints the current path according to what was actually configured.
 *
 * All four combinations are distinct operations in PDF, and the no-fill-no-stroke case must leave the path
 * unpainted rather than painting it invisibly — an unpainted path still clears, so calling nothing is
 * correct.
 *
 * @param {object} doc
 * @param {boolean} hasFill
 * @param {boolean} hasStroke
 */
export function paint(doc, hasFill, hasStroke) {
  if (hasFill && hasStroke) doc.fillAndStroke();
  else if (hasFill) doc.fill();
  else if (hasStroke) doc.stroke();
}

/**
 * Draws an arc, one stroked path per segment.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawArc(doc, primitive) {
  const { x, y, r, segments, dashing, strokeWidth } = primitive;

  segments.forEach(segment => {
    const { startAngle, endAngle, strokeStyle, offset } = segment;
    applyStroke(doc, strokeStyle, strokeWidth, dashing, offset);
    doc.path(arcPath(x, y, r, startAngle, endAngle)).stroke();
  });
}

/**
 * Draws a cubic bezier, one stroked path per segment.
 *
 * RECONSTRUCTION (decoder table). Reads `v(t, a || "combo".strokeStyle, o, i, l)`, where `"combo"` is `n[0]`
 * and `n` is the segment array — so the fallback is `segments[0].strokeStyle`. **This is the same damaged
 * expression as in the SVG exporter's bezier**, which is useful corroboration: two independently written
 * emitters share the fallback, so the reading is not an artefact of one site.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawBezier(doc, primitive) {
  const { segments, strokeWidth, dashing } = primitive;

  segments.forEach(segment => {
    const { xs, ys, strokeStyle, offset } = segment;
    applyStroke(doc, strokeStyle || segments[0].strokeStyle, strokeWidth, dashing, offset);

    const path = ['M', xs[0], ys[0], 'C', xs[1], ys[1], xs[2], ys[2], xs[3], ys[3]].join(' ');
    doc.path(path).stroke();
  });
}

/**
 * Draws a circle.
 *
 * Note the argument order: both `applyFill` and `applyOutline` must run before `paint`, because each sets
 * document state as well as reporting. Evaluating them as arguments is what guarantees that.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawCircle(doc, primitive) {
  const { x, y, r, fill, stroke, dashing } = primitive;
  doc.circle(x, y, r);
  paint(doc, applyFill(doc, fill), applyOutline(doc, stroke, dashing));
}

/**
 * Draws a rectangle, rounded or square.
 *
 * A **degenerate rectangle is skipped entirely**: PDFKit emits a malformed path for a zero width or height,
 * so returning early is not merely an optimisation.
 *
 * Rotation is applied by transforming the document rather than the path, so it must be set before the path is
 * built. Note this leaves the transform in place — the caller wraps each primitive in `save`/`restore`.
 *
 * @param {object} doc
 * @param {object} primitive
 */
export function drawRectangle(doc, primitive) {
  const { x1, y1, x2, y2, fill, stroke, cornerRadii, rotation } = primitive;

  const width = x2 - x1;
  const height = y2 - y1;
  if (width === 0 || height === 0) return;

  if (rotation) {
    doc.translate(rotation.origin.x, rotation.origin.y).rotate(rotation.angle * DEGREES_PER_RADIAN);
  }

  if (cornerRadii && cornerRadii.some(radius => radius > 0)) {
    doc.path(roundedRectanglePath(x1, x2, y1, y2, cornerRadii));
  } else {
    doc.rect(x1, y1, width, height);
  }

  let hasFill;
  if (fill?.type === 'gradient') {
    doc.fillColor(pdfLinearGradient(doc, fill));
    hasFill = true;
  } else {
    hasFill = applyFill(doc, fill);
  }

  paint(doc, hasFill, applyOutline(doc, stroke));
}
