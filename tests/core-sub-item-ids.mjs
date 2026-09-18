/**
 * Persisted suite for `src/subItemIds.js` (2 importers).
 *
 * Sub-ids are the strings hit testing returns *and* the strings callers pass to the public API, so this
 * vocabulary is part of the library's contract. That makes almost everything here a recovered fact rather
 * than an implementation detail, and it makes the negative cases as important as the positive ones: a
 * pattern that matched too much would silently reinterpret a caller's id as something else.
 *
 * The suite is organised around the ways this parser can be wrong without looking wrong.
 *
 *  - **The fixed corruption.** The donut branch read `parseInt("getGraphEngine", 10)`, which is `NaN`, so
 *    every donut segment reported `index: NaN` and they were indistinguishable from one another. Pinned by
 *    parsing several segments and asserting they differ — the uncorrected version passes any test that only
 *    checks `type: 'donut'`.
 *  - **Two reversed indices.** Glyph slots and end-decoration glyph slots both return `count - 1 - slot`,
 *    because glyphs are stored in the opposite order to the one they are addressed in. A reversal is
 *    invisible in any fixture with fewer than three glyphs, or with a symmetric one, so both are asserted
 *    on a list of four with distinguishable members.
 *  - **Slot addressing is conditional.** A bare integer means a glyph slot only for links and for *plain*
 *    nodes: a node carrying `u`, `c` or `fi` has those slots taken, so the integer cannot mean a slot there
 *    and has to fall through to position matching. Each of the three blockers is asserted separately,
 *    because a test using only one would pass an implementation that checked only that one.
 *  - **Order of resolution.** The branches are tried in a fixed order and several patterns overlap — `t1`
 *    is both an end label and, with glyphs present, not a glyph; `n` is both a compass glyph position and
 *    the prefix of `n-resize`. Where two branches could claim a string, the winner is asserted.
 *  - **"A glyph that is gone" versus "not a glyph at all".** A sub-id matching the glyph pattern but
 *    resolving to nothing still reports `type: 'glyph'` with no index, which is what lets a caller
 *    distinguish a removed glyph from an unrecognised string. The `UNKNOWN` result is a different shape
 *    entirely.
 *
 * One sharp edge is pinned as-written: **`UNKNOWN` is a shared frozen-by-convention object**, returned by
 * reference from every unmatched call. Nothing mutates it today, and a caller that did would corrupt every
 * later miss. Asserted by identity so the sharing is explicit rather than incidental.
 *
 * Run: node core-sub-item-ids.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { parseSubId } from '../src/chart/subItemIds.js';

/** A glyph, as the parser reads it: `p` is its declared position, `r` its radius. */
const glyph = (p, r) => ({ p, r });

/** Item fixtures. Only the fields the parser looks at are present. */
const node = (extra = {}) => ({ type: 'node', ...extra });
const link = (extra = {}) => ({ type: 'link', ...extra });

// --- labels ---------------------------------------------------------------------------------------
{
  // The bare `t` is the item's label, on either kind of item, and carries no index.
  assert.deepStrictEqual(parseSubId(node(), 't'), { subId: 't', type: 'label' });
  assert.deepStrictEqual(parseSubId(link(), 't'), { subId: 't', type: 'label' });
  // No `index` key at all, rather than `index: undefined` -- callers test with `in` or truthiness and the
  // difference is visible to `deepStrictEqual` above.
  assert.strictEqual('index' in parseSubId(node(), 't'), false);
}
{
  // `t-3` is one of several labels, and the index is a NUMBER, not the substring.
  assert.deepStrictEqual(parseSubId(node(), 't-3'), { subId: 't-3', type: 'label', index: 3 });
  assert.deepStrictEqual(parseSubId(node(), 't-0'), { subId: 't-0', type: 'label', index: 0 });
  assert.deepStrictEqual(parseSubId(node(), 't-12'), { subId: 't-12', type: 'label', index: 12 });
  assert.strictEqual(typeof parseSubId(node(), 't-3').index, 'number');
  // The label branches are checked BEFORE anything item-type-specific, so they work on a bare item with
  // no glyphs, no donut and no decorations.
  assert.strictEqual(parseSubId({ type: 'combo' }, 't-1').type, 'label');
}
{
  // NOT indexed labels. `t-` and `t-x` are rejected outright rather than parsed as `NaN`, which is what a
  // `parseInt` without the pattern guard would produce.
  for (const subId of ['t-', 't-x', 't--1', 't-1x', 'tt-1', 't -1']) {
    assert.strictEqual(parseSubId(node(), subId).type, undefined, `${subId} is not a label`);
  }
  // A negative index is not expressible, because the pattern is `\d+`.
  assert.strictEqual(parseSubId(node(), 't--3').type, undefined);
}

// --- the bubble -----------------------------------------------------------------------------------
{
  assert.deepStrictEqual(parseSubId(node(), 'bu'), { subId: 'bu', type: 'bubble' });
  assert.deepStrictEqual(parseSubId(link(), 'bu'), { subId: 'bu', type: 'bubble' });
  // Exact match only -- `bu0` is not a bubble, and importantly is not silently accepted as one.
  assert.strictEqual(parseSubId(node(), 'bu0').type, undefined);
  assert.strictEqual(parseSubId(node(), 'bub').type, undefined);
  assert.strictEqual(parseSubId(node(), 'b').type, undefined);
}

// --- THE FIXED CORRUPTION: donut segment indices --------------------------------------------------
{
  // As transcribed, this branch read `parseInt("getGraphEngine", 10)` -- NaN -- so every segment reported
  // `index: NaN` and no two were distinguishable. Predicted by `audit:substitutions` before the region
  // was read, and confirmed on reading it.
  //
  // The assertion that separates the two readings is not "is it a donut" but "do different segments give
  // different answers". Both are here, the second doing the real work.
  const donutNode = node({ donut: [{}, {}, {}] });
  assert.deepStrictEqual(parseSubId(donutNode, 'do0'), { subId: 'do0', index: 0, type: 'donut' });
  assert.deepStrictEqual(parseSubId(donutNode, 'do1'), { subId: 'do1', index: 1, type: 'donut' });
  assert.deepStrictEqual(parseSubId(donutNode, 'do12'), { subId: 'do12', index: 12, type: 'donut' });

  const indices = ['do0', 'do1', 'do2', 'do3'].map(subId => parseSubId(donutNode, subId).index);
  assert.deepStrictEqual(indices, [0, 1, 2, 3]);
  assert.strictEqual(new Set(indices).size, 4, 'four distinct indices, not four NaNs');
  indices.forEach(index => assert.ok(!Number.isNaN(index), 'and none of them is NaN'));
}
{
  // A donut sub-id needs a node WITH a donut. On a node without one, or on a link, it falls through --
  // and lands nowhere, because nothing else claims `do0`.
  assert.strictEqual(parseSubId(node(), 'do0').type, undefined, 'no donut on the node');
  assert.strictEqual(parseSubId(link({ donut: [{}] }), 'do0').type, undefined, 'links have no donut');
  // The pattern rejects a leading zero on a multi-digit segment -- `do01` is not segment 1. Transcribed
  // as found: the alternation is `[0-9]|[1-9]\d+`, which is deliberate rather than accidental, since a
  // leading zero would let two different strings address the same segment.
  const donutNode = node({ donut: [{}] });
  assert.strictEqual(parseSubId(donutNode, 'do01').type, undefined);
  assert.strictEqual(parseSubId(donutNode, 'do').type, undefined);
  assert.strictEqual(parseSubId(donutNode, 'do-1').type, undefined);
}

// --- arrowheads -----------------------------------------------------------------------------------
{
  // `a1`/`a2` on a link that has an arrowhead at either end. Note the result carries NO index or end --
  // the sub-id itself is the only distinguisher, which is a limitation of the returned shape rather than
  // of the parser.
  const arrowLink = link({ a1: true });
  assert.deepStrictEqual(parseSubId(arrowLink, 'a1'), { subId: 'a1', type: 'arrowhead' });
  assert.deepStrictEqual(parseSubId(arrowLink, 'a2'), { subId: 'a2', type: 'arrowhead' });
  assert.strictEqual('index' in parseSubId(arrowLink, 'a1'), false);
  assert.strictEqual('linkEnd' in parseSubId(arrowLink, 'a1'), false);
  // EITHER end being present enables BOTH sub-ids. Transcribed as found -- the guard is `a1 || a2`, so a
  // link with only a tail arrow still reports `a2` as an arrowhead.
  assert.strictEqual(parseSubId(link({ a2: true }), 'a1').type, 'arrowhead');
  // With neither, nothing matches.
  assert.strictEqual(parseSubId(link(), 'a1').type, undefined);
  // And a node never has one, whatever it carries.
  assert.strictEqual(parseSubId(node({ a1: true }), 'a1').type, undefined);
  // Only 1 and 2 exist.
  assert.strictEqual(parseSubId(arrowLink, 'a0').type, undefined);
  assert.strictEqual(parseSubId(arrowLink, 'a3').type, undefined);
  assert.strictEqual(parseSubId(arrowLink, 'a').type, undefined);
}

// --- glyphs by slot: the reversed index, and when slots are addressable ---------------------------
{
  // THE REVERSAL. Glyphs are stored in the opposite order to the one they are addressed in, so slot `n`
  // resolves to index `count - 1 - n`. A list of four with distinguishable positions is the minimum that
  // makes a reversal visible -- with two it is a swap that a symmetric fixture hides, and with one it is
  // the identity.
  const glyphs = [glyph('n'), glyph('e'), glyph('s'), glyph('w')];
  const plainNode = node({ g: glyphs });
  assert.deepStrictEqual(parseSubId(plainNode, '0'), { subId: '0', index: 3, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, '1'), { subId: '1', index: 2, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, '2'), { subId: '2', index: 1, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, '3'), { subId: '3', index: 0, type: 'glyph' });
  // Reversal stated as the property rather than four literals, so the intent survives a fixture change.
  for (let slot = 0; slot < glyphs.length; slot++) {
    assert.strictEqual(parseSubId(plainNode, String(slot)).index, glyphs.length - 1 - slot);
  }
  // A slot past the end resolves to nothing -- but is STILL reported as a glyph, so a caller can tell a
  // removed glyph from an unrecognised string.
  assert.deepStrictEqual(parseSubId(plainNode, '4'), { subId: '4', index: undefined, type: 'glyph' });
}
{
  // Links address slots the same way.
  const glyphLink = link({ g: [glyph('n'), glyph('e'), glyph('s')] });
  assert.strictEqual(parseSubId(glyphLink, '0').index, 2);
  assert.strictEqual(parseSubId(glyphLink, '2').index, 0);
}
{
  // SLOTS ARE NOT ADDRESSABLE on a node carrying `u`, `c` or `fi` -- those features take the glyph slots,
  // so a bare integer cannot mean a slot and has to fall through to position matching instead.
  //
  // Each blocker is asserted separately. A test using only one would pass an implementation that checked
  // only that one, and there is nothing in the code's shape to suggest which.
  const glyphs = () => [glyph('n'), glyph('e'), glyph('s'), glyph('w')];
  for (const blocker of ['u', 'c', 'fi']) {
    const blocked = node({ g: glyphs(), [blocker]: true });
    // Slot 0 no longer resolves by slot. Nor by position, since no glyph declares position 0 -- so the
    // answer is "a glyph, but gone".
    assert.deepStrictEqual(parseSubId(blocked, '0'),
      { subId: '0', index: undefined, type: 'glyph' },
      `${blocker} blocks slot addressing`);
    assert.notStrictEqual(parseSubId(blocked, '0').index, 3,
      `${blocker}: and specifically does not resolve to the reversed slot`);
  }
  // Without any blocker, the same sub-id does resolve -- so the difference is the blocker and not the
  // fixture.
  assert.strictEqual(parseSubId(node({ g: glyphs() }), '0').index, 3);
  // A LINK is unaffected by those fields: the condition is `type === 'link' || (node && !blockers)`.
  assert.strictEqual(parseSubId(link({ g: glyphs(), u: true, c: true, fi: true }), '0').index, 3,
    'links address slots regardless');
}
{
  // The blockers are tested for TRUTHINESS, so a falsy value does not block. Worth pinning because `u`
  // and `c` hold user data and `fi` a fill, and an explicit `false` or empty string is a realistic value.
  for (const falsy of [false, 0, '', null, undefined]) {
    const unblocked = node({ g: [glyph('n'), glyph('e')], u: falsy });
    assert.strictEqual(parseSubId(unblocked, '0').index, 1,
      `u: ${JSON.stringify(falsy)} does not block`);
  }
}

// --- glyphs by declared position ------------------------------------------------------------------
{
  // A COMPASS POINT matches a glyph whose own `p` is that string, and the index is NOT reversed here --
  // position matching returns the real index. That asymmetry with slot addressing is the single most
  // confusing thing in this module, so both halves are asserted side by side.
  const glyphs = [glyph('n'), glyph('e'), glyph('s'), glyph('w')];
  const plainNode = node({ g: glyphs });
  assert.deepStrictEqual(parseSubId(plainNode, 'n'), { subId: 'n', index: 0, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, 'e'), { subId: 'e', index: 1, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, 's'), { subId: 's', index: 2, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(plainNode, 'w'), { subId: 'w', index: 3, type: 'glyph' });
  // Not reversed: `n` is at index 0 and slot 0 is index 3, on the same fixture.
  assert.strictEqual(parseSubId(plainNode, 'n').index, 0);
  assert.strictEqual(parseSubId(plainNode, '0').index, 3);
  // All eight compass points are recognised by the pattern.
  for (const point of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const single = node({ g: [glyph(point)] });
    assert.deepStrictEqual(parseSubId(single, point), { subId: point, index: 0, type: 'glyph' });
  }
}
{
  // AN ANGLE IN DEGREES also works, and matches either the original string or the parsed integer -- so a
  // glyph declaring `p: 90` is found by `'90'` and one declaring `p: '90'` is too.
  assert.strictEqual(parseSubId(node({ g: [glyph(90)], u: true }, ), '90').index, 0,
    'a numeric declared position');
  assert.strictEqual(parseSubId(node({ g: [glyph('90')], u: true }), '90').index, 0,
    'and a string one');
  // The pattern spells the 0..359 range out digit by digit rather than validating numerically, because it
  // also has to reject 360 and above. The boundary is the interesting part.
  const at = (declared, subId) => parseSubId(node({ g: [glyph(declared)], u: true }), subId);
  assert.strictEqual(at(359, '359').index, 0, '359 is the last legal angle');
  assert.strictEqual(at(360, '360').type, undefined, '360 is rejected by the pattern');
  assert.strictEqual(at(400, '400').type, undefined);
  assert.strictEqual(at(1000, '1000').type, undefined);
  // Every hundred-boundary the alternation has to cover, so a missing branch shows up.
  for (const angle of [0, 9, 10, 99, 100, 199, 200, 299, 300, 349, 350, 359]) {
    assert.strictEqual(at(angle, String(angle)).index, 0, `angle ${angle} is legal`);
  }
}
{
  // A `-distance` SUFFIX additionally constrains the glyph's radius, so two glyphs at the same angle and
  // different radii are separately addressable. That is the only reason the suffix exists, and it is what
  // this fixture shows: same position, different `r`.
  const glyphs = [glyph(90, 10), glyph(90, 20)];
  const stacked = node({ g: glyphs, u: true });
  assert.strictEqual(parseSubId(stacked, '90-10').index, 0);
  assert.strictEqual(parseSubId(stacked, '90-20').index, 1);
  // With no suffix, the FIRST match wins -- the loop returns on the first glyph that satisfies it.
  assert.strictEqual(parseSubId(stacked, '90').index, 0);
  // A radius that matches nothing is "a glyph that is gone", not an unknown sub-id.
  assert.deepStrictEqual(parseSubId(stacked, '90-30'),
    { subId: '90-30', index: undefined, type: 'glyph' });
  // A FRACTIONAL distance is legal -- the pattern allows `\d+\.\d+` -- and is parsed as a float.
  const fractional = node({ g: [glyph(45, 12.5)], u: true });
  assert.strictEqual(parseSubId(fractional, '45-12.5').index, 0);
  // But not a bare decimal point or a leading one, which would be ambiguous.
  assert.strictEqual(parseSubId(fractional, '45-.5').type, undefined);
  assert.strictEqual(parseSubId(fractional, '45-12.').type, undefined);
}
{
  // NO RADIUS FILTER is distinct from a radius of ZERO. The sentinel is `null`, so a glyph at radius 0 is
  // addressable by `90-0` and is also matched by a bare `90` -- whereas if the sentinel were 0 the bare
  // form would only ever match zero-radius glyphs.
  const atOrigin = node({ g: [glyph(90, 0)], u: true });
  assert.strictEqual(parseSubId(atOrigin, '90-0').index, 0, 'radius 0 is addressable');
  assert.strictEqual(parseSubId(atOrigin, '90').index, 0, 'and the unfiltered form still matches it');
  // A glyph with NO radius at all is matched by the bare form and not by any suffixed one.
  const noRadius = node({ g: [glyph(90)], u: true });
  assert.strictEqual(parseSubId(noRadius, '90').index, 0);
  assert.strictEqual(parseSubId(noRadius, '90-0').index, undefined,
    'undefined is not a radius of 0');
}
{
  // HOLES IN THE GLYPH LIST are skipped rather than throwing -- a sparse list is normal, since removing a
  // glyph leaves its slot. Note the slot numbering still counts the hole, so slot addressing is by
  // position in the array and not by the nth present glyph.
  const sparse = node({ g: [glyph('n'), null, glyph('s'), undefined] });
  assert.doesNotThrow(() => parseSubId(sparse, 'n'));
  assert.strictEqual(parseSubId(sparse, 'n').index, 0);
  assert.strictEqual(parseSubId(sparse, 's').index, 2);
  assert.strictEqual(parseSubId(sparse, '0').index, 3, 'slot 0 reverses against the full length');
  assert.strictEqual(parseSubId(sparse, '2').index, 1);
  // The hole's own slot resolves to nothing.
  assert.strictEqual(parseSubId(sparse, '1').index, undefined);
}
{
  // AN EMPTY glyph list is still a glyph list: the branch is entered because `g` is truthy, so a
  // glyph-shaped sub-id reports `type: 'glyph'` with no index. An absent `g` skips the branch entirely and
  // the sub-id falls through to whatever comes next.
  assert.deepStrictEqual(parseSubId(node({ g: [] }), 'n'),
    { subId: 'n', index: undefined, type: 'glyph' });
  // With no `g` at all, `n` falls past the glyph branch. It is not a halo and not a bare resize handle,
  // so it is unknown.
  assert.strictEqual(parseSubId(node(), 'n').type, undefined);
}
{
  // AN OPEN COMBO shows its OWN glyph set, from `oc.g`, rather than the collapsed node's `g`. Both are
  // present on this fixture so the wrong one would resolve to a different index.
  const openCombo = node({
    _combo: { open: true },
    g: [glyph('n'), glyph('e'), glyph('s'), glyph('w')],
    oc: { g: [glyph('nw'), glyph('ne')] },
  });
  assert.strictEqual(parseSubId(openCombo, 'nw').index, 0, 'from the open combo\'s list');
  assert.strictEqual(parseSubId(openCombo, 'ne').index, 1);
  // A position only in the collapsed list is NOT found -- which is the assertion that fails if `g` is
  // read instead of `oc.g`.
  assert.strictEqual(parseSubId(openCombo, 'w').index, undefined);
  // Slot addressing reverses against the OPEN list's length, 2, not the collapsed list's 4.
  assert.strictEqual(parseSubId(openCombo, '0').index, 1);
  // A CLOSED combo uses the collapsed node's list, so the same node reads the other way.
  const closedCombo = node({
    _combo: { open: false },
    g: [glyph('n'), glyph('e'), glyph('s'), glyph('w')],
    oc: { g: [glyph('nw')] },
  });
  assert.strictEqual(parseSubId(closedCombo, 'w').index, 3);
  assert.strictEqual(parseSubId(closedCombo, 'nw').index, undefined);
}

// --- halos ----------------------------------------------------------------------------------------
{
  // `ha0` through `ha9`, nodes only. The pattern is a SINGLE digit, so there is no `ha10` -- ten halos is
  // the ceiling, and that is a real limit of the addressing scheme rather than of the parser.
  for (let halo = 0; halo <= 9; halo++) {
    const subId = `ha${halo}`;
    assert.deepStrictEqual(parseSubId(node(), subId), { subId, type: 'halo' });
  }
  assert.strictEqual(parseSubId(node(), 'ha10').type, undefined, 'no eleventh halo');
  assert.strictEqual(parseSubId(node(), 'ha').type, undefined);
  // NOTE: the result carries no index, so the halo number is recoverable only from the sub-id string.
  assert.strictEqual('index' in parseSubId(node(), 'ha3'), false);
  // Links have no halos.
  assert.strictEqual(parseSubId(link(), 'ha0').type, undefined);
  // A halo needs no `halo` field on the item -- unlike a donut, which does. Transcribed as found.
  assert.strictEqual(parseSubId(node(), 'ha0').type, 'halo');
}

// --- end decorations: glyphs and labels on a link's ends ------------------------------------------
{
  // `7-t1` is glyph 7 on end decoration 1, and the index is reversed against THAT decoration's own glyph
  // list -- a second reversal, on a second list, and the one most likely to be missed.
  const decorated = link({
    t1: { g: [glyph('n'), glyph('e'), glyph('s'), glyph('w')] },
    t2: { g: [glyph('n'), glyph('e')] },
  });
  assert.deepStrictEqual(parseSubId(decorated, '0-t1'),
    { subId: '0-t1', linkEnd: 't1', index: 3, type: 'glyph' });
  assert.deepStrictEqual(parseSubId(decorated, '3-t1'),
    { subId: '3-t1', linkEnd: 't1', index: 0, type: 'glyph' });
  // The other end reverses against its own, shorter list -- so the two ends give different indices for
  // the same slot, which is what proves the right list is being measured.
  assert.deepStrictEqual(parseSubId(decorated, '0-t2'),
    { subId: '0-t2', linkEnd: 't2', index: 1, type: 'glyph' });
  assert.notStrictEqual(parseSubId(decorated, '0-t1').index, parseSubId(decorated, '0-t2').index);
  // `linkEnd` names the end, which is how a caller knows which decoration the index is into.
  assert.strictEqual(parseSubId(decorated, '2-t1').linkEnd, 't1');
  assert.strictEqual(parseSubId(decorated, '1-t2').linkEnd, 't2');
}
{
  // The end decoration must be an OBJECT with glyphs. A truthy-but-plain `t1` -- a string label, which is
  // the common case -- enables the branch's guard but fails its inner test, so the sub-id falls through
  // and lands nowhere.
  const stringLabel = link({ t1: 'hello' });
  assert.strictEqual(parseSubId(stringLabel, '0-t1').type, undefined,
    'a string end label carries no glyphs');
  const noGlyphs = link({ t1: { text: 'hello' } });
  assert.strictEqual(parseSubId(noGlyphs, '0-t1').type, undefined);
  // And the end asked for has to be the one that exists: `0-t2` on a link with only `t1` falls through.
  const onlyFirst = link({ t1: { g: [glyph('n')] } });
  assert.strictEqual(parseSubId(onlyFirst, '0-t1').index, 0);
  assert.strictEqual(parseSubId(onlyFirst, '0-t2').type, undefined);
  // Nodes never take this path.
  assert.strictEqual(parseSubId(node({ t1: { g: [glyph('n')] } }), '0-t1').type, undefined);
}
{
  // `t1`/`t2` alone are the END LABELS, and they carry `linkEnd` but no index.
  const labelled = link({ t1: 'a', t2: 'b' });
  assert.deepStrictEqual(parseSubId(labelled, 't1'), { subId: 't1', linkEnd: 't1', type: 'label' });
  assert.deepStrictEqual(parseSubId(labelled, 't2'), { subId: 't2', linkEnd: 't2', type: 'label' });
  // EITHER end being present enables both sub-ids, as with arrowheads -- the guard is `t1 || t2` and the
  // per-end check is only on which branch to take.
  assert.strictEqual(parseSubId(link({ t2: 'b' }), 't1').linkEnd, 't1');
  // With neither, nothing matches, and `t1` is not mistaken for the plain label `t`.
  assert.strictEqual(parseSubId(link(), 't1').type, undefined);
  assert.strictEqual(parseSubId(node({ t1: 'a' }), 't1').type, undefined, 'nodes have no end labels');
  // Only 1 and 2.
  assert.strictEqual(parseSubId(labelled, 't3').type, undefined);
  assert.strictEqual(parseSubId(labelled, 't0').type, undefined);
}

// --- resize handles -------------------------------------------------------------------------------
{
  // A resize handle is named as its CSS cursor, which is why the suffix is there: the same string serves
  // as the sub-id and as the value assigned to `style.cursor`. Nodes only.
  for (const point of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const subId = `${point}-resize`;
    assert.deepStrictEqual(parseSubId(node(), subId), { subId, type: 'resize' });
    assert.strictEqual(parseSubId(link(), subId).type, undefined, `${subId} is node-only`);
  }
  // Not the CSS handles that exist but the chart does not offer.
  assert.strictEqual(parseSubId(node(), 'col-resize').type, undefined);
  assert.strictEqual(parseSubId(node(), 'resize').type, undefined);
  assert.strictEqual(parseSubId(node(), 'n-resizes').type, undefined);
}

// --- resolution order, where two branches could claim a string ------------------------------------
{
  // `t1` IS AN END LABEL, NOT A GLYPH, even on a link that has glyphs -- because the glyph pattern does
  // not match `t1` at all. Worth asserting because both branches involve `t1`-shaped strings and the
  // glyph branch is tried first.
  const both = link({ g: [glyph('n')], t1: 'a' });
  assert.deepStrictEqual(parseSubId(both, 't1'), { subId: 't1', linkEnd: 't1', type: 'label' });
}
{
  // `n` IS A GLYPH, NOT THE PREFIX OF A RESIZE HANDLE, and `n-resize` is a handle and not a glyph at
  // angle... nothing. The two patterns are disjoint, but the glyph branch runs first and its
  // `-distance` suffix makes `n-resize` superficially glyph-shaped, so the separation is asserted.
  const resizable = node({ g: [glyph('n')] });
  assert.strictEqual(parseSubId(resizable, 'n').type, 'glyph');
  assert.strictEqual(parseSubId(resizable, 'n-resize').type, 'resize');
  // A numeric glyph with a distance is not confused with a handle either.
  const angled = node({ g: [glyph(90, 5)], u: true });
  assert.strictEqual(parseSubId(angled, '90-5').type, 'glyph');
}
{
  // THE GLYPH BRANCH SHADOWS THE HALO BRANCH FOR NOTHING, but it does shadow the fall-through: on a node
  // with glyphs, an unmatched glyph-shaped sub-id stops at `type: 'glyph'` and never reaches the halo,
  // end-label or resize checks. `ha0` is not glyph-shaped so it still gets through -- asserted because
  // the ordering makes it look as though it might not.
  const withGlyphs = node({ g: [glyph('e')] });
  assert.strictEqual(parseSubId(withGlyphs, 'ha0').type, 'halo');
  assert.strictEqual(parseSubId(withGlyphs, 'nw-resize').type, 'resize');
  // But a compass point with no matching glyph is claimed by the glyph branch and does NOT fall through
  // to anything else -- which is the behaviour that lets a caller distinguish "gone" from "unknown".
  assert.deepStrictEqual(parseSubId(withGlyphs, 'sw'),
    { subId: 'sw', index: undefined, type: 'glyph' });
}
{
  // The plain label `t` is checked FIRST, before any item-type branch, so it wins on every item shape --
  // including a link whose `t1` is set, where `t` might plausibly have meant an end label.
  assert.deepStrictEqual(parseSubId(link({ t1: 'a', g: [glyph('n')] }), 't'),
    { subId: 't', type: 'label' });
}

// --- the unknown result ---------------------------------------------------------------------------
{
  // Nothing recognised gives a two-key object with both values undefined -- a different SHAPE from
  // "a glyph that is gone", which is the distinction the whole `type: 'glyph'` fall-through exists for.
  const unknown = parseSubId(node(), 'nonsense');
  assert.deepStrictEqual(unknown, { subId: undefined, type: undefined });
  assert.strictEqual('index' in unknown, false);
  // NOTE `subId` IS UNDEFINED HERE, not echoed back. Every recognised result carries the sub-id; the
  // unknown one does not, so a caller cannot log what it failed to parse from the result alone.
  assert.strictEqual(unknown.subId, undefined);

  const goneGlyph = parseSubId(node({ g: [] }), 'n');
  assert.strictEqual(goneGlyph.type, 'glyph');
  assert.strictEqual(goneGlyph.subId, 'n', 'a gone glyph DOES echo the sub-id');
  assert.notDeepStrictEqual(goneGlyph, unknown);
}
{
  // EVERY MISS RETURNS A FRESH OBJECT, so a caller that annotates one cannot corrupt any other.
  //
  // This block used to assert the opposite — that the miss result is a shared object returned by
  // reference — and said it was pinned "so that a change to returning a fresh object each time is a
  // visible decision". That is exactly what happened, and the decision went the other way: the sharing
  // was never the artifact's. Artifact 9116 ends
  //   `: {subId: undefined, type: undefined};`
  // an object literal in the return expression, so each failed parse yields a distinct object. The port
  // had hoisted it into a module-level `const UNKNOWN`. Restored; see GAPS.md.
  //
  // Worth noting how it survived: this suite pinned the aliasing by identity, and the later
  // `suite-items-chart.mjs` independently pinned it too, calling it "frozen-by-convention" — which it
  // was not, it was an ordinary mutable object. Two suites agreeing is not evidence about the artifact
  // when both are reading the same reconstruction.
  const first = parseSubId(node(), 'nonsense');
  const second = parseSubId(link(), 'something else');
  assert.deepStrictEqual(first, { subId: undefined, type: undefined }, 'the documented miss shape');
  assert.notStrictEqual(first, second, 'a distinct object per call');
  first.type = 'annotated';
  assert.strictEqual(parseSubId(node(), 'third').type, undefined, 'and writes do not leak between calls');
}
{
  // THE END-LABEL PATTERN IS ANCHORED AT BOTH ENDS. `t1` is an end label; `t1` followed by anything is not,
  // and must not be read as one -- these strings come from callers, so a prefix match would silently accept
  // `t1x` and hand back the wrong part of the link.
  const decorated = link({ t1: 'first', t2: 'second' });
  assert.deepStrictEqual(parseSubId(decorated, 't1'), { subId: 't1', linkEnd: 't1', type: 'label' });
  for (const subId of ['t1x', 't1 ', 't12', 't2-', 't1-', 't2z']) {
    assert.strictEqual(parseSubId(decorated, subId).type, undefined, `${subId} is not an end label`);
    assert.strictEqual(parseSubId(decorated, subId).subId, undefined);
  }
}
{
  // THE OPEN-COMBO GLYPH SWITCH IS GATED ON THE ITEM BEING A NODE. `isOpenCombo` reads `_combo.open`, which
  // nothing stops a link from carrying, so without the type check a link with an open `_combo` would be sent
  // to `item.oc.g` -- which links do not have. Contrived, but the type test is otherwise dead: every fixture
  // with a `_combo` is a node, so dropping it changes nothing.
  const comboLink = link({
    _combo: { open: true },
    g: [glyph('n'), glyph('se')],
    oc: { g: [glyph('w')] },
  });
  const resolved = parseSubId(comboLink, 'se');
  assert.strictEqual(resolved.type, 'glyph');
  assert.strictEqual(resolved.index, 1, "a link reads item.g, whatever its _combo says");
  // `w` is only in the open-combo list, so on a link it resolves to nothing found.
  assert.strictEqual(parseSubId(comboLink, 'w').index, undefined,
    'the oc list was not consulted');
  // The same shape as a NODE does take the open-combo list, which is the control that makes the assertion
  // above about the type check rather than about `_combo` being ignored.
  const comboNode = node({
    _combo: { open: true },
    g: [glyph('n'), glyph('se')],
    oc: { g: [glyph('w')] },
  });
  assert.strictEqual(parseSubId(comboNode, 'w').index, 0, 'a node reads item.oc.g');
  assert.strictEqual(parseSubId(comboNode, 'se').index, undefined);
}
{
  // THE POSITION COMPARISON IS STRICT, on both halves. `glyph.p` is user data, so it can be any value; a
  // loose `==` would match a non-primitive that stringifies to the sub-id, which is not a position.
  const boxed = node({ g: [{ p: ['7'] }] });
  assert.strictEqual(parseSubId(boxed, '7').index, undefined,
    "['7'] loosely equals '7' but is not a glyph position");
  assert.strictEqual(parseSubId(boxed, '7').type, 'glyph', 'reported as a glyph that is not there');
  // A genuine string position at the same slot does match, so the fixture is not simply unresolvable.
  const plain = node({ g: [{ p: '7' }] });
  assert.strictEqual(parseSubId(plain, '7').index, 0);
  // ...and so does a genuine numeric one, through the parsed-integer half of the same test.
  const numeric = node({ g: [{ p: 7 }] });
  assert.strictEqual(parseSubId(numeric, '7').index, 0);
}
{
  // THE END-DECORATION GUARD REQUIRES `t1`/`t2` TO BE AN OBJECT, not merely truthy with a `g`. A string
  // cannot carry a `g`, so the only value that passes `item.t1.g` and fails `typeof === 'object'` is a
  // function -- which is what this fixture uses. Without it the `typeof` clause is dead.
  const withCallableEnd = link({ t1: Object.assign(() => {}, { g: [{}, {}, {}] }) });
  assert.strictEqual(parseSubId(withCallableEnd, '0-t1').type, undefined,
    'a callable end decoration is not an object, so its glyphs are not addressable');
  // The object form of the same thing resolves, which is the control.
  const withObjectEnd = link({ t1: { g: [{}, {}, {}] } });
  assert.deepStrictEqual(parseSubId(withObjectEnd, '0-t1'),
    { subId: '0-t1', linkEnd: 't1', index: 2, type: 'glyph' });
}
{
  // A spread of malformed and hostile sub-ids, none of which should match and none of which should throw.
  const items = [node(), link(), node({ g: [glyph('n')], donut: [{}] }), link({ t1: 'a', a1: true })];
  const subIds = ['', ' ', 'T', 'N', 'NE', 'label', '-1', '1-', 'do', 'ha-1', 't1-t2',
    '__proto__', 'constructor', 'toString', 'n_resize', '0-t3', '999999999999'];
  for (const item of items) {
    for (const subId of subIds) {
      assert.doesNotThrow(() => parseSubId(item, subId), `parseSubId(${item.type}, ${subId})`);
      const result = parseSubId(item, subId);
      assert.strictEqual(typeof result, 'object');
      assert.notStrictEqual(result, null);
    }
  }
  // `__proto__` and friends do not resolve to anything, which matters because sub-ids arrive from
  // callers and the glyph resolution compares against object properties.
  const glyphy = node({ g: [glyph('n')] });
  assert.strictEqual(parseSubId(glyphy, '__proto__').type, undefined);
  assert.strictEqual(parseSubId(glyphy, 'constructor').type, undefined);
  assert.strictEqual(parseSubId(glyphy, 'toString').type, undefined);
}
{
  // CASE IS SIGNIFICANT throughout -- the vocabulary is lower case, and an upper-case variant is not
  // silently accepted. Part of the public contract, so it is asserted rather than assumed.
  const item = node({ g: [glyph('n')], donut: [{}] });
  for (const [lower, upper] of [['t', 'T'], ['bu', 'BU'], ['do0', 'DO0'], ['n', 'N'],
    ['ha0', 'HA0'], ['nw-resize', 'NW-RESIZE']]) {
    assert.notStrictEqual(parseSubId(item, lower).type, undefined, `${lower} is recognised`);
    assert.strictEqual(parseSubId(item, upper).type, undefined, `${upper} is not`);
  }
}

console.log('MODULE: all assertions passed');
