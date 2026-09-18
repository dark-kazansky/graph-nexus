/**
 * Persisted suite for `src/labelAlignment.js` (3 importers), artifact 22618-22705:
 * `nI -> COMPASS_ALIGNMENTS`, `iI -> positionLabel`, `rI -> alignOffset`,
 * `sI -> stackLabelOffsets`, `aI -> marginOffset`, `fI -> labelId`, `hI -> indexedLabelId`,
 * `gI -> labelSpecs`, `pI -> verticalLabelOffset`, `mI -> horizontalLabelOffset`,
 * `yI -> resolveVertical`, `bI -> resolveHorizontal`, `xI -> resolveAlignment`, `AI -> stretchAxis`.
 *
 * The module's hard part is not the arithmetic, it is the **case analysis**: a label's position can be
 * a compass point, an explicit pair, a number, or absent, and three functions exist only to reconcile
 * those. So the suite is organised as a truth table per resolver, and it asserts the
 * `*WasUndefined` flags as well as the resolved values — they are what `stretchAxis` reads, and an
 * inferred `'middle'` is indistinguishable from an explicit one without them.
 *
 * Fixtures use `outer !== inner` and asymmetric margins throughout. A label the same size as its node,
 * or margins that agree, makes every one of the mirrored branches in `alignOffset` and `marginOffset`
 * return the same number.
 *
 * Two documented traps are pinned from both sides: a **NaN** alignment counts as *undefined* (an
 * earlier transcription had that arm inverted and every non-NaN input agreed), and a bare string label
 * spec picks up `LABEL_BOX_DEFAULTS` while an object spec does not.
 *
 * Run: node core-label-alignment.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  COMPASS_ALIGNMENTS, alignOffset, positionLabel, stackLabelOffsets, marginOffset,
  labelId, indexedLabelId, labelSpecs, verticalLabelOffset, horizontalLabelOffset,
  resolveVertical, resolveHorizontal, resolveAlignment, stretchAxis,
} from '../src/text/labelAlignment.js';
import { COMPASS_DIRECTIONS, ID_SUFFIX_SEPARATOR } from '../src/core/constants.js';
import { LABEL_BOX_DEFAULTS } from '../src/items/styleProperties.js';

const near = (actual, expected, what) => assert.ok(
  Math.abs(actual - expected) < 1e-9,
  `${what}: expected ${expected}, got ${actual}`,
);

/** A stand-in for the previous label in a stack. */
const previous = ({ vertical = 'middle', horizontal = 'centre', outside = false } = {}) => ({
  isOutside: () => outside,
  getPosition: () => ({ vertical, horizontal }),
});

// --- the compass table ----------------------------------------------------------------------------
{
  // Every compass direction is present, and only those.
  assert.deepStrictEqual(Object.keys(COMPASS_ALIGNMENTS).sort(), [...COMPASS_DIRECTIONS].sort());
  assert.ok(Object.isFrozen(COMPASS_ALIGNMENTS));
  // The asymmetry between the axes is the point: `n` centres horizontally, `e` middles vertically.
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.n, { vertical: 'outside-top', horizontal: 'centre' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.s, { vertical: 'outside-bottom', horizontal: 'centre' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.e, { vertical: 'middle', horizontal: 'outside-right' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.w, { vertical: 'middle', horizontal: 'outside-left' });
  // Corners are outside on both axes.
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.nw, { vertical: 'outside-top', horizontal: 'outside-left' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.ne, { vertical: 'outside-top', horizontal: 'outside-right' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.se, { vertical: 'outside-bottom', horizontal: 'outside-right' });
  assert.deepStrictEqual(COMPASS_ALIGNMENTS.sw, { vertical: 'outside-bottom', horizontal: 'outside-left' });
}

// --- the one-axis alignment primitive -------------------------------------------------------------
{
  // Centred, both spellings, and the offset is ignored for them.
  assert.strictEqual(alignOffset('centre', 100, 30, 0), 0);
  assert.strictEqual(alignOffset('middle', 100, 30, 7), 0);
  // Flush to the far edge: (outer - inner) / 2, plus the offset, which insets.
  assert.strictEqual(alignOffset('right', 100, 30, 0), 35);
  assert.strictEqual(alignOffset('bottom', 100, 30, 5), 40);
  // Flush to the near edge: the mirror image, and the offset insets there too — so its sign flips.
  assert.strictEqual(alignOffset('left', 100, 30, 0), -35);
  assert.strictEqual(alignOffset('top', 100, 30, 5), -40);
  // A number is a nudge from the NEAR edge, not an absolute coordinate.
  assert.strictEqual(alignOffset(10, 100, 30, 0), -25);
  assert.strictEqual(alignOffset(0, 100, 30, 0), -35);
  assert.strictEqual(alignOffset(-10, 100, 30, 0), -45);
  // A label WIDER than the node still works, with the sign reversed.
  assert.strictEqual(alignOffset('right', 30, 100, 0), -35);
  assert.strictEqual(alignOffset('left', 30, 100, 0), 35);
  // Anything unrecognised behaves as `left`, since a non-finite alignment contributes 0.
  assert.strictEqual(alignOffset('nonsense', 100, 30, 0), -35);
  assert.strictEqual(alignOffset(undefined, 100, 30, 0), -35);
  assert.strictEqual(alignOffset(NaN, 100, 30, 0), -35);
  assert.strictEqual(alignOffset(Infinity, 100, 30, 0), -35);
}

// --- one label of a stack -------------------------------------------------------------------------
{
  const node = { width: 100, height: 60 };
  // The first label is aligned against the node, then nudged by half the excess over the line
  // height. Every extent here differs, so an x/y or width/height swap is visible.
  const first = positionLabel(
    { horizontal: 'left', vertical: 'top' }, { y2: 999 }, true,
    { width: 30, height: 20 }, 12, node,
  );
  assert.strictEqual(first.x, -35, 'x is a plain alignment against the width');
  assert.strictEqual(first.y, -24 + 4, 'y aligns the LINE height, then corrects for the label height');
  // A label exactly one line high needs no correction.
  assert.strictEqual(
    positionLabel({ horizontal: 'centre', vertical: 'top' }, { y2: 0 }, true, { width: 30, height: 12 }, 12, node).y,
    -24,
  );
  // A shorter-than-normal label is corrected upward.
  assert.strictEqual(
    positionLabel({ horizontal: 'centre', vertical: 'middle' }, { y2: 0 }, true, { width: 30, height: 8 }, 12, node).y,
    -2,
  );
  // Every LATER label ignores its alignment vertically and sits below its predecessor.
  const later = positionLabel(
    { horizontal: 'right', vertical: 'top' }, { y2: 50 }, false,
    { width: 30, height: 20 }, 12, node,
  );
  assert.strictEqual(later.y, 60, 'previousBox.y2 + half this label\'s height');
  assert.strictEqual(later.x, 35, 'the horizontal alignment still applies');
  // The line height is irrelevant to a later label.
  assert.strictEqual(
    positionLabel({ horizontal: 'centre', vertical: 'top' }, { y2: 50 }, false, { width: 30, height: 20 }, 99, node).y,
    60,
  );
}

// --- the whole stack ------------------------------------------------------------------------------
{
  const node = { width: 100, height: 60 };
  // No labels, no offsets.
  assert.deepStrictEqual(stackLabelOffsets({ horizontal: 'centre', vertical: 'middle' }, [], 20, 12, node), []);

  // ONE label, not edge-pinned: the geometry is skipped entirely and the offset is zero — even
  // though a real calculation would have produced something else.
  assert.deepStrictEqual(stackLabelOffsets(undefined, [30], 20, 12, node), [{ dx: 0, dy: 0 }]);
  assert.deepStrictEqual(stackLabelOffsets({ horizontal: 'centre' }, [30], 20, 12, node), [{ dx: 0, dy: 0 }]);
  assert.deepStrictEqual(stackLabelOffsets({ vertical: 'outside-top' }, [30], 20, 12, node), [{ dx: 0, dy: 0 }]);
  assert.deepStrictEqual(stackLabelOffsets({ horizontal: 10 }, [30], 20, 12, node), [{ dx: 0, dy: 0 }]);

  // ONE label pinned to an edge: the calculation runs. Each of the four edges qualifies.
  assert.deepStrictEqual(stackLabelOffsets({ horizontal: 'left' }, [30], 20, 12, node), [{ dx: -35, dy: 4 }]);
  assert.deepStrictEqual(stackLabelOffsets({ horizontal: 'right' }, [30], 20, 12, node), [{ dx: 35, dy: 4 }]);
  assert.deepStrictEqual(stackLabelOffsets({ vertical: 'top' }, [30], 20, 12, node), [{ dx: 0, dy: -20 }]);
  assert.deepStrictEqual(stackLabelOffsets({ vertical: 'bottom' }, [30], 20, 12, node), [{ dx: 0, dy: 28 }]);

  // Several labels: the first is aligned, the rest stack below it, each by its own height.
  const stacked = stackLabelOffsets({ horizontal: 'centre', vertical: 'top' }, [30, 50, 10], 20, 12, node);
  assert.deepStrictEqual(stacked, [
    { dx: 0, dy: -20 },
    { dx: 0, dy: 0 },
    { dx: 0, dy: 20 },
  ]);
  // The widths are per label and feed the horizontal alignment, so a ragged stack is ragged.
  assert.deepStrictEqual(
    stackLabelOffsets({ horizontal: 'right', vertical: 'middle' }, [30, 50], 20, 12, node),
    [{ dx: 35, dy: 4 }, { dx: 25, dy: 24 }],
  );
  // Defaults are applied here: a missing horizontal is `centre` and a missing vertical `middle`.
  assert.deepStrictEqual(
    stackLabelOffsets({ vertical: 'top' }, [30, 30], 20, 12, node),
    stackLabelOffsets({ horizontal: 'centre', vertical: 'top' }, [30, 30], 20, 12, node),
  );
  assert.deepStrictEqual(
    stackLabelOffsets({ horizontal: 'left' }, [30, 30], 20, 12, node),
    stackLabelOffsets({ horizontal: 'left', vertical: 'middle' }, [30, 30], 20, 12, node),
  );
  // No alignment object at all still stacks, once there is more than one label.
  assert.deepStrictEqual(stackLabelOffsets(undefined, [30, 30], 20, 12, node), [
    { dx: 0, dy: 4 }, { dx: 0, dy: 24 },
  ]);
}

// --- margins --------------------------------------------------------------------------------------
{
  // Asymmetric on both axes, so splitting the difference is distinguishable from ignoring them.
  const margins = { top: 4, right: 10, bottom: 20, left: 2 };
  // Edge-aligned: pushed inward by that edge's margin, with the far edges negative.
  assert.deepStrictEqual(marginOffset({ horizontal: 'left', vertical: 'top' }, margins), { dx: 2, dy: 4 });
  assert.deepStrictEqual(marginOffset({ horizontal: 'right', vertical: 'bottom' }, margins), { dx: -10, dy: -20 });
  // Anything else splits the difference, per axis independently.
  assert.deepStrictEqual(marginOffset({ horizontal: 'centre', vertical: 'middle' }, margins), { dx: -4, dy: -8 });
  assert.deepStrictEqual(marginOffset({ horizontal: 'left', vertical: 'middle' }, margins), { dx: 2, dy: -8 });
  assert.deepStrictEqual(marginOffset({ horizontal: 'outside-left', vertical: 'top' }, margins), { dx: -4, dy: 4 });
  // A numeric alignment is not an edge, so it splits too.
  assert.deepStrictEqual(marginOffset({ horizontal: 5, vertical: 5 }, margins), { dx: -4, dy: -8 });
  // No alignment at all is handled, not thrown on.
  assert.deepStrictEqual(marginOffset(undefined, margins), { dx: -4, dy: -8 });
  assert.deepStrictEqual(marginOffset(null, margins), { dx: -4, dy: -8 });
  // Symmetric margins cancel, which is why the fixture above is not symmetric.
  assert.deepStrictEqual(marginOffset(undefined, { top: 3, right: 3, bottom: 3, left: 3 }), { dx: 0, dy: 0 });
}

// --- label ids ------------------------------------------------------------------------------------
{
  assert.strictEqual(labelId('n1'), `n1${ID_SUFFIX_SEPARATOR}t`);
  assert.strictEqual(indexedLabelId('n1', 0), `n1${ID_SUFFIX_SEPARATOR}t-0`);
  assert.strictEqual(indexedLabelId('n1', 12), `n1${ID_SUFFIX_SEPARATOR}t-12`);
  // The `t-` prefix is what stops an indexed id colliding with the primary one, however the index
  // is spelled.
  assert.notStrictEqual(indexedLabelId('n1', ''), labelId('n1'));
  assert.strictEqual(indexedLabelId('n1', ''), `n1${ID_SUFFIX_SEPARATOR}t-`);
}

// --- label specs ----------------------------------------------------------------------------------
{
  // Absent, null and the empty string are all "no label".
  assert.deepStrictEqual(labelSpecs({}), []);
  assert.deepStrictEqual(labelSpecs({ t: null }), []);
  assert.deepStrictEqual(labelSpecs({ t: undefined }), []);
  assert.deepStrictEqual(labelSpecs({ t: '' }), []);
  // ...but a whitespace string is a label.
  assert.deepStrictEqual(labelSpecs({ t: ' ' }), [{ ...LABEL_BOX_DEFAULTS, t: ' ' }]);

  // A bare string gains the box defaults.
  assert.deepStrictEqual(labelSpecs({ t: 'hello' }), [{ ...LABEL_BOX_DEFAULTS, t: 'hello' }]);
  assert.deepStrictEqual(Object.keys(labelSpecs({ t: 'hello' })[0]).sort(), ['margin', 'padding', 't']);
  // PRESERVED: an object spec is passed through UNTOUCHED, so it does NOT gain them. `t: 'hello'`
  // and `t: { t: 'hello' }` are not equivalent.
  assert.deepStrictEqual(labelSpecs({ t: { t: 'hello' } }), [{ t: 'hello' }]);
  assert.notDeepStrictEqual(labelSpecs({ t: { t: 'hello' } }), labelSpecs({ t: 'hello' }));
  // The object identity is preserved too, not cloned.
  const spec = { t: 'x', margin: 'own' };
  assert.strictEqual(labelSpecs({ t: spec })[0], spec);

  // Lists are flattened to arrays, and nullish entries dropped — but empty strings inside a list
  // are NOT, since the early return only sees the whole value.
  assert.deepStrictEqual(labelSpecs({ t: [{ t: 'a' }, null, { t: 'b' }, undefined] }), [{ t: 'a' }, { t: 'b' }]);
  assert.deepStrictEqual(labelSpecs({ t: [] }), []);
  // Only `''` and nullish are dropped, and the filter tests `null`/`undefined` specifically rather
  // than truthiness — so a `0` or a `false` label survives both gates. Transcribed as found; these
  // are the only inputs on which the two tests differ.
  assert.deepStrictEqual(labelSpecs({ t: 0 }), [0]);
  assert.deepStrictEqual(labelSpecs({ t: false }), [false]);
  assert.deepStrictEqual(labelSpecs({ t: [0, { t: 'a' }, null, ''] }), [0, { t: 'a' }, '']);
  assert.deepStrictEqual(labelSpecs({ t: ['a', 'b'] }), ['a', 'b'],
    'a LIST of strings is not expanded — only a lone string is');

  // The open-combo variant reads `oc.t` instead.
  assert.deepStrictEqual(labelSpecs({ t: 'node', oc: { t: 'combo' } }, true), [{ ...LABEL_BOX_DEFAULTS, t: 'combo' }]);
  assert.deepStrictEqual(labelSpecs({ t: 'node', oc: { t: 'combo' } }, false), [{ ...LABEL_BOX_DEFAULTS, t: 'node' }]);
  assert.deepStrictEqual(labelSpecs({ t: 'node', oc: {} }, true), []);
}

// --- the vertical offset --------------------------------------------------------------------------
{
  // Outside placements are the only ones that turn a keyword into a whole-extent displacement.
  assert.strictEqual(verticalLabelOffset('outside-top', 20, 0, 60), -40);
  assert.strictEqual(verticalLabelOffset('outside-bottom', 20, 0, 60), 40);
  // ...and they ignore the offset entirely.
  assert.strictEqual(verticalLabelOffset('outside-top', 20, 99, 60), -40);
  // In-node keywords defer to `alignOffset`, offset included.
  assert.strictEqual(verticalLabelOffset('top', 20, 0, 60), -20);
  assert.strictEqual(verticalLabelOffset('top', 20, 5, 60), -25);
  assert.strictEqual(verticalLabelOffset('middle', 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset('bottom', 20, 5, 60), 25);
  // A finite number is a nudge from the top.
  assert.strictEqual(verticalLabelOffset(10, 20, 0, 60), -10);
  assert.strictEqual(verticalLabelOffset(0, 20, 0, 60), -20);
  // Everything else contributes nothing — including the unresolved keywords, which is the
  // documented reachable `0`.
  assert.strictEqual(verticalLabelOffset('next', 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset('inherit', 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset('initial', 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset(undefined, 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset(NaN, 20, 5, 60), 0);
  assert.strictEqual(verticalLabelOffset('left', 20, 5, 60), 0, 'a horizontal keyword means nothing here');
}

// --- the horizontal offset ------------------------------------------------------------------------
{
  const box = { x1: 10, y1: 0, x2: 50, y2: 10 };
  // Outside placements mirror the vertical ones.
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'outside-left' }, 30, 0, 100), -65);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'outside-right' }, 30, 0, 100), 65);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'outside-right' }, 30, 99, 100), 65, 'offset ignored');

  // THE SPECIAL CASE: an outside label continuing a column is centred on the supplied box instead.
  // It needs BOTH `next` and the vertical having been undefined.
  assert.strictEqual(
    horizontalLabelOffset({ horizontal: 'outside-left', vertical: 'next', verticalWasUndefined: true }, 30, 0, 100, box),
    30,
  );
  assert.strictEqual(
    horizontalLabelOffset({ horizontal: 'outside-right', vertical: 'next', verticalWasUndefined: true }, 30, 0, 100, box),
    30,
    'the box centre, so the side no longer matters',
  );
  // An explicitly requested `next` does NOT get it.
  assert.strictEqual(
    horizontalLabelOffset({ horizontal: 'outside-left', vertical: 'next', verticalWasUndefined: false }, 30, 0, 100, box),
    -65,
  );
  // Nor does an undefined vertical that resolved to something else.
  assert.strictEqual(
    horizontalLabelOffset({ horizontal: 'outside-left', vertical: 'middle', verticalWasUndefined: true }, 30, 0, 100, box),
    -65,
  );

  // In-node keywords and numbers defer to `alignOffset`. Note the type test here is `typeof number`,
  // so unlike the vertical, NaN takes this branch.
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'left' }, 30, 0, 100), -35);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'centre' }, 30, 5, 100), 0);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'right' }, 30, 5, 100), 40);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 10 }, 30, 0, 100), -25);
  assert.strictEqual(horizontalLabelOffset({ horizontal: NaN }, 30, 0, 100), -35,
    'NaN reaches alignOffset here, where it degrades to `left`');
  // Anything else contributes nothing.
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'next' }, 30, 5, 100), 0);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'inherit' }, 30, 5, 100), 0);
  assert.strictEqual(horizontalLabelOffset({ horizontal: undefined }, 30, 5, 100), 0);
  assert.strictEqual(horizontalLabelOffset({ horizontal: 'top' }, 30, 5, 100), 0);
}

// --- resolving the vertical -----------------------------------------------------------------------
{
  // An explicit vertical passes through, and is marked as defined.
  assert.deepStrictEqual(resolveVertical({ vertical: 'top' }, false, null),
    { vertical: 'top', verticalWasUndefined: false });
  assert.deepStrictEqual(resolveVertical({ vertical: 0 }, false, null),
    { vertical: 0, verticalWasUndefined: false }, 'zero is a real alignment');
  assert.deepStrictEqual(resolveVertical({ vertical: 'next' }, true, previous()),
    { vertical: 'next', verticalWasUndefined: false });

  // Absent, with no previous label: `middle`, unless the caller asked for below-placement AND named
  // no horizontal.
  assert.deepStrictEqual(resolveVertical({}, false, null),
    { vertical: 'middle', verticalWasUndefined: true });
  assert.deepStrictEqual(resolveVertical({}, true, null),
    { vertical: 'outside-bottom', verticalWasUndefined: true });
  assert.deepStrictEqual(resolveVertical({ horizontal: 'left' }, true, null),
    { vertical: 'middle', verticalWasUndefined: true },
    'a named horizontal suppresses the below-placement, but the VERTICAL is still undefined');
  assert.deepStrictEqual(resolveVertical({ horizontal: 'left' }, false, null),
    { vertical: 'middle', verticalWasUndefined: true });
  // No position object at all.
  assert.deepStrictEqual(resolveVertical(undefined, true, null),
    { vertical: 'outside-bottom', verticalWasUndefined: true });
  assert.deepStrictEqual(resolveVertical(null, false, null),
    { vertical: 'middle', verticalWasUndefined: true });

  // Absent, WITH a previous label: `next` to continue the stack, or `middle` when this label names a
  // horizontal and the previous label is outside the node.
  assert.deepStrictEqual(resolveVertical({}, false, previous()),
    { vertical: 'next', verticalWasUndefined: true });
  assert.deepStrictEqual(resolveVertical({ horizontal: 'left' }, false, previous({ outside: true })),
    { vertical: 'middle', verticalWasUndefined: true });
  assert.deepStrictEqual(resolveVertical({ horizontal: 'left' }, false, previous({ outside: false })),
    { vertical: 'next', verticalWasUndefined: true },
    'an inside previous label does not break the stack');
  assert.deepStrictEqual(resolveVertical({}, false, previous({ outside: true })),
    { vertical: 'next', verticalWasUndefined: true },
    'and neither does an outside one when no horizontal is named');

  // `inherit` with no previous label collapses to `initial` and is then resolved.
  assert.deepStrictEqual(resolveVertical({ vertical: 'inherit' }, true, null),
    { vertical: 'outside-bottom', verticalWasUndefined: false });
  assert.deepStrictEqual(resolveVertical({ vertical: 'inherit' }, false, null),
    { vertical: 'middle', verticalWasUndefined: false });
  // ...but with a previous label it survives as `inherit`.
  assert.deepStrictEqual(resolveVertical({ vertical: 'inherit' }, false, previous()),
    { vertical: 'inherit', verticalWasUndefined: false });
  // An explicit `initial` is resolved like an absent one, while still counting as defined.
  assert.deepStrictEqual(resolveVertical({ vertical: 'initial' }, true, null),
    { vertical: 'outside-bottom', verticalWasUndefined: false });

  // THE NaN TRAP: a NaN vertical counts as UNDEFINED, so the label gets the inferred placement
  // rather than being positioned at NaN.
  assert.deepStrictEqual(resolveVertical({ vertical: NaN }, true, null),
    { vertical: NaN, verticalWasUndefined: true });
  assert.strictEqual(resolveVertical({ vertical: NaN }, true, null).verticalWasUndefined, true);
  // ...whereas any other number is defined.
  assert.strictEqual(resolveVertical({ vertical: 5 }, true, null).verticalWasUndefined, false);
  assert.strictEqual(resolveVertical({ vertical: Infinity }, true, null).verticalWasUndefined, false);
  // A NaN horizontal makes the position undefined too, and no longer suppresses below-placement.
  assert.deepStrictEqual(resolveVertical({ horizontal: NaN }, true, null),
    { vertical: 'middle', verticalWasUndefined: true },
    'a NaN horizontal is still PRESENT, so it suppresses the below-placement while counting as undefined');

  // A compass point counts as DEFINED even though it names no vertical, because the whole alignment
  // then comes from the table.
  assert.deepStrictEqual(resolveVertical('n', true, null),
    { vertical: 'outside-bottom', verticalWasUndefined: false });
  assert.strictEqual(resolveVertical('nonsense', true, null).verticalWasUndefined, true,
    'a string that is not a compass point is not a position');
}

// --- resolving the horizontal ---------------------------------------------------------------------
{
  // An explicit horizontal passes through.
  assert.deepStrictEqual(resolveHorizontal({ horizontal: 'left' }, 'middle', null),
    { horizontal: 'left', horizontalWasUndefined: false });
  assert.deepStrictEqual(resolveHorizontal({ horizontal: 0 }, 'middle', null),
    { horizontal: 0, horizontalWasUndefined: false });

  // Absent, no previous label: `centre`.
  assert.deepStrictEqual(resolveHorizontal({}, 'middle', null),
    { horizontal: 'centre', horizontalWasUndefined: true });
  assert.deepStrictEqual(resolveHorizontal(undefined, 'next', null),
    { horizontal: 'centre', horizontalWasUndefined: true });

  // Absent, with a previous label: `next` only when this label can genuinely continue that column,
  // which needs the verticals to agree — or this one to be `next`/`inherit`.
  assert.deepStrictEqual(resolveHorizontal({}, 'middle', previous({ vertical: 'middle' })),
    { horizontal: 'next', horizontalWasUndefined: true },
    'matching verticals continue the column');
  assert.deepStrictEqual(resolveHorizontal({}, 'top', previous({ vertical: 'top' })),
    { horizontal: 'next', horizontalWasUndefined: true });
  assert.deepStrictEqual(resolveHorizontal({}, 'top', previous({ vertical: 'bottom' })),
    { horizontal: 'centre', horizontalWasUndefined: true },
    'mismatched verticals cannot continue a column');
  assert.deepStrictEqual(resolveHorizontal({}, 'inherit', previous({ vertical: 'bottom' })),
    { horizontal: 'next', horizontalWasUndefined: true },
    '`inherit` continues regardless of the previous vertical');

  // THE FINAL ADJUSTMENT: `next` on both axes becomes `inherit`.
  assert.deepStrictEqual(resolveHorizontal({}, 'next', previous({ vertical: 'anything' })),
    { horizontal: 'inherit', horizontalWasUndefined: true });
  // ...and it applies to an EXPLICIT `next` horizontal too.
  assert.deepStrictEqual(resolveHorizontal({ horizontal: 'next' }, 'next', null),
    { horizontal: 'inherit', horizontalWasUndefined: false });
  assert.deepStrictEqual(resolveHorizontal({ horizontal: 'next' }, 'middle', null),
    { horizontal: 'next', horizontalWasUndefined: false },
    'a `next` horizontal alongside any other vertical stays `next`');

  // The same NaN rule as the vertical.
  assert.strictEqual(resolveHorizontal({ horizontal: NaN }, 'middle', null).horizontalWasUndefined, true);
  assert.strictEqual(resolveHorizontal({ horizontal: NaN }, 'middle', null).horizontal, 'centre',
    'a NaN horizontal is REPLACED, not passed through — unlike a NaN vertical');
  assert.strictEqual(resolveHorizontal({ horizontal: 5 }, 'middle', null).horizontalWasUndefined, false);
  // A compass point counts as defined, and is read for its `horizontal` property — which a string
  // does not have, so it comes out undefined. Transcribed as found.
  const compass = resolveHorizontal('n', 'middle', null);
  assert.strictEqual(compass.horizontalWasUndefined, false);
  assert.strictEqual(compass.horizontal, undefined);
}

// --- the whole alignment --------------------------------------------------------------------------
{
  // A compass point short-circuits to the table, WITHOUT the flags — nothing was inferred.
  assert.deepStrictEqual(resolveAlignment('ne', true, previous()), COMPASS_ALIGNMENTS.ne);
  assert.strictEqual(resolveAlignment('ne', true, previous()), COMPASS_ALIGNMENTS.ne, 'the table entry itself');
  assert.strictEqual('verticalWasUndefined' in resolveAlignment('n', true, null), false);

  // Otherwise both halves are resolved, and the vertical feeds the horizontal.
  assert.deepStrictEqual(resolveAlignment({}, true, null), {
    vertical: 'outside-bottom', horizontal: 'centre',
    verticalWasUndefined: true, horizontalWasUndefined: true,
  });
  assert.deepStrictEqual(resolveAlignment({}, false, previous({ vertical: 'x' })), {
    vertical: 'next', horizontal: 'inherit',
    verticalWasUndefined: true, horizontalWasUndefined: true,
  });
  assert.deepStrictEqual(resolveAlignment({ horizontal: 'left' }, true, null), {
    vertical: 'middle', horizontal: 'left',
    verticalWasUndefined: true, horizontalWasUndefined: false,
  }, 'the flags are per axis: this position named a horizontal and left the vertical out');
  assert.deepStrictEqual(resolveAlignment({ vertical: 'top' }, true, previous({ vertical: 'top' })), {
    vertical: 'top', horizontal: 'next',
    verticalWasUndefined: false, horizontalWasUndefined: true,
  }, 'the resolved vertical is what the horizontal is matched against');
}

// --- which axis may stretch -----------------------------------------------------------------------
{
  const inside = {
    vertical: 'middle', horizontal: 'left', verticalWasUndefined: false, horizontalWasUndefined: false,
  };
  // 1. Suppressed wins over everything.
  assert.strictEqual(stretchAxis(inside, 'stretch', 'middle', 'left', true), 'none');
  assert.strictEqual(stretchAxis(undefined, 'stretch', 'middle', 'left', true), 'none');
  // 2. No alignment at all stretches vertically.
  assert.strictEqual(stretchAxis(undefined, 'fit', 'middle', 'left', false), 'vertical');
  // The test for "no alignment at all" is `undefined ===`, not truthiness: a `null` alignment falls
  // through to the destructure and throws. Transcribed as found, and pinned because a falsy test
  // here would quietly turn a caller's `null` into the default instead of a visible error.
  assert.throws(() => stretchAxis(null, 'fit', 'middle', 'left', false), TypeError);
  // 3. Either axis outside: nothing to fill. Tested on both axes and with a partial keyword.
  assert.strictEqual(stretchAxis({ vertical: 'outside-top', horizontal: 'centre' }, 'stretch', 'middle', 'left', false), 'none');
  assert.strictEqual(stretchAxis({ vertical: 'middle', horizontal: 'outside-right' }, 'stretch', 'middle', 'left', false), 'none');
  // A numeric alignment is not a string, so it cannot be `outside` — this is what the typeof guards
  // are for.
  assert.strictEqual(stretchAxis({ vertical: 5, horizontal: 5, verticalWasUndefined: true, horizontalWasUndefined: false }, 'fit', 'middle', 'left', false), 'horizontal');
  // 4. The flags: vertical omitted, horizontal named -> horizontal.
  assert.strictEqual(stretchAxis(
    { vertical: 'middle', horizontal: 'left', verticalWasUndefined: true, horizontalWasUndefined: false },
    'fit', 'top', 'centre', false,
  ), 'horizontal');
  // ...and it is specifically that combination: both omitted, or neither, falls through.
  assert.strictEqual(stretchAxis(
    { vertical: 'middle', horizontal: 'left', verticalWasUndefined: true, horizontalWasUndefined: true },
    'fit', 'top', 'centre', false,
  ), 'vertical');
  assert.strictEqual(stretchAxis(
    { vertical: 'middle', horizontal: 'left', verticalWasUndefined: false, horizontalWasUndefined: false },
    'fit', 'top', 'centre', false,
  ), 'vertical');
  // The fit mode is the other way in: `stretch` forces horizontal whatever the flags say.
  assert.strictEqual(stretchAxis(inside, 'stretch', 'top', 'centre', false), 'horizontal');
  assert.strictEqual(stretchAxis(inside, 'shrink', 'top', 'centre', false), 'vertical');
  // 5. A middle-aligned label pinned left or right stretches across; anything else down.
  assert.strictEqual(stretchAxis(inside, 'fit', 'middle', 'left', false), 'horizontal');
  assert.strictEqual(stretchAxis(inside, 'fit', 'middle', 'right', false), 'horizontal');
  assert.strictEqual(stretchAxis(inside, 'fit', 'middle', 'centre', false), 'vertical');
  assert.strictEqual(stretchAxis(inside, 'fit', 'top', 'left', false), 'vertical');
  assert.strictEqual(stretchAxis(inside, 'fit', 'middle', 5, false), 'vertical');
  // The RESOLVED values are what step 5 reads, not the alignment object's own.
  assert.strictEqual(stretchAxis(
    { vertical: 'top', horizontal: 'centre', verticalWasUndefined: false, horizontalWasUndefined: false },
    'fit', 'middle', 'left', false,
  ), 'horizontal');
}

console.log('core-label-alignment: all assertions passed');
