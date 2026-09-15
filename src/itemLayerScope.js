/**
 * Temporarily redirecting the layer path while an item's primitives are generated.
 *
 * An item does not always belong in the layer the generator happens to be pointing at. A
 * revealed node, a transient node, or an open combo each needs its primitives placed somewhere
 * other than the default, and the rules differ per case.
 *
 * `withItemLayer` computes the destination, points the layer builder at it for the duration of
 * one callback, then restores whatever was current. Callers therefore never have to remember to
 * put the path back.
 *
 * Refactored from the minified bundle: `Wg` -> withItemLayer.
 */

import { LAYER } from './layerStack.js';

/**
 * Runs `generate` with the layer path redirected for this item.
 *
 * The destination is derived from flags, and the order below is the precedence:
 *
 *   revealed        drops the first path element, moving out of whatever container the generator
 *                   was in — unless its parent is revealed too, in which case the parent already
 *                   made that move. A revealed item under a transient parent additionally goes
 *                   under `TRANSIENT`.
 *   transient       drops the first element as well, except for an item inside a combo whose
 *                   parent is already transient — again, the move has already happened.
 *   open combo      drops the last path element (the combo's own layer), then — if what is now
 *                   the tail is `COMBOS`, meaning the combo sat in the collapsed-combo layer —
 *                   swaps that for `MAIN`. Finally a `BG`/`FG` half is appended, because an open
 *                   combo's contents are drawn as a segment rather than as a single item. Note
 *                   the `COMBOS` test applies to the element *before* the one just removed.
 *
 * A path that does not exist yet is created, so a newly opened combo needs no separate setup.
 *
 * With no `layerName` the whole redirection is skipped and `generate` simply runs — that is the
 * common case for an ordinary node.
 *
 * @param {object} layers the layer builder
 * @param {string|undefined} layerName layer to select, or falsy to leave everything alone
 * @param {object} flags `isRevealed`, `isParentRevealed`, `isParentTransient`, `isTransient`,
 *   `isInCombo`, `isOpenCombo`, `isInBackground`
 * @param {Function} generate called with the redirection in force
 */
export function withItemLayer(layers, layerName, flags, generate) {
  const originalPath = layers.getLayerPath();
  const originalLayer = layers.getLayer();

  let path;

  if (layerName) {
    if (flags.isRevealed) {
      // A revealed child of a revealed parent is already in the right place.
      if (!flags.isParentRevealed) path = originalPath.slice(1);
      if (flags.isParentTransient) {
        if (!path) path = originalPath.slice(0);
        path.unshift(LAYER.TRANSIENT);
      }
    }

    // Same reasoning: skip the move when the parent has already made it.
    if (flags.isTransient && !(flags.isInCombo && flags.isParentTransient)) {
      path = originalPath.slice(1);
    }

    if (flags.isOpenCombo) {
      path = path || originalPath;
      // Drop the combo's own layer first, so the test below looks at its container.
      path = path.slice(0, path.length - 1);
      // An open combo's contents live in MAIN, not in the collapsed-combo layer.
      if (path[path.length - 1] === LAYER.COMBOS) path[path.length - 1] = LAYER.MAIN;
      path.push(flags.isInBackground ? LAYER.BG : LAYER.FG);
    }

    if (path) {
      if (!layers.hasPath(path)) layers.createItemLayersAt(path);
      layers.setLayerPath(path);
    }

    layers.setLayer(layerName);
  }

  generate();

  if (layerName) {
    layers.setLayerPath(originalPath);
    layers.setLayer(originalLayer);
  }
}
