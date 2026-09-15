/**
 * The chart's two API surfaces, and the shape `VI` hands back.
 *
 * PARTIAL PORT: `VI` [23367-23367] [23370-23371] [24148-24148] — the chart controller (23338-24149, 812
 * lines). This is slice **six**: the assembly. Slices one to five are `chartViewportApi.js`,
 * `chartItemsApi.js`, `chartLifecycleApi.js`, `chartExportApi.js` and `chartExpandApi.js`; seven and
 * eight are `chartQueryHelpers.js` and `chartWiring.js`.
 *
 * Artifact provenance. These are `VI`'s inner bindings:
 *
 *   `p` -> `publicMethods`   `v` -> `internalApi`   `A` -> `publicApi`   `u` -> `noop`
 *   `r` -> `events`          `s` -> `legacyEvents`  `n` -> `canvasApi`
 *
 * ### Why this is a module of its own rather than a literal in each slice
 * `VI` builds two objects out of one set of functions, and the *difference* between them is the whole
 * public/private boundary of the library. That difference is four rules, and every one of them is a
 * decision that can be got wrong silently:
 *
 *  1. **the public API is a copy** — `A = {...p}`, not `p` itself. So a caller who overwrites
 *     `chart.merge` changes only their own handle; the internal API keeps the real one, and every
 *     internal caller goes on working. This is what makes the library robust against monkey-patching.
 *  2. **the internal API is a superset** — it spreads `...p` in, so everything public is also reachable
 *     internally under the same name. Internal code never has to know which half a method lives in.
 *  3. **the spreads come LAST**, so `...publicMethods` and `...legacyEvents` win over everything declared
 *     above them. That is load-bearing for `allowDraw`, `redraw` and `update`: they are declared as
 *     no-ops here and are *not* in `publicMethods`, so the no-op survives — but a legacy event bus member
 *     of the same name would replace it. The order records which wins.
 *  4. **`legacyEvents` is spread into the internal API but only `bind`/`unbind` reach the public one** —
 *     the legacy bus's own surface stays internal.
 *
 * ### The no-ops
 * `allowDraw`, `redraw`, `update` and `privateIsLayingOut` are all the same empty function in the
 * artifact. They are placeholders: the real ones are installed later by the renderer
 * (`re(v, ve)` at 24145, which is the redraw wiring), so before initialisation a call is silently
 * accepted rather than throwing. Transcribed as a **shared** `noop`, since the artifact shares one `u`.
 *
 * ### Transcribed oddities
 *  - **`displayOptions` and `interactionOptions` are the same function** as public `options` (`qt`). Three
 *    names, one implementation. Kept, because callers of all three exist.
 *  - **`_leafletEventHandlers: null`** is declared here so the property exists before the map component
 *    assigns to it — the only underscored member of the internal API.
 *
 * ### Why this takes the method maps as parameters instead of building them
 * The artifact's two literals name their members against **ten bindings that have no declaration anywhere
 * in the artifact** (`graph: F`, `hidden: zt`, `ggwp: X`, `chartType: j`, `getLastError: ie`,
 * `privateEach: q`, `privateUseAutoSizing: D`, `privateGetMapContainer: P`,
 * `privateGetMaxLabelLength: te`, `privateGetAncestryIds: nt`), plus `getExtents: R`, whose only `R` is
 * local to `toDataURL`. Building the maps here would mean inventing those ten. Taking them as parameters
 * ports the part that carries behaviour — the four rules above — and leaves the missing implementations
 * visible as missing. Argued in full in `GAPS.md`.
 */

/** The empty stand-in for the draw hooks the renderer installs later. See the note above. */
const noop = () => {};

/**
 * Assembles the public handle and the internal API from the implementations the other slices built.
 *
 * Both `publicMethods` and `privateMethods` are keyed by the property names the artifact uses, because
 * those names *are* the API — renaming them would change what callers can call. The readable names live
 * on the implementations themselves, in the slice that defines each one.
 *
 * @param {object} parts
 * @param {object} parts.publicMethods the documented API: `merge`, `layout`, `expand`, ...
 * @param {object} parts.privateMethods the internal-only members: `private*`, `chartType`, ...
 * @param {object} parts.events the modern event bus; `on`/`off`/`privateOn`/`privateOff`/`privateFire`
 * @param {object} parts.legacyEvents the legacy bus, spread into the internal API whole
 * @returns {{public: object, internal: {api: object}}} the shape `VI` returns
 */
export function assembleChartApi({ publicMethods, privateMethods, events, legacyEvents }) {
  const internalApi = {
    // Declared before the spreads, so anything of the same name in `publicMethods` or `legacyEvents`
    // replaces it. See rule 3 above.
    _leafletEventHandlers: null,
    ...privateMethods,
    // After the private members and before the spreads, exactly where the artifact puts them: a private
    // member of the same name would be replaced, a public one or a legacy bus member would replace these.
    allowDraw: noop,
    redraw: noop,
    update: noop,
    privateIsLayingOut: noop,
    privateOn: events.privateOn,
    privateOff: events.privateOff,
    privateFire: events.privateFire,
    ...publicMethods,
    ...legacyEvents,
  };

  // A COPY, not the same object: see rule 1.
  return { public: { ...publicMethods }, internal: { api: internalApi } };
}

/**
 * The no-op used for the draw hooks, exported so a caller can recognise an uninitialised chart by
 * identity rather than by calling and hoping.
 */
export { noop as chartApiNoop };
