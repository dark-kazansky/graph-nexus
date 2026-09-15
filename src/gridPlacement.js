/**
 * Simple deterministic placements used before or instead of a real layout.
 *
 * Both of these are cheap, non-iterative and fully determined by the input order — no forces, no
 * convergence. They exist for cases where a proper layout is not wanted: seeding initial positions,
 * arranging a handful of items, or laying out something the layout engine has no opinion about.
 *
 * Refactored from the minified bundle: `Hp` -> gridPlacement, `Qp` -> ringPlacement.
 */

/** Fixed slack added to every grid cell on top of the item size and the caller's gap. */
const GRID_CELL_MARGIN = 24;

/** Ring start angles chosen per item count, so small rings sit on sensible axes. */
const RING_START_ANGLE = { 2: Math.PI / 2, 4: 0 };
const RING_DEFAULT_START_ANGLE = Math.PI / 4;

/** Rings of fewer than this many items get their radius inflated, so they are not cramped. */
const RING_SMALL_COUNT = 4;
const RING_SMALL_INFLATION = 1.5;

/**
 * Lays ids out in a roughly square grid, centred on the origin.
 *
 * The grid is `floor(sqrt(n))` rows by `ceil(n / rows)` columns. Taking the floor for rows and the
 * ceiling for columns means the grid is always wide rather than tall, and always has at least as many
 * cells as items — the last row may be partly empty.
 *
 * Two centring modes, and the difference only shows when that last row *is* partial:
 *
 *   `absolute`  centre on the grid's geometric middle, so the grid occupies a predictable rectangle
 *               regardless of how many cells are filled. Successive calls with different counts stay
 *               registered against each other.
 *   otherwise   centre on the centroid of the occupied cells, so the items themselves look balanced
 *               even though the grid does not.
 *
 * @param {string[]} ids placed in order, row by row
 * @param {number} radius half the size of one item
 * @param {number} gap extra space between items
 * @param {string} [mode] `'absolute'` for geometric centring
 * @returns {Object<string, {x: number, y: number}>}
 */
export function gridPlacement(ids, radius, gap, mode) {
  const pitch = 2 * radius + GRID_CELL_MARGIN + gap;

  const rows = Math.floor(Math.sqrt(ids.length));
  const columns = Math.ceil(ids.length / rows);

  const positions = {};
  const occupiedTotal = { x: 0, y: 0 };

  let x = 0;
  let y = 0;

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const at = columns * row + column;
      // The final row can run past the end of the list, so empty cells are skipped.
      if (ids[at]) {
        positions[ids[at]] = { x, y };
        occupiedTotal.x += x;
        occupiedTotal.y += y;
      }
      // Advanced even for an empty cell, so a gap in the grid stays a gap.
      x += pitch;
    }
    x = 0;
    y += pitch;
  }

  let centreX;
  let centreY;

  if (mode === 'absolute') {
    centreX = pitch * (columns - 1) / 2;
    centreY = pitch * (rows - 1) / 2;
  } else {
    centreX = occupiedTotal.x / ids.length;
    centreY = occupiedTotal.y / ids.length;
  }

  // Iterated over `ids` rather than the map's keys, so a duplicated id is shifted only once.
  for (let at = 0; at < ids.length; at++) {
    positions[ids[at]].x -= centreX;
    positions[ids[at]].y -= centreY;
  }

  return positions;
}

/**
 * Arranges ids evenly around a circle, and reports the radius that circle needs.
 *
 * The ring radius is derived from the **sum** of the items' radii rather than the largest, so a ring
 * of many small items and a ring of few large ones both get room proportional to how much they
 * actually contain.
 *
 * The start angle is picked per count so small rings land on sensible axes: a pair sits vertically, a
 * quad sits square, and anything else starts at 45° so it does not look like it is resting on an axis.
 *
 * CORRUPTION FIXED (GAPS.md §2d, line 9954). The single-item branch read `i.arrange = {x: 0, y: 0}`,
 * assigning to a property literally named `arrange`. `"arrange"` decodes to `e[0]`, so the intended
 * statement is `positions[ids[0]] = ...`.
 *
 * **This is a new corruption signature.** Every prior site substituted a literal where a *value*
 * belonged; here the folded literal became a static *property name*, because `i[e[0]]` collapsed to
 * `i["arrange"]` and then to `i.arrange`. Left as found, a one-item ring returned
 * `{ arrange: {x: 0, y: 0} }` — the item itself unplaced, under a key no caller looks up. Neither the
 * literal-as-number nor the folded-to-NaN audit detects this class; see GAPS.md §0 for the added sweep.
 *
 * @param {Object<string, {r: number}>} sizes radius per id
 * @param {string[]} ids
 * @param {number} scale multiplies the derived radius
 * @returns {{positions: Object<string, {x, y}>, radius: number}} the radius includes any inflation
 *   applied for a small ring, so callers reserve the space actually used
 */
export function ringPlacement(sizes, ids, scale) {
  let radiusSum = 0;
  for (let at = 0; at < ids.length; at++) radiusSum += sizes[ids[at]].r;

  const positions = {};

  if (ids.length === 1) {
    positions[ids[0]] = { x: 0, y: 0 };
  } else {
    let angle = RING_START_ANGLE[ids.length] ?? RING_DEFAULT_START_ANGLE;

    // A ring of two or three would otherwise sit tighter than its contents warrant.
    if (ids.length < RING_SMALL_COUNT) radiusSum *= RING_SMALL_INFLATION;

    const step = 2 * Math.PI / ids.length;
    const ringRadius = scale * radiusSum / 4;

    for (let at = 0; at < ids.length; at++) {
      positions[ids[at]] = {
        x: ringRadius * Math.cos(angle),
        y: ringRadius * Math.sin(angle),
      };
      angle += step;
    }
  }

  return { positions, radius: radiusSum };
}
