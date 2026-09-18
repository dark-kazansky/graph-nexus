/**
 * Persisted suite for `src/tensor.js` (8 importers).
 *
 * A small strided-tensor library: shaped views over one flat typed array, plus the kernels that walk
 * them. Two things make it worth pinning carefully.
 *
 * **The walk protocol.** Every kernel is the same loop — `getNextIndex(-1)` to start, `-1` to stop — and
 * every one of them walks by `lastStride` from `offset` to `lastIndex`. That works for a contiguous view
 * and it works for a *strided* one, which is what `slice` produces. A kernel that walked `0..size` instead
 * would agree on every contiguous fixture and quietly read the wrong elements of a slice. So each kernel
 * is exercised against a sliced view as well as a whole one.
 *
 * **A deliberate behaviour change.** `minMax` seeded its maximum with `Number.MIN_VALUE` in the artifact —
 * the smallest *positive* double, 5e-324, not the most negative one. For all-negative input it reported
 * 5e-324 as the maximum. Seeded with `-Number.MAX_VALUE` here, and the all-negative case is asserted, so
 * the fix cannot be undone by accident.
 *
 * Run: node core-tensor.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  TensorView, Rank0View, Rank1View, Rank2View, Rank3View, tensorUtils,
  allocateTypedArray, tensorOfShape, tensorFrom, slice, unstack, cloneTensor, fillTensor,
  minMax, sum, addScalar, multiplyScalar, standardDeviationAndMean, addScaled, dot,
} from '../src/geometry/tensor.js';

/** Everything a kernel visits, in visit order. */
const visited = (view) => {
  const out = [];
  let index = -1;
  while ((index = view.getNextIndex(index)) >= 0) out.push(view.values[index]);
  return out;
};

// --- shapes, strides and the view classes ---------------------------------------------------------
{
  assert.strictEqual(tensorUtils.sizeFromShape([]), 1, 'a scalar holds one value');
  assert.strictEqual(tensorUtils.sizeFromShape([4]), 4);
  assert.strictEqual(tensorUtils.sizeFromShape([2, 3]), 6);
  assert.strictEqual(tensorUtils.sizeFromShape([2, 3, 4]), 24);
  // ROW-MAJOR strides: the last axis is contiguous, which is what makes `lastStride` the walk step.
  assert.deepStrictEqual(tensorUtils.computeStrides([2, 3]), [3, 1]);
  assert.deepStrictEqual(tensorUtils.computeStrides([2, 3, 4]), [12, 4, 1]);
  assert.deepStrictEqual(tensorUtils.computeStrides([5]), [1]);
}
{
  // The rank decides the class, and each exposes an `index` of matching arity.
  assert.strictEqual(tensorUtils.getViewCtor(0), Rank0View);
  assert.strictEqual(tensorUtils.getViewCtor(1), Rank1View);
  assert.strictEqual(tensorUtils.getViewCtor(2), Rank2View);
  assert.strictEqual(tensorUtils.getViewCtor(3), Rank3View);
  assert.throws(() => tensorUtils.getViewCtor(4), /4 views not implemented/,
    'rank 4 is refused loudly rather than silently mis-indexed');
  for (const Ctor of [Rank0View, Rank1View, Rank2View, Rank3View]) {
    assert.ok(Ctor.prototype instanceof TensorView, `${Ctor.name} is a TensorView`);
  }
}
{
  const scalar = tensorOfShape([], 'f32', 7);
  assert.strictEqual(scalar.rankType, 0);
  assert.strictEqual(scalar.rank, 0);
  assert.strictEqual(scalar.get(), 7);
  scalar.set(9);
  assert.strictEqual(scalar.get(), 9);
}
{
  const vector = tensorFrom([1, 2, 3]);
  assert.strictEqual(vector.rankType, 1);
  assert.deepStrictEqual(vector.shape, [3]);
  assert.strictEqual(vector.get(0), 1);
  assert.strictEqual(vector.get(2), 3);
  assert.strictEqual(vector.index(2), 2, 'offset 0, stride 1');
  vector.set(1, 20);
  assert.strictEqual(vector.get(1), 20);
}
{
  // A rank-2 view indexes row-major: `index(i, j) = offset + i*stride0 + j*stride1`.
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  assert.deepStrictEqual(matrix.shape, [2, 3]);
  assert.strictEqual(matrix.rankType, 2);
  assert.strictEqual(matrix.stride0, 3);
  assert.strictEqual(matrix.stride1, 1);
  assert.strictEqual(matrix.get(0, 0), 1);
  assert.strictEqual(matrix.get(1, 2), 6);
  assert.strictEqual(matrix.index(1, 2), 5);
  matrix.set(1, 0, 40);
  assert.strictEqual(matrix.get(1, 0), 40);
  assert.strictEqual(matrix.values[3], 40, 'written through to the flat array');
}
{
  const cube = tensorFrom([[[1, 2], [3, 4]], [[5, 6], [7, 8]]]);
  assert.deepStrictEqual(cube.shape, [2, 2, 2]);
  assert.strictEqual(cube.rankType, 3);
  assert.strictEqual(cube.get(1, 0, 1), 6);
  assert.strictEqual(cube.index(1, 1, 1), 7);
}
{
  // The walk bounds. `lastIndex` is the last element the walk may touch, and `contiguous` says whether
  // the span is unbroken -- both derived, both read by the kernels.
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  assert.strictEqual(matrix.lastStride, 1, 'the last axis stride is the walk step');
  assert.strictEqual(matrix.lastIndex, 5);
  assert.strictEqual(matrix.contiguous, true);
  assert.deepStrictEqual(visited(matrix), [1, 2, 3, 4, 5, 6], 'a whole view walks everything');
  // The protocol: a negative index starts, -1 ends.
  assert.strictEqual(matrix.getNextIndex(-1), 0);
  assert.strictEqual(matrix.getNextIndex(-99), 0, 'any negative value starts');
  assert.strictEqual(matrix.getNextIndex(5), -1, 'and the last element ends it');
}

// --- allocation -----------------------------------------------------------------------------------
{
  assert.ok(allocateTypedArray('f64', 3) instanceof Float64Array);
  assert.ok(allocateTypedArray('f32', 3) instanceof Float32Array);
  assert.ok(allocateTypedArray('i32', 3) instanceof Int32Array);
  assert.throws(() => allocateTypedArray('f16', 3), 'an unknown dtype throws');
  // Zero-filled by default; a fill value is applied to the whole buffer.
  assert.deepStrictEqual([...allocateTypedArray('i32', 3)], [0, 0, 0]);
  assert.deepStrictEqual([...allocateTypedArray('i32', 3, 5)], [5, 5, 5]);
  // A fill value of 0 takes the same path as no fill value, because a typed array is already zeroed --
  // so `fillValue !== undefined` versus a truthiness test is an equivalent mutant here. The strict test
  // is still the right one to write: it is the only version that would survive the buffer being reused.
  assert.deepStrictEqual([...allocateTypedArray('i32', 2, 0)], [0, 0]);
}
{
  const zeros = tensorOfShape([2, 2]);
  assert.strictEqual(zeros.dtype, 'f32', 'f32 by default');
  assert.deepStrictEqual([...zeros.values], [0, 0, 0, 0]);
  const filled = tensorOfShape([2, 2], 'i32', 3);
  assert.strictEqual(filled.dtype, 'i32');
  assert.deepStrictEqual([...filled.values], [3, 3, 3, 3]);
}
{
  // `tensorFrom` infers shape and dtype, and accepts a scalar, a nested array or a typed array.
  const inferred = tensorFrom([[1, 2], [3, 4]]);
  assert.deepStrictEqual(inferred.shape, [2, 2]);
  const scalar = tensorFrom(5);
  assert.deepStrictEqual(scalar.shape, [], 'a bare number is a rank-0 view');
  assert.strictEqual(scalar.get(), 5);
  const fromTyped = tensorFrom(new Int32Array([1, 2, 3, 4]), [2, 2]);
  assert.deepStrictEqual(fromTyped.shape, [2, 2]);
  assert.strictEqual(fromTyped.get(1, 1), 4);
  // An explicit shape overrides inference, which is how a flat buffer becomes a matrix.
  const reshaped = tensorFrom([1, 2, 3, 4, 5, 6], [2, 3]);
  assert.deepStrictEqual(reshaped.shape, [2, 3]);
  assert.strictEqual(reshaped.get(1, 0), 4);
}

// --- slice: the strided view, and what the kernels have to cope with -------------------------------
{
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  // A fixed axis DROPS from the shape; anything else keeps it. `'all'` is the convention.
  const row = slice(matrix, 1, 'all');
  assert.deepStrictEqual(row.shape, [3]);
  assert.strictEqual(row.rankType, 1);
  assert.deepStrictEqual(visited(row), [4, 5, 6]);
  assert.strictEqual(row.offset, 3, 'the fixed axis became an offset');
  assert.strictEqual(row.contiguous, true,
    'and it is still contiguous, which is only true if the offset is taken into account');
  // A rank-1 view over a strided column needs BOTH its offset and its stride to index correctly.
  const strided = slice(matrix, 'all', 1);
  assert.strictEqual(strided.index(0), 1, 'offset 1');
  assert.strictEqual(strided.index(1), 4, 'plus one stride of 3');
  assert.strictEqual(strided.get(1), 5);
  // The COLUMN is the interesting one: stride 3, so it is NOT contiguous and a naive kernel would read
  // the wrong three elements.
  const column = slice(matrix, 'all', 1);
  assert.deepStrictEqual(column.shape, [2]);
  assert.strictEqual(column.offset, 1);
  assert.strictEqual(column.lastStride, 3);
  assert.strictEqual(column.contiguous, false);
  assert.deepStrictEqual(visited(column), [2, 5], 'the walk follows the stride');
}
{
  // A slice SHARES the underlying buffer -- that is the whole point of a view.
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  const row = slice(matrix, 0, 'all');
  assert.strictEqual(row.values, matrix.values);
  row.set(0, 99);
  assert.strictEqual(matrix.get(0, 0), 99, 'writing through the slice writes the original');
}
{
  // A slice OF A SLICE accumulates the offset, which is the only case that shows the offset is read from
  // the view being sliced rather than assumed to be zero.
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  const row = slice(matrix, 1, 'all');
  assert.strictEqual(row.offset, 3);
  const single = slice(row, 1);
  assert.strictEqual(single.offset, 4, '3 from the row, plus 1 within it');
  assert.strictEqual(single.get(), 5);
}
{
  // Fixing every axis gives a rank-0 view of one element.
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  const single = slice(matrix, 1, 1);
  assert.deepStrictEqual(single.shape, []);
  assert.strictEqual(single.rankType, 0);
  assert.strictEqual(single.get(), 4);
}
{
  // Only an INTEGER fixes an axis. A non-integer number keeps it, which is why the test is not a bare
  // `typeof === 'number'`.
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  assert.deepStrictEqual(slice(matrix, 'all', 'all').shape, [2, 2]);
  assert.deepStrictEqual(slice(matrix, 1.5, 'all').shape, [2, 2], 'a fraction does not fix an axis');
  assert.deepStrictEqual(slice(matrix, NaN, 'all').shape, [2, 2]);
  assert.deepStrictEqual(slice(matrix, Infinity, 'all').shape, [2, 2]);
  // The `Number.isFinite` clause is REDUNDANT and recorded as an equivalent mutant: `(NaN | 0) === NaN`
  // is false and `(Infinity | 0)` is 0, so the integer test alone already rejects both.
  assert.strictEqual((NaN | 0) === NaN, false);
  assert.strictEqual((Infinity | 0) === Infinity, false);
  assert.deepStrictEqual(slice(matrix, 0, 'all').shape, [2], 'but zero does');
}
{
  // Unstacking splits an axis into one view per index along it.
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  const rows = unstack(matrix);
  assert.strictEqual(rows.length, 2, 'axis 0 by default');
  assert.deepStrictEqual(rows.map(visited), [[1, 2, 3], [4, 5, 6]]);
  const columns = unstack(matrix, 1);
  assert.strictEqual(columns.length, 3);
  assert.deepStrictEqual(columns.map(visited), [[1, 4], [2, 5], [3, 6]],
    'and the columns are strided views');
}

// --- cloneTensor ----------------------------------------------------------------------------------
{
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  const copy = cloneTensor(matrix);
  assert.deepStrictEqual(copy.shape, [2, 2]);
  assert.notStrictEqual(copy.values, matrix.values, 'a fresh buffer');
  assert.deepStrictEqual([...copy.values], [1, 2, 3, 4]);
  copy.set(0, 0, 99);
  assert.strictEqual(matrix.get(0, 0), 1, 'and the original is independent');
  // The DTYPE is carried over, so cloning an integer tensor does not quietly widen it to floats and
  // start accepting fractions.
  const integers = tensorFrom([1, 2], undefined, 'i32');
  const integerCopy = cloneTensor(integers);
  assert.strictEqual(integerCopy.dtype, 'i32');
  assert.ok(integerCopy.values instanceof Int32Array);
  integerCopy.set(0, 1.7);
  assert.strictEqual(integerCopy.get(0), 1, 'still truncating, as an Int32Array does');
}
{
  // Cloning a STRIDED view compacts it: the copy is contiguous and holds only the sliced elements. A
  // clone that copied the underlying buffer wholesale would silently include the elements in between.
  const matrix = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  const column = slice(matrix, 'all', 1);
  const copy = cloneTensor(column);
  assert.deepStrictEqual([...copy.values], [2, 5]);
  assert.strictEqual(copy.contiguous, true);
  assert.strictEqual(copy.offset, 0);
}

// --- the kernels, on whole views and on slices -----------------------------------------------------
{
  const matrix = tensorOfShape([2, 2], 'f32');
  fillTensor(matrix, 7);
  assert.deepStrictEqual([...matrix.values], [7, 7, 7, 7]);
  // On a slice, only the slice's own elements are filled -- the rest of the buffer is untouched.
  const wider = tensorFrom([[1, 2, 3], [4, 5, 6]]);
  fillTensor(slice(wider, 'all', 1), 0);
  assert.deepStrictEqual([...wider.values], [1, 0, 3, 4, 0, 6]);
}
{
  assert.deepStrictEqual(minMax(tensorFrom([3, 1, 4, 1, 5])), [1, 5]);
  assert.deepStrictEqual(minMax(tensorFrom([7])), [7, 7], 'a single value is both');
  // THE BEHAVIOUR CHANGE. The artifact seeded the maximum with `Number.MIN_VALUE`, the smallest POSITIVE
  // double, so an all-negative input reported 5e-324 as its maximum. This is the fixture that catches a
  // regression to that seed.
  assert.deepStrictEqual(minMax(tensorFrom([-5, -1, -3])), [-5, -1]);
  assert.ok(minMax(tensorFrom([-5, -1, -3]))[1] < 0, 'the maximum of negatives is negative');
  // And the minimum seed has the mirror requirement: an all-positive input must not report 0.
  assert.deepStrictEqual(minMax(tensorFrom([2, 8])), [2, 8]);
  // The output array is REUSED, and returned, so a hot loop allocates nothing.
  const into = [0, 0];
  assert.strictEqual(minMax(tensorFrom([1, 2]), into), into);
  assert.deepStrictEqual(into, [1, 2]);
  // On a strided slice it reads only the slice.
  const matrix = tensorFrom([[1, 100, 3], [4, -100, 6]]);
  assert.deepStrictEqual(minMax(slice(matrix, 'all', 1)), [-100, 100]);
  assert.deepStrictEqual(minMax(slice(matrix, 'all', 0)), [1, 4], 'and nothing else');
}
{
  assert.strictEqual(sum(tensorFrom([1, 2, 3, 4])), 10);
  assert.strictEqual(sum(tensorOfShape([3], 'i32')), 0, 'an all-zero view sums to zero');
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  assert.strictEqual(sum(matrix), 10);
  assert.strictEqual(sum(slice(matrix, 'all', 0)), 4, '1 + 3, following the stride');
  assert.strictEqual(sum(slice(matrix, 1, 'all')), 7);
}
{
  const vector = tensorFrom([1, 2, 3], undefined, 'i32');
  addScalar(vector, 10);
  assert.deepStrictEqual([...vector.values], [11, 12, 13]);
  multiplyScalar(vector, 2);
  assert.deepStrictEqual([...vector.values], [22, 24, 26]);
  // Both are in place and both respect a slice.
  const matrix = tensorFrom([[1, 2], [3, 4]], undefined, 'i32');
  addScalar(slice(matrix, 'all', 1), 100);
  assert.deepStrictEqual([...matrix.values], [1, 102, 3, 104]);
  multiplyScalar(slice(matrix, 0, 'all'), 0);
  assert.deepStrictEqual([...matrix.values], [0, 0, 3, 104]);
}
{
  // Welford's algorithm. Population standard deviation by default, sample with ddof 1.
  const [population, mean] = standardDeviationAndMean(tensorFrom([2, 4, 4, 4, 5, 5, 7, 9]));
  assert.strictEqual(mean, 5);
  assert.strictEqual(population, 2, 'the textbook example');
  const [sample] = standardDeviationAndMean(tensorFrom([2, 4, 4, 4, 5, 5, 7, 9]), 1);
  assert.ok(Math.abs(sample - Math.sqrt(32 / 7)) < 1e-12, 'ddof 1 divides by n-1');
  assert.ok(sample > population, 'so the sample deviation is the larger');
}
{
  // Degenerate sizes: one element has no spread, and an empty view is NaN rather than 0 -- a caller can
  // tell "no data" from "no variation". The empty case is an explicit guard, not a property of the walk;
  // see the defect below.
  assert.deepStrictEqual(standardDeviationAndMean(tensorFrom([42])), [0, 42]);
  assert.deepStrictEqual(standardDeviationAndMean(tensorOfShape([0], 'f32')), [NaN, NaN]);
  // The single-element guard is load-bearing only for ddof 1, where `count - ddof` is 0 and the division
  // would be 0/0. With ddof 0 the numerator is already 0, so the guard and the formula agree -- which is
  // why this needs the sample form to show.
  assert.deepStrictEqual(standardDeviationAndMean(tensorFrom([42]), 1), [0, 42],
    'a sample of one has zero deviation, not NaN');
}
{
  // A constant view has zero deviation, and the mean is exact -- which is the point of Welford over a
  // naive sum of squares.
  const [deviation, mean] = standardDeviationAndMean(tensorFrom([1e8, 1e8, 1e8, 1e8]));
  assert.strictEqual(mean, 1e8);
  assert.strictEqual(deviation, 0);
}
{
  // axpy: `target += source * scale`, in place, on the target only.
  const target = tensorFrom([1, 2, 3], undefined, 'i32');
  const source = tensorFrom([10, 20, 30], undefined, 'i32');
  addScaled(target, source, 2);
  assert.deepStrictEqual([...target.values], [21, 42, 63]);
  assert.deepStrictEqual([...source.values], [10, 20, 30], 'the source is untouched');
  // The default scale is 1, so it is a plain add.
  addScaled(target, source);
  assert.deepStrictEqual([...target.values], [31, 62, 93]);
}
{
  // Both sides advance TOGETHER, so a strided source pairs with a contiguous target element by element.
  const matrix = tensorFrom([[1, 2], [3, 4]], undefined, 'i32');
  const target = tensorFrom([0, 0], undefined, 'i32');
  addScaled(target, slice(matrix, 'all', 1), 1);
  assert.deepStrictEqual([...target.values], [2, 4], 'the column, not the first two elements');
}
{
  // Mismatched lengths stop at the shorter side rather than reading past the end.
  const target = tensorFrom([1, 2, 3], undefined, 'i32');
  addScaled(target, tensorFrom([10], undefined, 'i32'), 1);
  assert.deepStrictEqual([...target.values], [11, 2, 3], 'only the first element was paired');
}
{
  assert.strictEqual(dot(tensorFrom([1, 2, 3]), tensorFrom([4, 5, 6])), 32);
  assert.strictEqual(dot(tensorFrom([1, 0]), tensorFrom([0, 1])), 0, 'orthogonal');
  // On slices, so the pairing follows both strides.
  const matrix = tensorFrom([[1, 2], [3, 4]]);
  assert.strictEqual(dot(slice(matrix, 'all', 0), slice(matrix, 'all', 1)), 1 * 2 + 3 * 4);
  // A shorter side stops the loop, so this is the dot of the overlap rather than an error.
  assert.strictEqual(dot(tensorFrom([1, 2, 3]), tensorFrom([10])), 10);
}
{
  // DEFECT, TRANSCRIBED, and faithful to the artifact (2136 is identical): an EMPTY view still yields one
  // index, because the start branch of `getNextIndex` returns `offset` without checking it against
  // `lastIndex`. Every kernel therefore reads one element past a zero-length buffer and gets `undefined`.
  const empty = tensorOfShape([0], 'f32');
  assert.strictEqual(empty.size, 0);
  assert.strictEqual(empty.lastIndex, -1);
  assert.strictEqual(empty.getNextIndex(-1), 0, 'the walk starts even though there is nothing to walk');
  assert.ok(Number.isNaN(sum(empty)), 'so sum is NaN, not 0');
  assert.ok(Number.isNaN(dot(empty, empty)));
  // `standardDeviationAndMean` guards `count === 0` explicitly, which is what tells you empty views
  // reach these kernels in practice -- and that the guard exists because the walk does not cope.
  assert.deepStrictEqual(standardDeviationAndMean(empty), [NaN, NaN]);
}

console.log('MODULE: all assertions passed');
