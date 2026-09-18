/**
 * The WebGL renderer's view camera: a 4x4 transform uploaded straight to the shaders.
 *
 * Artifact provenance (24183-24208): `eE` -> `createWebglCamera`.
 *
 * Every WebGL shader in the renderer takes two uniforms from this object — the matrix, via
 * `uniformMatrix4fv(..., camera.get())`, and the zoom scalar, via
 * `uniform1f(..., camera.getZoomLevel())`. Four shader modules do exactly that (27246, 27341,
 * 27429, 27507), which is what pins the return types of the two accessors below.
 *
 * The matrix is **column-major**, as WebGL requires: element (row, col) lives at `col * 4 + row`.
 * So indices 0-3 are the x basis, 4-7 the y basis, 8-11 the z basis, and 12-15 the translation.
 * Reading the code with that in mind is the difference between it looking like sixteen arbitrary
 * multiplications and looking like a 2D affine transform.
 *
 * There is no `reset`, and no way to set the transform directly. The camera is created fresh per
 * frame-setup where a fresh transform is wanted (`kS` does exactly that at 28041 and 28281), which
 * is why cumulative-only mutators are sufficient.
 */

/**
 * Creates a camera at the identity transform with a zoom level of 1.
 *
 * @returns {{get: () => Float32Array, getZoomLevel: () => number,
 *   pan: (dx: number, dy: number) => void, zoom: (scale: number) => void}}
 */
export function createWebglCamera() {
  const transform = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  let zoomLevel = 1;

  /**
   * Scales the x and y bases, leaving z alone.
   *
   * The artifact writes the z column's updates out in full as `*= 1` rather than omitting them.
   * Kept, because the shape of the loop-free block is what makes it legible as "columns 0 and 1
   * scale, column 2 does not" — and because a future 3D use would edit those lines rather than add
   * them.
   *
   * PROVABLY DEAD, for every reachable state. `transform[3]`, `transform[7]` and `transform[11]` are
   * the w components of the three basis columns, and `transform[8]`/`transform[9]` are the x and y
   * components of the z basis. All five start at 0, and the only two mutators are this function —
   * which *multiplies*, so 0 stays 0 — and `pan`, which writes only the translation column. So no
   * sequence of calls can make any of them non-zero, and whether they are multiplied by `scale` or
   * by 1 cannot be observed. Confirmed by mutation: changing any of those five to `*= scale`
   * survives the suite, while changing `transform[10]` (the real z diagonal) is killed. Left in
   * place as faithful transcription, now with the reason it can never matter recorded.
   *
   * INCONSISTENCY IN THE ORIGINAL — NOT CHANGED, FLAGGED. The effect on the **matrix** is
   * cumulative (each call multiplies the existing basis), while the effect on the **recorded zoom
   * level** is absolute (each call overwrites it). Two calls of `zoom(2)` leave the matrix scaled by
   * 4 and `getZoomLevel()` reporting 2, so the two outputs disagree about what the zoom is.
   *
   * Not reachable through the current callers, which is presumably why it survived: `kS` calls
   * `zoom(1)` exactly once on a fresh camera, where it is a matrix no-op and serves only to record
   * the level. Left as found and pinned by test, because "make it absolute" and "make the level
   * cumulative" are both plausible fixes with opposite consequences for any caller that does zoom
   * twice, and nothing in the artifact says which was intended.
   *
   * @param {number} scale
   */
  function zoom(scale) {
    zoomLevel = scale;
    transform[0] *= scale;
    transform[4] *= scale;
    transform[8] *= 1;
    transform[1] *= scale;
    transform[5] *= scale;
    transform[9] *= 1;
    transform[2] *= scale;
    transform[6] *= scale;
    transform[10] *= 1;
    transform[3] *= scale;
    transform[7] *= scale;
    transform[11] *= 1;
  }

  /**
   * Translates by `(dx, dy)` expressed in **pre-transform** units.
   *
   * The offset is pushed through the current basis before being added to the translation column —
   * `translation += M * (dx, dy)` — so panning by 10 on a camera zoomed to 2 moves the view by 20.
   * That is what makes a drag feel consistent at any zoom: the caller passes world units and does
   * not have to know the scale.
   *
   * The z and w rows (`transform[14]`, `transform[15]`) are updated too, and both are **provably
   * dead** for the same reason given on `zoom`: they read `transform[2]`, `[3]`, `[6]` and `[7]`,
   * which are 0 at construction and can never become non-zero. Deleting either line survives the
   * suite; making either write a constant is killed, so the suite does observe those slots. Kept as
   * faithful transcription — and the alternative would be silently wrong should the matrix ever
   * carry a perspective term — but they are not doing anything today.
   *
   * Note the artifact's parameters shadow both the zoom level and the `zoom` function, so neither is
   * reachable from inside this function. That is the seventh masked-binding instance found in the
   * bundle, and here it is benign — panning genuinely does not need the zoom level, because the
   * basis it multiplies through already carries the scale. Distinct names are used below.
   *
   * @param {number} dx
   * @param {number} dy
   */
  function pan(dx, dy) {
    transform[12] += transform[0] * dx + transform[4] * dy;
    transform[13] += transform[1] * dx + transform[5] * dy;
    transform[14] += transform[2] * dx + transform[6] * dy;
    transform[15] += transform[3] * dx + transform[7] * dy;
  }

  /**
   * The transform, for `uniformMatrix4fv`.
   *
   * RECONSTRUCTED (lost declaration, corruption signature 4). The artifact returns
   * `{get: r, getZoomLevel: o, pan: i, zoom: n}` and declares neither `r` nor `o` — two lost
   * declarations in the return statement, the same shape as `S`/`B` in `RS`.
   *
   * Pinned by all four consumers, which pass the result as the third argument of
   * `uniformMatrix4fv(location, false, ...)`. That argument must be a 16-element float list, and
   * `transform` is the only such value in scope. **Returned by reference, not copied** — the
   * artifact hands out the live array, so a caller mutating it mutates the camera. Preserved: the
   * shaders only read it, and copying sixteen floats per shader per frame would be a real cost.
   */
  function get() {
    return transform;
  }

  /**
   * The zoom scalar, for `uniform1f`.
   *
   * RECONSTRUCTED (lost declaration), same as `get`. Pinned by the four consumers passing it to
   * `uniform1f`, which takes a single float — so this returns the scalar, not the matrix and not a
   * derived scale read back out of the matrix. The distinction matters precisely because of the
   * cumulative/absolute inconsistency documented on `zoom`: reading the scale from the matrix would
   * give a different answer after two zooms.
   */
  function getZoomLevel() {
    return zoomLevel;
  }

  return { get, getZoomLevel, pan, zoom };
}
