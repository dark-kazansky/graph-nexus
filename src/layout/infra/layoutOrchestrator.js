/**
 * Running a layout and getting its result onto the chart, with or without animation.
 *
 * The layout itself is asynchronous, so this sits between the dispatcher and the view: it extracts the structure to
 * lay out, starts the layout, and when the result arrives either animates the nodes to their new positions or applies
 * them immediately. It also decides what the view should end up looking at.
 *
 * **Why the last result is remembered.** A second layout started before the first has finished passes the previous
 * result as `overrides`, so the new layout begins from where the last one was heading rather than from where the
 * nodes currently happen to be mid-animation. Without that, rapid re-layouts would fight each other.
 *
 * Refactored from the minified bundle: `Ux` -> `createLayoutOrchestrator`.
 */

import { applyDefaults, callSync, delay, forEachValue } from '../../chart/coreUtils.js';
import { translateBox, unionBoxList } from '../../geometry/geometry.js';
import { boundsOfNodes, createNodeMetrics, nodeBoxAt } from '../../layout-core/nodeMetrics.js';
import { createLayoutDispatcher } from './layoutDispatcher.js';
import { defaultEase, linearEase } from '../../core/bezierEasing.js';

/** Animation duration when the caller does not choose one. */
const DEFAULT_ANIMATION_MS = 700;

/**
 * @param {object} events the modern event bus; also carries `privateFire`
 * @param {object} legacyEvents
 * @param {{push: Function}} animationRunner
 * @param {object} model
 * @param {Function} makeFitAnimation `(animate, duration, bounds, onDone, easing)`
 * @param {Function} onPositionsApplied called after positions are written without animation
 */
export function createLayoutOrchestrator(
  events, legacyEvents, animationRunner, model, makeFitAnimation, onPositionsApplied,
) {
  let dispatcher = createLayoutDispatcher(events, legacyEvents);

  /** Set once destroyed, so a result arriving afterwards is discarded. */
  let destroyed = false;

  const pushAnimation = animationRunner.push;

  /** The most recent layout result, used to seed the next layout. Cleared once consumed. */
  let lastResult;

  /** True between starting a layout and its result arriving. */
  let layingOut = false;

  function destroy() {
    destroyed = true;
    dispatcher = null;
  }

  /** Extracts the graph structure to lay out, seeded from the previous result if there is one. */
  function extractStructure(options) {
    const withDefaults = applyDefaults(options, {
      fixed: [],
      overrides: lastResult?.vertices,
    });

    return dispatcher.extractStructure(
      model.getNodes(), model.getLinks(), model.graph, withDefaults, undefined, 'toplevel',
    );
  }

  /** Writes link offsets from a layout result back onto the model. */
  function applyLinkOffsets(offsets) {
    forEachValue(model.getLinks(), (link, id) => {
      if (offsets[id]) model.setLinkOffset(id, offsets[id].off);
    });
  }

  /**
   * Applies link changes after a layout.
   *
   * `resetAllConnectionOffsets` first when straightening, so previously bowed links do not keep their curvature.
   * The aggregate reprocessing is fired unconditionally, because a layout can change which links are grouped even
   * when no offset moved.
   */
  function updateEdges(offsets, straighten) {
    if (straighten) model.resetAllConnectionOffsets();
    if (offsets) applyLinkOffsets(offsets);
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
  }

  /**
   * The bounds a node will occupy once the layout result is applied.
   *
   * A node inside a collapsed combo has no position of its own in the result, so the **first visible ancestor** is
   * used instead, offset by how far the node sits from whichever ancestor the result does contain.
   *
   * Detail level 2 — the full extent including labels — because this feeds view fitting, and fitting to geometry the
   * user cannot see would leave the labels cropped.
   *
   * PRESERVED DEVIATION (GAPS §5). The first statement, `positions[id] && nodeBoxAt(positions[id], metrics.box)`,
   * computes a box and **discards it**. Plausibly priming a size cache, since `nodeBoxAt` is memoised downstream, but
   * nothing here uses the value. Kept because removing it would change cache warming in a way I cannot verify.
   */
  function boundsAfterLayout(id, positions, metrics) {
    if (positions[id]) nodeBoxAt(positions[id], metrics.box);

    const visible = model.firstVisibleItemInAncestry(id);

    // Prefer the visible item itself if the layout placed it; otherwise its top-level parent.
    const reference = positions[visible.id]
      ? visible
      : model.getNodeByID(model.topParentId(id));

    const x = positions[reference.id].x + (visible.x - reference.x);
    const y = positions[reference.id].y + (visible.y - reference.y);

    const box = metrics.box(visible.id, 2);
    return box ? translateBox(box, x, y) : null;
  }

  /**
   * Puts a finished layout onto the chart.
   *
   * With no result or no options there is nothing to apply, so the completion callback runs immediately — that is the
   * path a cancelled or empty layout takes.
   *
   * **What the view fits to** is decided here rather than by the caller. An explicit `fit` array names nodes, and
   * their post-layout bounds are unioned; anything else fits the whole result. Named nodes that are not nodes, or
   * whose bounds cannot be computed, are skipped rather than treated as the origin.
   *
   * Animated and immediate differ in more than timing. Animated pushes a node animator and then *either* a fit
   * animation or a plain delay, so the completion callback fires when the motion ends either way. Immediate writes
   * the positions, notifies, and then fits without animation.
   *
   * @param {Function} makeDelayAnimation `(duration, onDone)`
   * @param {Function} onDone
   * @param {{vertices: Object, updatedEdges: Object}} result
   * @param {object} options
   */
  function applyResult(makeDelayAnimation, onDone, result, options) {
    if (!result || !options) {
      onDone();
      return;
    }

    const duration = Math.max(0, options.time || DEFAULT_ANIMATION_MS);
    const easing = options.easing === 'linear' ? linearEase : defaultEase;

    updateEdges(result.updatedEdges, options.straighten);

    const metrics = createNodeMetrics(model.getNodeWidgetsCache(), model.getNodes());

    let fitBounds = null;

    if (Array.isArray(options.fit)) {
      const boxes = [];
      options.fit.forEach((id) => {
        const item = model.getByID(id);
        if (item?.type !== 'node') return;
        const box = boundsAfterLayout(id, result.vertices, metrics);
        if (box) boxes.push(box);
      });
      fitBounds = unionBoxList(boxes);
    }

    // No named subset, or none of it was usable: fit everything.
    if (!fitBounds) fitBounds = boundsOfNodes(result.vertices, metrics.box);

    if (options.animate) {
      pushAnimation(model.makeNodePositionAnimator(result.vertices, duration, easing));

      // Either way something must run for `duration` so the completion lands when motion ends.
      if (options.fit) {
        pushAnimation(makeFitAnimation(true, duration, fitBounds, onDone, easing));
      } else {
        pushAnimation(makeDelayAnimation(duration, onDone));
      }
      return;
    }

    model.applyNodePositions(result.vertices);
    onPositionsApplied();

    if (options.fit) makeFitAnimation(false, duration, fitBounds, onDone);
    else onDone();
  }

  /**
   * Builds the completion handler the dispatcher calls.
   *
   * The result is applied from a **deferred callback** rather than inline, so a layout that finishes synchronously
   * still returns to the caller before the chart is rearranged.
   *
   * `lastResult` is cleared only if it is still the result this handler owns — a newer layout may have replaced it
   * while the animation ran, and clearing that would lose the newer seed.
   */
  function makeCompletionHandler(makeDelayAnimation, onComplete) {
    return (result, options) => {
      layingOut = false;
      lastResult = result;

      const finish = () => {
        if (lastResult === result) lastResult = undefined;
        callSync(onComplete);
      };

      delay(() => {
        if (destroyed) return;
        applyResult(makeDelayAnimation, finish, result, options);
      });
    };
  }

  /** Runs a named layout. */
  function layout(name, options, makeDelayAnimation, onComplete) {
    layingOut = true;

    const settings = options || {};
    const structure = extractStructure(settings);
    const metrics = createNodeMetrics(
      model.getNodeWidgetsCache(), model.getNodes(), settings.tightness,
    );

    dispatcher.layout(
      name, structure, model.graph, metrics, settings,
      makeCompletionHandler(makeDelayAnimation, onComplete),
    );
  }

  /** Arranges items into a shape, rather than laying out the whole graph. */
  function arrange(items, shape, options, makeDelayAnimation, onComplete) {
    const structure = extractStructure(options);
    const metrics = createNodeMetrics(
      model.getNodeWidgetsCache(), model.getNodes(), options.tightness,
    );

    dispatcher.arrange(
      items, events, legacyEvents, shape, structure, options, metrics,
      makeCompletionHandler(makeDelayAnimation, onComplete),
    );
  }

  return {
    arrange,
    destroy,
    /**
     * LOST DECLARATION (GAPS §1). The artifact returns `isLayingOut: y`, and `y` is declared nowhere. Reconstructed
     * as a reader of the in-progress flag: that flag is set true when a layout starts and false when its result
     * arrives, and is **otherwise never read** — so it exists only to be reported, and this is the only thing that
     * could report it. Higher confidence than most lost declarations for that reason.
     */
    isLayingOut: () => layingOut,
    layout,
    updateEdges,
  };
}
