/**
 * Persisted suite for `src/anchorBuffer.js` (1 importer).
 *
 * One growable `Float32Array` holding every item's anchor positions, so the whole set can be uploaded to
 * the GPU as a single texture without gathering. That constraint is the whole design: the capacity is always
 * a **square** number, and the side is always a power of two because older WebGL requires that for textures.
 *
 * Three things are worth pinning, and none of them produce a wrong number when they break — they produce a
 * buffer that is subtly the wrong size or shape, which fails later and elsewhere:
 *
 *  - **`add()` returns nothing, and the caller reads `getUsedSize()` *before* calling it** to learn the
 *    offset it just claimed. That is the contract `createShapeList.setAnchorPosition` depends on. A version
 *    that returned the offset would be strictly more useful and would leave the existing callers reading a
 *    stale value — so the absence of a return value is asserted directly.
 *  - **Growth preserves existing offsets.** The copy is `data.set(previous)` at offset 0, so an anchor's
 *    index into the buffer stays valid across a grow. Shape lists hold those indices, so a growth strategy
 *    that repacked or re-based would invalidate every one of them silently.
 *  - **`getData()` returns the live array, not a copy**, and the reference *changes* on growth. Both halves
 *    matter: callers write through it, so a copy would drop their writes, and a caller that cached the
 *    reference across a grow would be writing into an orphaned array.
 *
 * One preserved limitation is pinned as a limitation: **a request beyond 4096×4096 returns 4096 rather than
 * failing**, so the buffer would silently be too small. That is about 5.6 million anchors and unreachable in
 * practice, and the artifact has no larger texture size to offer — but a test that asserted the clamp were
 * safe would be wrong, so the assertion below records that the returned dimension does *not* cover the
 * request.
 *
 * Run: node core-anchor-buffer.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { createAnchorBuffer, textureDimensionFor, FLOATS_PER_ANCHOR } from '../src/geometry/anchorBuffer.js';

/** The permitted dimensions, restated here so the suite does not read them from the module under test. */
const DIMENSIONS = [8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];

// --- FLOATS_PER_ANCHOR ----------------------------------------------------------------------------
{
  // x, y, angle. Three, not two: the angle is what lets an anchored quad be rotated by the vertex
  // shader, and it is read at offset + 2 by `anchorTransforms.js`.
  assert.strictEqual(FLOATS_PER_ANCHOR, 3);
}

// --- textureDimensionFor: the smallest square that fits -------------------------------------------
{
  // The argument is a FLOAT COUNT and the result is a texture SIDE, so the capacity it implies is the
  // square. Confusing the two is the obvious error and it would under-allocate by a factor of the side.
  assert.strictEqual(textureDimensionFor(0), 8, 'the smallest permitted dimension');
  assert.strictEqual(textureDimensionFor(1), 8);
  assert.strictEqual(textureDimensionFor(64), 8, '8x8 holds exactly 64 floats');
  assert.strictEqual(textureDimensionFor(65), 16, 'one more needs the next size up');
  assert.strictEqual(textureDimensionFor(256), 16, '16x16 holds exactly 256');
  assert.strictEqual(textureDimensionFor(257), 32);
  assert.strictEqual(textureDimensionFor(1024), 32);
  assert.strictEqual(textureDimensionFor(1025), 64);
}
{
  // EVERY BOUNDARY, walked. The exact square must return that side and one float more must step up --
  // an off-by-one here allocates a buffer one row short, which then corrupts whichever anchor lands in
  // the last row rather than failing outright.
  for (const dimension of DIMENSIONS) {
    const capacity = dimension * dimension;
    assert.strictEqual(textureDimensionFor(capacity), dimension,
      `${dimension}x${dimension} holds exactly ${capacity}`);
    assert.strictEqual(textureDimensionFor(capacity - 1), dimension,
      `and still fits ${capacity - 1}`);
    if (dimension !== 4096) {
      const next = DIMENSIONS[DIMENSIONS.indexOf(dimension) + 1];
      assert.strictEqual(textureDimensionFor(capacity + 1), next,
        `${capacity + 1} needs ${next}`);
    }
  }
}
{
  // The result is ALWAYS one of the permitted dimensions, and always a power of two -- the WebGL
  // constraint that put the table there in the first place. Swept across a wide spread of counts rather
  // than spot-checked, since the loop's exit condition is the kind of thing that can return an
  // intermediate value on one path.
  const counts = [0, 1, 2, 3, 7, 8, 63, 64, 65, 100, 999, 1000, 4095, 4096, 4097,
    65535, 65536, 65537, 1e6, 16777216];
  for (const count of counts) {
    const dimension = textureDimensionFor(count);
    assert.ok(DIMENSIONS.includes(dimension), `${count} -> ${dimension} is a permitted dimension`);
    assert.strictEqual(Math.log2(dimension) % 1, 0, `${dimension} is a power of two`);
  }
}
{
  // And it is the SMALLEST that fits, not merely one that fits. Asserted by checking the previous
  // dimension does not -- otherwise a function that always returned 4096 would pass every "fits" test.
  for (const count of [1, 65, 257, 1025, 4097, 65537, 262145]) {
    const dimension = textureDimensionFor(count);
    assert.ok(dimension * dimension >= count, `${count} fits in ${dimension}x${dimension}`);
    const smaller = DIMENSIONS[DIMENSIONS.indexOf(dimension) - 1];
    if (smaller !== undefined) {
      assert.ok(smaller * smaller < count,
        `${count} does NOT fit in ${smaller}x${smaller}, so ${dimension} is minimal`);
    }
  }
}
{
  // Monotonic: a larger request never returns a smaller texture.
  let previous = 0;
  for (let count = 0; count <= 5000; count += 7) {
    const dimension = textureDimensionFor(count);
    assert.ok(dimension >= previous, `went down at ${count}`);
    previous = dimension;
  }
}
{
  // THE PRESERVED LIMITATION. Past 4096x4096 the function clamps instead of failing, so the caller gets
  // a texture that does NOT hold what it asked for. Asserted as the shortfall it is -- a test that merely
  // checked "returns 4096" would read as if the clamp were safe.
  const overflowing = 4096 * 4096 + 1;
  assert.strictEqual(textureDimensionFor(overflowing), 4096);
  assert.ok(4096 * 4096 < overflowing,
    'the returned dimension does NOT cover the request -- this is the silent-undersize case');
  assert.strictEqual(textureDimensionFor(1e9), 4096, 'and it clamps however far past the limit');
  // The threshold, for the record: 4096^2 floats at 3 per anchor is about 5.6 million anchors.
  assert.strictEqual(Math.floor((4096 * 4096) / FLOATS_PER_ANCHOR), 5592405);
}

// --- createAnchorBuffer: initial state ------------------------------------------------------------
{
  const buffer = createAnchorBuffer();
  assert.strictEqual(buffer.getUsedSize(), 0);
  assert.strictEqual(buffer.getTextureSize(), 8, 'starts at the smallest dimension');
  assert.strictEqual(buffer.getData().length, 64, 'capacity is the SQUARE of the dimension');
  assert.ok(buffer.getData() instanceof Float32Array);
  // Zeroed, so an anchor that is reserved but never written reads as the origin with no rotation rather
  // than as whatever memory held.
  assert.ok(buffer.getData().every(value => value === 0));
  // Only the four accessors, and each is a function.
  assert.deepStrictEqual(Object.keys(buffer).sort(), ['add', 'getData', 'getTextureSize', 'getUsedSize']);
}

// --- add: the offset contract ---------------------------------------------------------------------
{
  // `add()` RETURNS NOTHING. The caller reads `getUsedSize()` BEFORE adding, to learn the offset it is
  // about to claim. That is the contract `createShapeList.setAnchorPosition` relies on, and it is the
  // reason a helpful-looking `return usedSize` would break existing callers rather than improve them.
  const buffer = createAnchorBuffer();
  const claimed = [];
  for (let anchor = 0; anchor < 5; anchor++) {
    const offset = buffer.getUsedSize();          // read first
    assert.strictEqual(buffer.add(), undefined, 'add returns nothing');
    claimed.push(offset);
  }
  assert.deepStrictEqual(claimed, [0, 3, 6, 9, 12], 'consecutive, three floats apart');
  assert.strictEqual(buffer.getUsedSize(), 15);
}
{
  // The claimed slot is genuinely the caller's: writing three floats at the offset touches nothing
  // belonging to its neighbours. Distinct values so a stride error is visible rather than absorbed.
  const buffer = createAnchorBuffer();
  const offsets = [];
  for (let anchor = 0; anchor < 4; anchor++) {
    offsets.push(buffer.getUsedSize());
    buffer.add();
  }
  const data = buffer.getData();
  offsets.forEach((offset, anchor) => {
    data[offset] = anchor * 100 + 1;
    data[offset + 1] = anchor * 100 + 2;
    data[offset + 2] = anchor * 100 + 3;
  });
  assert.deepStrictEqual(Array.from(data.subarray(0, 12)), [
    1, 2, 3, 101, 102, 103, 201, 202, 203, 301, 302, 303,
  ]);
  // And nothing past the used region was touched.
  assert.ok(Array.from(data.subarray(12)).every(value => value === 0));
}

// --- growth ---------------------------------------------------------------------------------------
{
  // 8x8 is 64 floats, which is 21 anchors with one float spare. The 22nd is the one that grows -- so the
  // trigger is `usedSize + 3 > length`, not `usedSize >= length`, and the spare float is never used.
  const buffer = createAnchorBuffer();
  for (let anchor = 0; anchor < 21; anchor++) buffer.add();
  assert.strictEqual(buffer.getUsedSize(), 63);
  assert.strictEqual(buffer.getTextureSize(), 8, 'still 8x8 with one float to spare');
  assert.strictEqual(buffer.getData().length, 64);

  buffer.add();
  assert.strictEqual(buffer.getUsedSize(), 66);
  assert.strictEqual(buffer.getTextureSize(), 16, 'grown, because 66 floats need a 16x16 texture');
  assert.strictEqual(buffer.getData().length, 256);
  // NOTE THE JUMP: the new capacity is 256, not 66 rounded up. Growth is by texture size, so it is
  // coarse -- and that coarseness is why growth is rare enough for the copy to be affordable.
}
{
  // GROWTH PRESERVES EXISTING OFFSETS. The copy is `set(previous)` at offset 0, so an anchor's index
  // into the buffer stays valid across a grow -- which is what shape lists holding those indices depend
  // on. A repacking or re-basing growth would invalidate every one of them, and nothing here would fail.
  const buffer = createAnchorBuffer();
  const offsets = [];
  for (let anchor = 0; anchor < 21; anchor++) {
    offsets.push(buffer.getUsedSize());
    buffer.add();
  }
  const before = buffer.getData();
  offsets.forEach((offset, anchor) => {
    before[offset] = anchor + 1;
    before[offset + 1] = -(anchor + 1);
    before[offset + 2] = (anchor + 1) / 2;
  });

  buffer.add();                                   // the grow
  const after = buffer.getData();
  assert.notStrictEqual(after, before, 'a new array');
  offsets.forEach((offset, anchor) => {
    assert.strictEqual(after[offset], anchor + 1, `anchor ${anchor} kept its offset`);
    assert.strictEqual(after[offset + 1], -(anchor + 1));
    assert.strictEqual(after[offset + 2], (anchor + 1) / 2);
  });
  // The tail of the new array is zeroed, not left as garbage or as a repeat of the old contents.
  assert.ok(Array.from(after.subarray(63)).every(value => value === 0));
}
{
  // `getData()` returns the LIVE array, so caller writes land in the buffer -- and the reference CHANGES
  // on growth, so a cached one becomes an orphan. Both halves asserted, because they pull in opposite
  // directions and a "safer" implementation returning a copy would break the first.
  const buffer = createAnchorBuffer();
  buffer.add();
  const live = buffer.getData();
  assert.strictEqual(buffer.getData(), live, 'the same array each time, while capacity holds');
  live[0] = 42;
  assert.strictEqual(buffer.getData()[0], 42, 'writes through the reference are visible');

  for (let anchor = 0; anchor < 25; anchor++) buffer.add();
  const grown = buffer.getData();
  assert.notStrictEqual(grown, live, 'a grow replaces the array');
  assert.strictEqual(grown[0], 42, 'the value survived the copy');
  // The orphaned reference still exists and is still writable -- which is exactly the hazard, so it is
  // recorded rather than asserted away.
  live[0] = 99;
  assert.strictEqual(grown[0], 42, 'but writes to the stale reference are lost');
}
{
  // Growth across SEVERAL sizes, checked at each step: used size, texture size and capacity stay
  // consistent all the way up. This is where a growth calculation that used the wrong count -- the old
  // used size rather than the new one -- would show as an off-by-one grow.
  const buffer = createAnchorBuffer();
  for (let anchor = 0; anchor < 2000; anchor++) {
    buffer.add();
    const used = buffer.getUsedSize();
    const dimension = buffer.getTextureSize();
    assert.strictEqual(used, (anchor + 1) * FLOATS_PER_ANCHOR);
    assert.strictEqual(buffer.getData().length, dimension * dimension,
      `capacity is the square of the dimension at anchor ${anchor}`);
    assert.ok(used <= buffer.getData().length,
      `the used region fits at anchor ${anchor}: ${used} of ${buffer.getData().length}`);
    assert.ok(DIMENSIONS.includes(dimension));
  }
  assert.strictEqual(buffer.getUsedSize(), 6000);
  assert.strictEqual(buffer.getTextureSize(), 128, '6000 floats need a 128x128 texture');
  assert.strictEqual(buffer.getData().length, 16384);
}
{
  // The texture size only ever increases -- there is no shrink, and no way to release an anchor. That is
  // a real property of the API rather than an omission in the port: the buffer is rebuilt from scratch
  // when the chart is, and offsets could not stay stable otherwise.
  const buffer = createAnchorBuffer();
  let previous = buffer.getTextureSize();
  for (let anchor = 0; anchor < 500; anchor++) {
    buffer.add();
    assert.ok(buffer.getTextureSize() >= previous, `shrank at anchor ${anchor}`);
    previous = buffer.getTextureSize();
  }
  assert.strictEqual('remove' in buffer, false, 'no removal, by design');
  assert.strictEqual('clear' in buffer, false);
}
{
  // Two buffers are independent -- no module-level state shared between them, which matters because two
  // charts on one page each hold their own.
  const first = createAnchorBuffer();
  const second = createAnchorBuffer();
  for (let anchor = 0; anchor < 30; anchor++) first.add();
  assert.strictEqual(second.getUsedSize(), 0);
  assert.strictEqual(second.getTextureSize(), 8);
  assert.notStrictEqual(first.getData(), second.getData());
  first.getData()[0] = 7;
  assert.strictEqual(second.getData()[0], 0);
}

console.log('MODULE: all assertions passed');
