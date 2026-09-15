/**
 * Three small chart methods that sit at the top of `VI` rather than in any of its groups.
 *
 * PARTIAL PORT: `VI` [23341-23366] — the chart controller (23338-24149, 812 lines). This is slice
 * **seven**. The other slices are `chartViewportApi.js`, `chartItemsApi.js`, `chartLifecycleApi.js`,
 * `chartExportApi.js`, `chartExpandApi.js`, `chartApiSurface.js` and `chartWiring.js`.
 *
 * Artifact provenance. `VI`'s inner bindings:
 *
 *   `d` -> `getAggregateInfo`   `f` -> `getItemInfoAt`   `h` -> `exportImage`
 *
 * They are grouped because of where they are, not because they are alike: all three are declared before
 * the collaborators exist and close over bindings assigned *later* (`x` the model, `E` the controller,
 * `v` the internal API, `S` the image exporter). That is legal only because they are function
 * declarations that nobody calls until the chart is built. Here they are a factory taking the
 * collaborators, which makes the late binding explicit instead of accidental.
 *
 * ### `exportImage` is the public `export`, and it is not the same as `chartExportApi`'s `toDataURL`
 * `toDataURL` renders and hands back a string; this one goes through the image **exporter**, which knows
 * about files and PDF documents. Both call the same renderer.
 */

/**
 * @param {object} collaborators
 * @param {object} collaborators.state shared and mutable: `model`, `controller`, `imageExporter`,
 *   `internalApi`. Read at call time, not at build time — see the note above.
 * @param {Function} collaborators.applyDefaults `coreUtils.applyDefaults`
 * @param {Function} collaborators.idWithoutSuffix `coreUtils.idWithoutSuffix`
 * @param {Function} collaborators.idSuffix `coreUtils.idSuffix`
 * @param {Function} collaborators.parseSubId `subItemIds.parseSubId`
 */
export function createChartQueryHelpers({
  state, applyDefaults, idWithoutSuffix, idSuffix, parseSubId,
}) {
  /**
   * Link aggregation detail for one id or an array of them.
   *
   * DEFECT, TRANSCRIBED: the array branch is `items.map(model.getAggregateInfo)`, so `getAggregateInfo`
   * receives the array **index** as its second argument and the whole array as its third. Harmless only
   * if it ignores them. Written out as a bare `.map(fn)` rather than `.map(id => fn(id))` so the site
   * stays visible; changing it would be a silent behaviour change if the second parameter is ever used.
   *
   * @param {string|Array<string>} idOrIds
   */
  function getAggregateInfo(idOrIds) {
    return Array.isArray(idOrIds)
      ? idOrIds.map(state.model.getAggregateInfo)
      : state.model.getAggregateInfo(idOrIds);
  }

  /**
   * What is at a view coordinate: the item's id and, if the hit was on a sub-item, which one.
   *
   * Returns `undefined` — not `null`, and not an empty object — when nothing is there, which is how
   * callers distinguish "no hit" from "hit the item body" (`subItem: {}`).
   *
   * The hit-test returns a **suffixed** id for a sub-item hit (`'node1✂glyph2'`). The suffix is split off
   * for the caller, but the *suffixed* id is what looks the item up, because the sub-item parser needs the
   * item the suffix belongs to.
   *
   * @param {number} viewX
   * @param {number} viewY
   * @returns {{id: string, subItem: object}|undefined}
   */
  function getItemInfoAt(viewX, viewY) {
    const hitId = state.controller.hittest(viewX, viewY);
    if (!hitId) return undefined;
    const suffix = idSuffix(hitId);
    const item = state.model.getByID(hitId);
    return { id: idWithoutSuffix(hitId), subItem: suffix ? parseSubId(item, suffix) : {} };
  }

  /**
   * The public `export`: renders the chart and hands it to the image exporter.
   *
   * Two details that are not obvious and are both deliberate:
   *
   *  1. **a `doc` is lifted out before the defaults are applied and put back after.** `applyDefaults`
   *     walks the options, and a PDF document object must not be walked. It is also only honoured for
   *     `type: 'pdf'` — `'pdf' === type && doc` — so a `doc` passed with a PNG becomes `false` and is
   *     dropped rather than confusing the exporter.
   *  2. **`internalApi.update()` runs first**, synchronously, so the export captures the current model
   *     rather than whatever the last frame happened to show.
   *
   * DEFECT, TRANSCRIBED: the caller's options object is **mutated** — `type` is lowercased on it and
   * `doc` is deleted from it. A caller reusing one options object across two exports loses their `doc` on
   * the second. Kept, because a copy here would change what a caller observes.
   *
   * @param {object} options `type` (case-insensitive), `extents`, and for PDF a `doc`
   * @returns {Promise<*>} whatever the exporter produces
   */
  function exportImage(options) {
    return new Promise((resolve) => {
      const raw = options;
      raw.type = (null === raw.type || undefined === raw.type) ? undefined : raw.type.toLowerCase();

      let pdfDoc;
      if (raw.doc) {
        pdfDoc = 'pdf' === raw.type && raw.doc;
        delete raw.doc;
      }

      const resolved = applyDefaults(raw, { type: 'png', extents: 'view' });
      if (pdfDoc) resolved.doc = pdfDoc;

      state.internalApi.update();
      state.imageExporter.exportImage(resolved, resolve);
    });
  }

  return { getAggregateInfo, getItemInfoAt, exportImage };
}
