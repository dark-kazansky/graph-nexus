/**
 * Persisted suite for `src/phasedLayout.js` (9 importers).
 *
 * Two unrelated things live here, and both are easy to get subtly wrong:
 *
 *  - **`PhasedLayout`**, which runs `[layout, phaseName]` pairs in order and reports progress across the
 *    whole sequence. Its contract has a sharp edge documented in the module: `progress()` reports the
 *    sequence's own tracked state and does *not* poll the children, so a phase that is already complete
 *    still reads 0 until `run()` advances past it. A test written from the name rather than the code
 *    would assert the opposite.
 *  - **`nodeSizer`**, whose `attenuation` parameter runs *backwards* from what the name suggests: 0 lets
 *    the secondary size cap the result, and 1 disables scaling altogether. Higher attenuation means
 *    *less* scaling.
 *
 * `circumcircleFromRadiusProp` is a RECONSTRUCTION — its declaration was lost and the body was recovered
 * from an inlined copy in the disk-packing layout — so its shape is pinned to hold that recovery in place.
 *
 * Run: node core-phased-layout.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  PhasedLayout, nodeSizer, boundingBoxFromRadiusProp, circumcircleFromRadiusProp, boundingCircleOf,
} from '../src/layout-core/phasedLayout.js';
import { LayoutProperty } from '../src/layout-core/layoutCommon.js';

/** A layout that finishes after `steps` runs, recording what it was given. */
function fakeLayout(steps = 1, extras = {}) {
  const layout = {
    runs: [],
    initializedWith: [],
    completed: 0,
    progress: () => Math.min(1, layout.completed / steps),
    run: (properties) => { layout.runs.push(properties); layout.completed += 1; },
    initialize: (properties, saved) => layout.initializedWith.push([properties, saved]),
    state: (argument) => ({ phaseState: true, argument }),
    ...extras,
  };
  return layout;
}

// --- progress and phase ---------------------------------------------------------------------------
{
  const first = fakeLayout();
  const second = fakeLayout();
  const sequence = new PhasedLayout([[first, 'one'], [second, 'two']]);

  assert.strictEqual(sequence.progress(), 0);
  assert.strictEqual(sequence.phase(), 'one');
  assert.strictEqual(sequence.initialized, false, 'not initialised until asked');
  assert.strictEqual(sequence.index, 0);
}
{
  // Progress spans the WHOLE sequence: finishing the first of two is a half, not a whole.
  const first = fakeLayout();
  const second = fakeLayout();
  const sequence = new PhasedLayout([[first, 'one'], [second, 'two']]);
  sequence.run({});
  assert.strictEqual(sequence.progress(), 0.5, 'one of two phases done');
  assert.strictEqual(sequence.phase(), 'one', 'still reported as the current phase');
  sequence.run({});
  assert.strictEqual(sequence.progress(), 1);
  assert.strictEqual(sequence.phase(), null, 'null once finished, not the last phase name');
}
{
  // A multi-step phase contributes FRACTIONALLY, so a caller driving frames sees smooth progress rather
  // than a jump per phase.
  const slow = fakeLayout(4);
  const sequence = new PhasedLayout([[slow, 'slow'], [fakeLayout(), 'fast']]);
  sequence.run({});
  assert.strictEqual(sequence.progress(), 0.125, 'a quarter of the first of two');
  sequence.run({});
  assert.strictEqual(sequence.progress(), 0.25);
  sequence.run({});
  sequence.run({});
  assert.strictEqual(sequence.progress(), 0.5, 'the first phase is done');
  assert.strictEqual(sequence.phase(), 'slow', 'and it is still the current phase');
}
{
  // THE SHARP EDGE. `progress()` reads tracked state and does not poll the children, so a layout that
  // was already complete before `run()` was ever called still reports 0. Documented, and pinned so a
  // future reader does not "fix" it into a poll.
  const alreadyDone = fakeLayout(1, { progress: () => 1 });
  assert.strictEqual(alreadyDone.progress(), 1, 'the child says it is finished');
  const next = fakeLayout();
  const sequence = new PhasedLayout([[alreadyDone, 'done'], [next, 'next']]);
  assert.strictEqual(sequence.progress(), 0, 'but the sequence has not noticed yet');
  sequence.run({});
  // One call both SKIPS the finished phase and takes a step of the next, because the skip happens inside
  // the same `while`. So the sequence jumps from 0 to 1 here rather than pausing at 0.5.
  assert.strictEqual(sequence.progress(), 1, 'skipped and then ran, in one call');
  assert.strictEqual(next.runs.length, 1);
  assert.deepStrictEqual(alreadyDone.runs, [], 'and the finished phase was never run');
}
{
  // A single phase, so the division has no cushion.
  const only = fakeLayout(2);
  const sequence = new PhasedLayout([[only, 'only']]);
  assert.strictEqual(sequence.progress(), 0);
  sequence.run({});
  assert.strictEqual(sequence.progress(), 0.5);
  sequence.run({});
  assert.strictEqual(sequence.progress(), 1);
  assert.strictEqual(sequence.phase(), null);
  // Running past the end is a no-op rather than an error or an index overrun.
  assert.doesNotThrow(() => sequence.run({}));
  assert.strictEqual(sequence.progress(), 1);
  assert.strictEqual(only.runs.length, 2, 'and no extra work was done');
}

// --- run: one step of the first unfinished phase ---------------------------------------------------
{
  // Exactly ONE step per call, so a caller can spread a layout across frames. Two phases of two steps
  // each therefore need four calls, and the properties are forwarded each time.
  const first = fakeLayout(2);
  const second = fakeLayout(2);
  const sequence = new PhasedLayout([[first, 'one'], [second, 'two']]);
  const properties = { marker: true };

  sequence.run(properties);
  assert.strictEqual(first.runs.length, 1);
  assert.strictEqual(second.runs.length, 0, 'the second phase has not started');
  assert.strictEqual(first.runs[0], properties, 'the bag is passed through, not copied');

  sequence.run(properties);
  assert.strictEqual(first.runs.length, 2);
  assert.strictEqual(second.runs.length, 0);

  sequence.run(properties);
  assert.strictEqual(first.runs.length, 2, 'the first phase is finished and left alone');
  assert.strictEqual(second.runs.length, 1, 'and the second has begun');
}
{
  // Phases that are already complete are SKIPPED IN ONE CALL rather than costing a call each -- a
  // sequence of ten finished phases must not take ten frames to notice.
  const finished = () => fakeLayout(1, { progress: () => 1 });
  const last = fakeLayout();
  const sequence = new PhasedLayout([
    [finished(), 'a'], [finished(), 'b'], [finished(), 'c'], [last, 'd'],
  ]);
  sequence.run({});
  assert.strictEqual(last.runs.length, 1, 'it walked past three finished phases and ran the fourth');
  assert.strictEqual(sequence.index, 3);
}
{
  // The same phase NAME may appear more than once, and each entry is run in turn.
  const first = fakeLayout();
  const second = fakeLayout();
  const sequence = new PhasedLayout([[first, 'same'], [second, 'same']]);
  sequence.run({});
  sequence.run({});
  assert.strictEqual(first.runs.length, 1);
  assert.strictEqual(second.runs.length, 1);
  assert.strictEqual(sequence.progress(), 1);
}

// --- initialize -----------------------------------------------------------------------------------
{
  // EVERY layout is initialised up front, not lazily per phase -- a later phase may need to record
  // state about the graph before an earlier phase has moved anything.
  const first = fakeLayout();
  const second = fakeLayout();
  const sequence = new PhasedLayout([[first, 'one'], [second, 'two']]);
  const properties = { marker: true };
  sequence.initialize(properties);
  assert.strictEqual(first.initializedWith.length, 1);
  assert.strictEqual(second.initializedWith.length, 1);
  assert.strictEqual(first.initializedWith[0][0], properties);
  assert.strictEqual(first.initializedWith[0][1], undefined, 'no saved state to hand over');
  assert.strictEqual(sequence.initialized, true);
}
{
  // Saved state is looked up BY PHASE NAME, which is how `consistentSeeds` and adaptive reuse survive a
  // re-run even when the phases were rebuilt.
  const first = fakeLayout();
  const second = fakeLayout();
  const sequence = new PhasedLayout([[first, 'one'], [second, 'two']]);
  const previous = new Map([['two', { seeds: 'for two' }]]);
  sequence.initialize({}, previous);
  assert.strictEqual(first.initializedWith[0][1], undefined, 'nothing saved under "one"');
  assert.deepStrictEqual(second.initializedWith[0][1], { seeds: 'for two' });
}
{
  // A layout with no `initialize` is skipped rather than throwing, so a phase can be a bare
  // `{progress, run}`.
  const bare = { progress: () => 1, run: () => {} };
  const sequence = new PhasedLayout([[bare, 'bare'], [fakeLayout(), 'real']]);
  assert.doesNotThrow(() => sequence.initialize({}));
  assert.strictEqual(sequence.initialized, true);
}
{
  // A phase name present in the saved state but absent from the sequence is simply not used.
  const only = fakeLayout();
  new PhasedLayout([[only, 'one']]).initialize({}, new Map([['gone', 'x']]));
  assert.strictEqual(only.initializedWith[0][1], undefined);
}

// --- state ----------------------------------------------------------------------------------------
{
  // State is collected up to AND INCLUDING the current phase. Phases not yet reached are omitted --
  // they have nothing to save, and asking them might not even be safe.
  const sequence = new PhasedLayout([
    [fakeLayout(), 'one'], [fakeLayout(), 'two'], [fakeLayout(), 'three'],
  ]);
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one'], 'only the current phase');
  // The index advances on the call AFTER a phase completes -- `run` takes a step and returns, and the
  // next call notices the phase is done. So one run is not one phase.
  sequence.run({});
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one'], 'still on the first');
  sequence.run({});
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one', 'two']);
  sequence.run({});
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one', 'two', 'three']);
}
{
  // Once finished, the index is past the end -- and the collection is CLAMPED, so it does not read off
  // the end of the array.
  const sequence = new PhasedLayout([[fakeLayout(), 'one'], [fakeLayout(), 'two']]);
  sequence.run({});
  sequence.run({});
  assert.strictEqual(sequence.progress(), 1, 'finished');
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one', 'two'], 'both, and no more');
  // Running past the end leaves the index alone, because `progress()` is already 1 and the loop never
  // enters.
  sequence.run({});
  assert.strictEqual(sequence.index, 1, 'the index stops at the last entry on this path');
}
{
  // But the index DOES run past the end when the last phase was already complete: the loop increments
  // past it while looking for work. That is the case the clamp in `state()` exists for, and the only one
  // -- so it is asserted here rather than assumed.
  const first = fakeLayout();
  const lastAlreadyDone = fakeLayout(1, { progress: () => 1 });
  const sequence = new PhasedLayout([[first, 'one'], [lastAlreadyDone, 'two']]);
  sequence.run({});
  sequence.run({});
  assert.strictEqual(sequence.index, 2, 'past the last entry');
  assert.strictEqual(sequence.progress(), 1);
  assert.doesNotThrow(() => sequence.state({}), 'the collection is clamped to the last real phase');
  assert.deepStrictEqual([...sequence.state({}).keys()], ['one', 'two'], 'both, and no more');
}
{
  // The argument is forwarded VERBATIM to each phase, because some phases need it -- `LinkRelaxation`
  // reads the degree property off it.
  const layout = fakeLayout();
  const sequence = new PhasedLayout([[layout, 'one']]);
  const properties = { marker: true };
  const collected = sequence.state(properties);
  assert.strictEqual(collected.get('one').argument, properties);
}
{
  // A phase with no `state` method is omitted rather than recorded as undefined, so a caller can tell
  // "no state" from "state is undefined".
  const stateless = { progress: () => 0, run: () => {} };
  const sequence = new PhasedLayout([[stateless, 'stateless'], [fakeLayout(), 'stateful']]);
  assert.strictEqual(sequence.state({}).size, 0);
  assert.strictEqual(sequence.state({}).has('stateless'), false);
}
{
  // Two phases under one name: the LAST one collected wins, since they share a Map key.
  const first = fakeLayout(1, { state: () => 'first' });
  const second = fakeLayout(1, { state: () => 'second' });
  const sequence = new PhasedLayout([[first, 'same'], [second, 'same']]);
  sequence.run({});
  sequence.run({});
  assert.strictEqual(sequence.state({}).get('same'), 'second',
    'the later entry overwrites the earlier one, since they share a Map key');
  assert.strictEqual(sequence.state({}).size, 1);
}

// --- getPhase -------------------------------------------------------------------------------------
{
  // EVERY layout registered under the name, in order -- not the first, because a phase name may be
  // reused deliberately.
  const first = fakeLayout();
  const second = fakeLayout();
  const other = fakeLayout();
  const sequence = new PhasedLayout([[first, 'same'], [other, 'other'], [second, 'same']]);
  assert.deepStrictEqual(sequence.getPhase('same'), [first, second]);
  assert.deepStrictEqual(sequence.getPhase('other'), [other]);
  assert.deepStrictEqual(sequence.getPhase('missing'), [], 'an unknown name is empty, not undefined');
}

// --- nodeSizer: the attenuation runs backwards -----------------------------------------------------
{
  // The falloff term `1 / (1 + n^2 * 0.001)` drops quickly with vertex count, so a small graph gets a
  // factor near `range.max` and a large one near `range.min`: bigger graphs need proportionally smaller
  // nodes to stay legible.
  const range = { min: 1, max: 3 };
  const small = nodeSizer(1, 0, range);
  const large = nodeSizer(1000, 0, range);
  // With attenuation 0 the secondary caps the result, so pass a huge secondary to read the factor.
  assert.ok(Math.abs(small(10, 1e9) - 10 * (1 + 2 * (1 / (1 + 0.001)))) < 1e-9);
  assert.ok(small(10, 1e9) > large(10, 1e9), 'a bigger graph scales less');
  assert.ok(Math.abs(large(10, 1e9) - 10 * range.min) < 0.1,
    'and a very large graph collapses to range.min');
}
{
  // ATTENUATION 0: the secondary CAPS the result. Higher attenuation means LESS scaling, which is the
  // opposite of what the name suggests and is why this is pinned rather than described.
  const sizer = nodeSizer(1, 0, { min: 1, max: 3 });
  assert.strictEqual(sizer(100, 5), 5, 'the secondary wins when it is smaller');
  assert.ok(sizer(100, 1e9) > 100, 'and does not when it is larger');
}
{
  // ATTENUATION 1: scaling is DISABLED and the secondary is ignored entirely -- the result is the
  // primary, whatever the range or the secondary say.
  const sizer = nodeSizer(1, 1, { min: 1, max: 100 });
  assert.strictEqual(sizer(42, 1), 42, 'the tiny secondary is ignored');
  assert.strictEqual(sizer(42, 1e9), 42, 'and so is a huge one');
  assert.strictEqual(sizer(7, 7), 7);
}
{
  // Part way: the blend is `b * secondary + (1 - b) * primary` with `b = 1 - attenuation`, and the
  // result is the SMALLER of that and the scaled primary. So the secondary can only ever pull the
  // result down, never push it up.
  const sizer = nodeSizer(1, 0.5, { min: 1, max: 1 });
  assert.strictEqual(sizer(100, 0), 50, 'halfway between the primary and a zero secondary');
  assert.strictEqual(sizer(100, 200), 100,
    'a larger secondary cannot raise the result above the scaled primary');
}
{
  // Attenuation above 1: `1 - attenuation` is already negative, so the blend weights the secondary
  // negatively and the primary above 1 -- the result stays at the primary because the `min` picks the
  // scaled primary. Pinned as the observable outcome.
  const sizer = nodeSizer(1, 5, { min: 1, max: 1 });
  assert.strictEqual(sizer(100, 1), 100);
}
{
  // And BELOW zero the blend is CLAMPED to 1, which is what stops a negative attenuation from weighting
  // the secondary above 1 and pushing the result past it. Only a negative input can show this, since
  // `1 - attenuation` never exceeds 1 for a legal 0..1 attenuation -- so the clamp is a guard on
  // out-of-range input rather than part of the normal blend.
  const clamped = nodeSizer(1, -1, { min: 1, max: 1 });
  assert.strictEqual(clamped(100, 40), 40,
    'blend 1: the secondary caps, exactly as at attenuation 0');
  const atZero = nodeSizer(1, 0, { min: 1, max: 1 });
  assert.strictEqual(clamped(100, 40), atZero(100, 40), 'so -1 and 0 agree');
}
{
  // A zero-width range means no scaling at all, which is the identity case worth having.
  const sizer = nodeSizer(50, 0, { min: 1, max: 1 });
  assert.strictEqual(sizer(10, 1e9), 10);
}

// --- the per-node derivations ---------------------------------------------------------------------
/** A property map over an array of radii, matching what `buildProperty` consumes. */
const radiiOf = (values) => ({ size: values.length, get: node => values[node] });
{
  // A box CENTRED ON THE ORIGIN, in `tl`/`br` form -- node-local, because a node's size does not depend
  // on where it is.
  const boxes = boundingBoxFromRadiusProp(radiiOf([5, 10]));
  assert.deepStrictEqual(boxes.get(0), { tl: { x: -5, y: -5 }, br: { x: 5, y: 5 } });
  assert.deepStrictEqual(boxes.get(1), { tl: { x: -10, y: -10 }, br: { x: 10, y: 10 } });
  assert.strictEqual(boxes.size, 2, 'sized from the radius property');
}
{
  // THE RECONSTRUCTION: a circle at the origin with the node's radius. The declaration was lost; the
  // body was recovered from the disk-packing layout, which inlines exactly this as its default. Pinned
  // to hold that recovery in place.
  const circles = circumcircleFromRadiusProp(radiiOf([5, 10]));
  assert.deepStrictEqual(circles.get(0), { x: 0, y: 0, r: 5 });
  assert.deepStrictEqual(circles.get(1), { x: 0, y: 0, r: 10 });
  assert.strictEqual(circles.size, 2);
}
{
  // `boundingCircleOf` prefers the bag's own circle property and derives one only when it is absent.
  const supplied = { marker: 'the bag\'s own' };
  assert.strictEqual(boundingCircleOf({
    [LayoutProperty.boundingCircle]: supplied,
    [LayoutProperty.radius]: radiiOf([1]),
  }), supplied);

  const derived = boundingCircleOf({ [LayoutProperty.radius]: radiiOf([7]) });
  assert.deepStrictEqual(derived.get(0), { x: 0, y: 0, r: 7 });
  // An explicitly null property falls through to the derivation. Note that `??` and `||` cannot be
  // distinguished here: a property map is an object or absent, never a falsy non-null value, so the
  // difference is unobservable and recorded as an equivalent mutant.
  const explicitNull = boundingCircleOf({
    [LayoutProperty.boundingCircle]: null,
    [LayoutProperty.radius]: radiiOf([3]),
  });
  assert.deepStrictEqual(explicitNull.get(0), { x: 0, y: 0, r: 3 });
}

console.log('MODULE: all assertions passed');
