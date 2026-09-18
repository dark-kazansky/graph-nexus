/**
 * Expand: merge new items in, filter, reposition, and lay out — plus interactive link creation.
 *
 * PARTIAL PORT: `VI` [23892-24143] — the chart controller (23338-24149, 812 lines). This is slice
 * **five** of six; the others are `chartViewportApi.js`, `chartItemsApi.js`, `chartLifecycleApi.js`,
 * `chartExportApi.js` and the ~20-line assembly still outstanding. See `GAPS.md`.
 *
 * Artifact provenance. These are `VI`'s **inner** bindings, not module-scope names:
 *
 *   `ye` -> `mergeAndSettle`        `be` -> `expand`        `xe` -> `createLink`
 *
 * and, inside `mergeAndSettle`:
 *
 *   `l` -> `averageInMissingEnds`   `c` -> `restorePositions`  `u` -> `snapshotModel`
 *   `d` -> `componentSnapshot`      `f` -> `indexAndTouch`     `h` -> `countToplevel`
 *   `g` -> `nodesToLayOut`          `p` -> `parentsOfNewNodes` `m` -> `stripPositions`
 *
 * ---
 *
 * ## What expand is
 *
 * `chart.expand(items, options)` adds items and then *makes room for them*: it merges them in, hides
 * whatever the caller's filter excludes, gives each new node a plausible starting position, and runs a
 * layout that keeps the existing chart still. The point is that new items appear to grow out of the
 * chart rather than landing on top of it.
 *
 * `mergeAndSettle` is the shared engine and takes three callbacks — a filter pass, a second filter pass,
 * and a layout dispatcher — so `expand` can supply its own policy for each. That is why it reads as a
 * pipeline of local helpers rather than a straight line.
 *
 * ### The position trick, which is the heart of it
 * New nodes arrive with whatever coordinates the caller gave them, usually none or all the same. Placing
 * them there would drop a pile of nodes on one spot and let the layout tear them apart.
 *
 * So: `stripPositions` **removes** `x`/`y` from every incoming item, remembering them; the items are
 * merged position-less; then `averageInMissingEnds` repeatedly places any node that is now attached to a
 * *positioned* node at the **average of its positioned neighbours**. That loop runs until it stops making
 * progress, so a chain of new nodes fills in one hop at a time from the existing chart outward. Only
 * nodes it could not reach fall back to their original coordinates.
 *
 * That is why the positions are stripped rather than just overwritten: `averageInMissingEnds` decides
 * "does this node already have a position" by looking it up in the node map, and an incoming coordinate
 * would make every new node look already-placed.
 *
 * ---
 *
 * ## CORRUPTION, recovered: signature 16 at the call into `mergeAndSettle`
 *
 * The artifact's `expand` ends with
 *
 *     ye(b, r(false, []), r(y.animate, []), d, y);
 *
 * `r` is `VI`'s **event bus**, not a function of two arguments, and the trailing `[]` is the spurious
 * argument this bundle's signature-16 damage leaves behind. The intended callee is `a`, declared a few
 * lines above: `a(animate)` returns the two-argument filter runner `(dict, done)` that `mergeAndSettle`
 * expects for both of its callback parameters.
 *
 * Unambiguous, and on three counts: `a` is otherwise **dead**, `a`'s single parameter is the animate flag
 * (`e.animate = t`), and `mergeAndSettle` calls both parameters as `(dict, done)` — exactly `a`'s return
 * shape. Recovered as `filterRunner(false)` and `filterRunner(options.animate)`.
 *
 * The two passes differ only in animation, and the order matters: the first runs **unanimated** over the
 * merged items so the filter's effect is in place before anything moves, and the second runs animated
 * over the whole model so the visible transition happens once.
 *
 * ## CORRUPTION, recovered: a shadowed `mapComponent`
 *
 * `restorePositions` opens with the standard skip-on-a-map guard, `if (w && w.api.isShown()) return;`,
 * which appears at seven other sites in `VI` with `w` as the map component. But `mergeAndSettle` also
 * declares `const w = d(A)` — the *before* component snapshot — in the same scope, so the guard reads
 * that instead and `w.api` is `undefined`. With `fix: 'adaptive'` the snapshot is non-null and the guard
 * throws; with any other fix it is `null` and the guard silently never fires, so a map chart would have
 * its node positions rewritten.
 *
 * The snapshot has no `api` and the guard's shape is used identically elsewhere, so the recovery is to
 * give the snapshot its own name. Ported with the map component reached through the collaborator and the
 * snapshot as `componentsBefore`.
 *
 * ## SUSPECTED CORRUPTION, transcribed as its observable behaviour
 *
 * `componentSnapshot` filters with `me`, which at module scope is `scalePadding` — a function returning an
 * **object**, hence always truthy, so the filter keeps everything. Some predicate was lost here and
 * `scalePadding` is not it; what it was cannot be recovered, and "shown" and "not hidden" are both
 * plausible. Ported as an explicit keep-everything predicate so the site stays visible and the behaviour
 * is unchanged, rather than importing an unrelated function for its truthiness.
 */
import { applyDefaults, cloneDeep, forEachValue, mergeInto, toArray } from './coreUtils.js';
import { buildAnalysisGraph } from '../graph-core/analysisGraph.js';
import { connectedComponents } from '../graph-core/connectedComponents.js';
import { findAdaptiveGroups } from '../layout-core/layoutCommon.js';

/** Layout fix modes `expand` accepts; anything else falls back to `'adaptive'`. */
const FIX_MODES = Object.freeze(['adaptive', 'nonadjacent', 'adjacent', 'none', 'all']);

/** Fix modes under which a link touching an existing node marks that node as needing layout. */
const TOUCH_TRACKING_MODES = Object.freeze(['adjacent', 'nonadjacent', 'adaptive']);

/**
 * The lost predicate in `componentSnapshot` — see the note at the top.
 *
 * Named rather than dropped so the site is findable. Its behaviour is the artifact's: keep everything.
 */
const keepsEverything = () => true;

/**
 * Builds the expand half of the chart API.
 *
 * @param {object} collaborators
 * @param {object} collaborators.state shared, mutable: `{ model, view, controller, internalApi }`
 * @param {object} collaborators.events the modern event bus
 * @param {object} collaborators.legacyEvents the legacy event bus
 * @param {object} [collaborators.mapComponent]
 * @param {object} collaborators.interactions the interaction controller, for the link-end dragger
 * @param {Function} collaborators.filterOptions from `chartItemsApi`
 * @param {Function} collaborators.layoutOptions from `chartViewportApi`
 * @param {Function} collaborators.mergeItems from `chartLifecycleApi`
 * @param {Function} collaborators.idWithoutSuffix
 * @param {Function} collaborators.unwrapItems
 */
export function createChartExpandApi({
  state, events, legacyEvents, mapComponent, interactions,
  filterOptions, layoutOptions, mergeItems, idWithoutSuffix, unwrapItems,
}) {
  const mapIsShown = () => Boolean(mapComponent && mapComponent.api.isShown());

  /**
   * Merges items in, settles their positions, and lays out.
   *
   * @param {Array<object>} items the incoming items, already unwrapped
   * @param {Function} firstFilterPass `(dict, done)` — run before anything moves
   * @param {Function} secondFilterPass `(dict, done)` — run over the whole model
   * @param {Function} dispatchLayout `(parentsOfNewNodes, toplevelCountChanged, nodeIdsToLayOut)`
   * @param {object} options reads `layout.fix` and `filter.updateGlyph`
   */
  function mergeAndSettle(items, firstFilterPass, secondFilterPass, dispatchLayout, options) {
    const fixMode = options.layout.fix;
    // No filter at all still means "refresh the glyphs": a merge can change a glyph's content.
    const updateGlyph = !options.filter || options.filter.updateGlyph;
    let incoming = cloneDeep(items, undefined, cloneDeep.dPropFilter);

    /** Positions stripped from the incoming items, by id. See the note at the top. */
    const strippedPositions = {};

    /**
     * Places every node that is now adjacent to a positioned node at the average of those neighbours.
     *
     * One hop per call: it accumulates a running sum per unplaced node, then divides. Returns how many it
     * placed, so the caller can loop until it stops making progress.
     *
     * `_counter` is written onto the accumulator and left there — it ends up on the object handed to
     * `setProperties`. Harmless, and transcribed.
     */
    function averageInMissingEnds(placedNodes, accumulators) {
      state.internalApi.privateEach({ type: 'link', items: 'toplevel' }, (link) => {
        if (placedNodes[link.id1] && placedNodes[link.id2]) return;
        const placedEnd = placedNodes[link.id1] || placedNodes[link.id2];
        const unplacedId = placedNodes[link.id1] ? link.id2 : link.id1;
        if (!placedEnd || !unplacedId) return;
        if (!accumulators[unplacedId]) {
          accumulators[unplacedId] = { x: 0, y: 0, _counter: 0, id: unplacedId };
        }
        accumulators[unplacedId].x += placedEnd.x;
        accumulators[unplacedId].y += placedEnd.y;
        accumulators[unplacedId]._counter++;
      });

      let placed = 0;
      forEachValue(accumulators, (accumulator) => {
        // Skip anything a previous round already promoted into `placedNodes`.
        if (placedNodes[accumulator.id]) return;
        accumulator.x /= accumulator._counter;
        accumulator.y /= accumulator._counter;
        placedNodes[accumulator.id] = accumulator;
        placed++;
      });
      return placed;
    }

    /**
     * Gives every new node a position: averaged from its neighbours where possible, otherwise the
     * coordinates it arrived with.
     *
     * RECOVERED: the map guard reads `mapComponent`, not the component snapshot that shadows it in the
     * artifact. See the note at the top. On a map, positions are geographic and must not be invented.
     */
    function restorePositions(mergedItems, placedNodes) {
      if (mapIsShown()) return;

      const accumulators = {};
      let placed;
      // Until it stops making progress: a chain of new nodes fills in one hop at a time.
      while (0 !== placed) placed = averageInMissingEnds(placedNodes, accumulators);

      mergedItems.forEach((item) => {
        if ('node' === item.type && !accumulators[item.id]) {
          // Unreachable from the existing chart, so fall back to what the caller supplied.
          item.x = strippedPositions[item.id].x;
          item.y = strippedPositions[item.id].y;
        }
      });

      const averaged = [];
      forEachValue(accumulators, (accumulator) => { averaged.push(accumulator); });
      state.internalApi.setProperties(averaged);
    }

    /** Every item in the model, split into a node map, a link list and an everything map. */
    function snapshotModel() {
      const nodes = {};
      const links = [];
      const allItems = {};
      state.model.each({ type: 'all', items: 'all' }, true, (item) => {
        if ('node' === item.type) nodes[item.id] = item;
        else if ('link' === item.type) links.push(item);
        allItems[item.id] = item;
      });
      return { nodes, links, allItems };
    }

    /**
     * The chart's connected components, for the adaptive fix mode only.
     *
     * `'adaptive'` needs to know which components existed *before* the merge and which exist *after*, so
     * it can tell a genuinely new cluster from one that grew. Every other mode returns `null` and skips
     * the graph build entirely.
     */
    function componentSnapshot(snapshot) {
      if ('adaptive' !== fixMode) return null;
      const graph = buildAnalysisGraph(
        Object.values(snapshot.nodes).filter(keepsEverything),
        snapshot.links.filter(keepsEverything),
      );
      return { parts: connectedComponents(graph.staticGraph), labels: graph.vertexMap };
    }

    /**
     * Indexes the incoming items by id, and marks which **existing** top-level items a new link attaches
     * to.
     *
     * `touched` is what "adjacent" and its relatives mean: a node that a new link now reaches has to take
     * part in the layout even though it is not new. Only links whose *own* top parent is not already in
     * the model count — a link inside a combo that is itself new is not attaching to anything existing.
     */
    function indexAndTouch(existingItems) {
      const dict = {};
      const touched = {};
      const tracksTouches = TOUCH_TRACKING_MODES.includes(fixMode);

      incoming.forEach((item) => {
        dict[item.id] = item;
        if (!tracksTouches || 'link' !== item.type) return;
        if (existingItems[state.model.topParentId(item.id)]) return;
        const firstEnd = state.model.topParentId(item.id1);
        if (firstEnd && existingItems[firstEnd]) touched[firstEnd] = true;
        const secondEnd = state.model.topParentId(item.id2);
        if (secondEnd && existingItems[secondEnd]) touched[secondEnd] = true;
      });

      return { dict, touched };
    }

    /** How many top-level items the chart has. Compared before and after to detect a structural change. */
    function countToplevel() {
      let count = 0;
      state.internalApi.privateEach({ type: 'all', items: 'toplevel' }, () => { count++; });
      return count;
    }

    /**
     * Which nodes the layout is allowed to move, per fix mode.
     *
     * `'all'` moves everything; `'adjacent'` moves **only** what the new items touch; `'adaptive'` and
     * `'nonadjacent'` move everything *except* what they touch — the inverse — so the new material settles
     * against a chart that holds still where it met it. An unknown mode moves nothing.
     */
    function nodesToLayOut(allNodeIds, touched) {
      switch (fixMode) {
        case 'all':
          return allNodeIds;
        case 'adjacent':
          return Object.keys(touched);
        case 'adaptive':
        case 'nonadjacent':
          return allNodeIds.filter(id => !touched[id]);
        default:
          return [];
      }
    }

    /**
     * The combo parents of the incoming nodes, split by whether the parent is open.
     *
     * The split matters to the layout dispatcher: an **open** combo's contents are laid out in place,
     * while a closed one is a single box to be positioned. Duplicates are not removed, so a parent gains
     * one entry per new child.
     */
    function parentsOfNewNodes() {
      const parents = { open: [], closed: [] };
      incoming.forEach((item) => {
        if ('node' !== item.type || !item.parentId) return;
        if (state.internalApi.combo().isOpen(item.parentId)) parents.open.push(item.parentId);
        else parents.closed.push(item.parentId);
      });
      return parents;
    }

    /**
     * Removes `x`/`y` from each item, remembering them, and drops duplicates and blanks.
     *
     * The stripping is the point — see the note at the top. De-duplication is by id and keeps the
     * **first** occurrence, and the position remembered is that first one's.
     */
    function stripPositions(rawItems) {
      const kept = [];
      const seen = {};
      for (let index = 0; index < rawItems.length; index++) {
        const item = rawItems[index];
        if (null === item || undefined === item || seen[item.id]) continue;
        seen[item.id] = true;
        strippedPositions[item.id] = { x: item.x, y: item.y };
        delete item.x;
        delete item.y;
        kept.push(item);
      }
      return kept;
    }

    incoming = stripPositions(incoming);

    const newNodeParents = parentsOfNewNodes();
    const before = snapshotModel();
    const componentsBefore = componentSnapshot(before);
    const toplevelBefore = countToplevel();

    mergeItems(incoming, { updateGlyph });

    const componentsAfter = componentSnapshot(snapshotModel());
    const { dict, touched } = indexAndTouch(before.allItems);

    // Adaptive mode compares the component structure across the merge: a component that gained members
    // is one the new material joined, and everything in it counts as touched.
    if (componentsBefore && componentsAfter) {
      findAdaptiveGroups(componentsBefore, componentsAfter).forEach((id) => {
        touched[id] = true;
      });
    }

    const layoutNodeIds = nodesToLayOut(Object.keys(before.nodes), touched);

    firstFilterPass(dict, () => {
      restorePositions(incoming, before.nodes);
      secondFilterPass(before.allItems, () => {
        dispatchLayout(newNodeParents, countToplevel() !== toplevelBefore, layoutNodeIds);
      });
    });
  }

  /**
   * Adds items and makes room for them.
   *
   * Almost all of this function is option normalisation, and it is intricate for a reason: expand drives
   * a filter, an arrange and a layout, each of which has its own option vocabulary, and the caller
   * supplies one flat object for all three. So the top-level `animate`/`time` are pushed down into each,
   * and the layout's own defaults are chosen to keep the existing chart still.
   *
   * @param {Array<object>|object} items
   * @param {object} [options]
   */
  function expand(items, options) {
    return new Promise((resolve, reject) => {
      /**
       * Builds a filter pass. Returns `(dict, done)`.
       *
       * The predicate is the interesting part: an item **in the incoming dict** is judged by the caller's
       * own `filterFn`, while everything else survives on its existing hidden flag. So a filter applies
       * only to what was just added and cannot hide the chart the caller already had.
       *
       * With no filter, or an empty dict, it resolves immediately without touching the chart.
       */
      function filterRunner(animate) {
        return function runFilter(dict, done) {
          const predicate = item => (dict[item.id] ? resolved.filter.filterFn(item) : !item.hi);
          if (!resolved.filter || !(Object.keys(dict).length > 0)) {
            done();
            return;
          }
          const filterOpts = cloneDeep(resolved.filter);
          filterOpts.animate = animate;
          state.internalApi.filter(predicate, filterOpts).then(done, reject);
        };
      }

      /** Arranges the given combos, then continues. */
      function runArrange(comboIds, animate, done) {
        const arrangeOpts = resolved.arrange;
        arrangeOpts.animate = animate;
        state.internalApi.combo().arrange(comboIds, arrangeOpts).then(done, reject);
      }

      /** Runs the layout with a fixed set, resolving the outer promise when it finishes. */
      function runLayout(fixedNodeIds) {
        resolved.layout.fixed = fixedNodeIds;
        state.internalApi.layout(resolved.layout.name, resolved.layout).then(resolve, reject);
      }

      /** Arranges and lays out in one controller pass, for the case where both are needed animated. */
      function runArrangeAndLayout(comboIds, fixedNodeIds) {
        resolved.layout.fixed = fixedNodeIds;
        state.controller.arrangeAndLayout(comboIds, resolved, resolve);
      }

      /**
       * Decides what to run once the merge and filtering are done.
       *
       * Three outcomes, and the branching is about whether anything visible has to move:
       *
       *  - **the top-level count changed** — items were added or removed at the top, so a layout is
       *    needed. If any *open* combo involved is actually on screen, the arrange and the layout are run
       *    together so they animate as one movement; otherwise the arrange runs unanimated first and the
       *    layout follows.
       *  - **it did not change** — only combo contents moved, so an arrange alone suffices, animated only
       *    if a visible open combo is involved.
       *
       * The visibility test is what stops an off-screen rearrangement from costing an animation.
       */
      function dispatchLayout(parents, toplevelCountChanged, fixedNodeIds) {
        let visibleOpenCombo = false;
        if (resolved.animate) {
          for (let index = 0; index < parents.open.length; index++) {
            if (state.model.isItemShown(parents.open[index])) {
              visibleOpenCombo = true;
              break;
            }
          }
        }
        const allParents = parents.open.concat(parents.closed);
        if (!toplevelCountChanged) {
          runArrange(allParents, visibleOpenCombo, resolve);
          return;
        }
        if (visibleOpenCombo) runArrangeAndLayout(allParents, fixedNodeIds);
        else runArrange(allParents, false, () => { runLayout(fixedNodeIds); });
      }

      /**
       * The filter options, or `undefined` when the caller supplied no predicate.
       *
       * `time` is **a fifth** of the expand's budget. The filter's job is to hide what should not appear,
       * and it has to be over before the layout starts moving things; a long fade would overlap the two.
       */
      function resolveFilter(raw, totalTime) {
        if (!raw.filter || 'function' !== typeof raw.filter.filterFn) return undefined;
        const filterFn = raw.filter.filterFn;
        const opts = filterOptions(raw.filter);
        opts.time = Math.floor(totalTime / 5);
        opts.filterFn = filterFn;
        return opts;
      }

      /** The arrange options, with the top-level animation settings pushed down into them. */
      function resolveArrange(withTop) {
        const arrangeOpts = withTop.arrange;
        arrangeOpts.animate = withTop.animate;
        arrangeOpts.time = withTop.time;
        // From the LAYOUT's easing, not the arrange's: the two run back to back and must match.
        arrangeOpts.easing = withTop.layout.easing;
        if (withTop.filter) arrangeOpts.updateGlyph = withTop.filter.updateGlyph;
        return applyDefaults(arrangeOpts, { resize: true, updateGlyph: true });
      }

      /** An unrecognised fix mode falls back to `'adaptive'` rather than to nothing. */
      const resolveFixMode = mode => (FIX_MODES.includes(mode) ? mode : 'adaptive');

      /**
       * The layout options — the most involved part, and the reason expand looks the way it does.
       *
       * Defaults chosen to keep the existing chart still: `expanding: true`, `fix: 'adaptive'`,
       * `consistent: true`, `pinToFirstFixed: true`, and `fit: false` so the view does not jump.
       *
       * Three corrections after the defaults, each with its own reason:
       *
       *  1. **a non-adaptive fix implies `absoluteFixed`** — the caller named exactly which nodes hold
       *     still, so they hold still absolutely rather than relative to a drifting frame;
       *  2. **organic or sequential with an adaptive fix becomes `mode: 'adaptive'` with `fix: 'none'`** —
       *     those two layouts implement adaptivity themselves, so asking the *fixer* for it as well would
       *     apply it twice;
       *  3. **no packing asked for and tidying off means `packing: 'none'`** — tidying is what makes
       *     packing meaningful, so packing without it would shuffle components for nothing.
       *
       * `packing` also defaults differently for `'sequential'`: `'aligned'` rather than `'adaptive'`,
       * because a sequential layout already has an order to preserve.
       */
      function resolveLayout(withTop) {
        withTop.layout.animate = withTop.animate;
        withTop.layout.time = withTop.time;
        withTop.layout = applyDefaults(withTop.layout, {
          fit: withTop.fit,
          straighten: withTop.straighten,
          tidy: withTop.tidy,
          tightness: withTop.tightness,
        });
        const layoutOpts = applyDefaults(withTop.layout, {
          absoluteFixed: false,
          consistent: true,
          easing: 'cubic',
          expanding: true,
          fit: false,
          fix: 'adaptive',
          name: 'organic',
          packing: 'sequential' === withTop.layout.name ? 'aligned' : 'adaptive',
          pinToFirstFixed: true,
          tidy: true,
        });
        layoutOpts.fix = resolveFixMode(layoutOpts.fix);
        if ('adaptive' !== layoutOpts.fix) layoutOpts.absoluteFixed = true;
        if (('organic' === layoutOpts.name || 'sequential' === layoutOpts.name)
          && 'adaptive' === layoutOpts.fix) {
          layoutOpts.mode = 'adaptive';
          layoutOpts.fix = 'none';
        }
        if ((null === withTop.layout.packing || undefined === withTop.layout.packing)
          && false === layoutOpts.tidy) {
          layoutOpts.packing = 'none';
        }
        return layoutOptions(layoutOpts);
      }

      const resolved = applyDefaults(options || {}, {
        animate: true, time: 1000, layout: {}, arrange: {},
      });
      resolved.filter = resolveFilter(options || {}, resolved.time);
      // The filter's time is taken OUT of the budget, so filter-then-layout fits the caller's total.
      if (resolved.filter) resolved.time -= resolved.filter.time;
      resolved.layout = resolveLayout(resolved);
      resolved.arrange = resolveArrange(resolved);

      legacyEvents.trigger('prechange', 'expand');
      events.fire('prechange', { type: 'expand' });

      const incoming = toArray(unwrapItems(items));
      // Unanimated expands suppress drawing for the whole operation rather than drawing each stage.
      if (!resolved.animate) state.internalApi.allowDraw(false);

      // RECOVERED, signature 16: the artifact calls `r(false, [])` and `r(y.animate, [])`, where `r` is
      // the event bus and `[]` is spurious. See the note at the top.
      mergeAndSettle(
        incoming, filterRunner(false), filterRunner(resolved.animate), dispatchLayout, resolved,
      );
    }).finally(() => {
      // Unconditional, because the suppression above is unconditional on failure too.
      state.internalApi.allowDraw(true);
    });
  }

  /**
   * Starts an interactive link creation: the user drags the far end into place.
   *
   * Implemented by merging a **dummy node** at the source node's position and a link to it, then handing
   * that link's far end to the drag layer. So the half-drawn link is a real link in the model rather than
   * an overlay, which is why it looks and clips exactly like a finished one.
   *
   * Resolves with `null` if the drag produced nothing, or with the id of whatever link was actually
   * created. The listener compares against the reserved id: getting *that* id back means the drag ended
   * on empty space and only the placeholder survived, which counts as nothing.
   *
   * Refuses in three ways, and the difference matters. A **duplicate link id throws**, because it is a
   * programming error the caller must fix. A missing or non-node source, or a missing link id, resolves
   * with `null` — those are the ordinary outcomes of a user gesture starting in the wrong place.
   *
   * @param {string} sourceNodeId
   * @param {string} newLinkId reserved for the link the drag will create
   * @param {object} [options] reads `style`
   */
  function createLink(sourceNodeId, newLinkId, options) {
    return new Promise((resolve) => {
      const source = state.internalApi.getItem(sourceNodeId);
      if (state.internalApi.getItem(newLinkId)) {
        throw new Error(`LinkId (${newLinkId}) already exists and must be unique`);
      }
      if (!sourceNodeId || !source || 'node' !== source.type) {
        resolve(null);
        return;
      }
      if (!newLinkId) {
        resolve(null);
        return;
      }

      const linkId = idWithoutSuffix(newLinkId);
      const style = ('object' === typeof options && 'object' === typeof options.style)
        ? cloneDeep(options.style, cloneDeep.filterUnderscores, cloneDeep.dPropFilter)
        : {};

      /**
       * Resolves once the drag ends.
       *
       * Registered **before** the merge, so a synchronous drag-end cannot be missed. Unregisters itself,
       * or every subsequent link creation would resolve this promise too.
       */
      function onDragEnd({ type, id }) {
        if ('create-link' !== type) return;
        state.internalApi.removeItem(placeholderId);
        events.privateOff('drag-end', onDragEnd);
        resolve(id === linkId ? null : id);
      }
      events.privateOn('drag-end', onDragEnd);

      const placeholderId = `dummyEnd${Math.floor(1e7 * Math.random())}`;
      const placeholder = {
        type: 'node', du: true, id: placeholderId, x: source.x, y: source.y,
      };
      const viewX = state.view.worldToViewX(source.x);
      const viewY = state.view.worldToViewY(source.y);
      const link = mergeInto(style, {
        id: linkId, id1: sourceNodeId, id2: placeholderId, type: 'link', _du: true,
      });

      state.internalApi.merge([placeholder, link]);
      interactions.createNewLinkEndDragger(linkId, {
        x: viewX,
        y: viewY,
        dragging: { startX: viewX, startY: viewY, started: true },
      });
    });
  }

  return { mergeAndSettle, expand, createLink };
}
