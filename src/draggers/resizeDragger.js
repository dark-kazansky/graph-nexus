/**
 * Resizing a node or an open combo by dragging one of its handles, and choosing which dragger a pointer press starts.
 *
 * A resize handle is named by a compass direction — `nw`, `n`, `ne` and so on — which maps to the box edges it
 * moves. `HANDLE_EDGES` is that map, and each edge is written as an axis letter plus a corner digit: `x1` is the
 * left edge, `x2` the right, `y1` the top, `y2` the bottom. A corner handle therefore moves two edges and an edge
 * handle moves one, which is the whole of the geometry.
 *
 * The interesting behaviour is that the *anchor* moves as you drag. Dragging the left edge keeps the right edge
 * fixed and recentres the node between them, so the node grows leftwards rather than sliding. Holding the symmetry
 * modifier changes that: both edges move together and the centre stays put.
 *
 * Refactored from the minified bundle:
 *   lx -> HANDLE_EDGES      cx -> handleEdgesFor       ux -> resizeSubIdOf
 *   dx -> resizeDragger     fx -> linkIsPathRouted     hx -> chooseDraggerKind
 *   gx -> createDragger
 */

import { idWithoutSuffix } from '../chart/coreUtils.js';
import { panDragger } from './panDragger.js';
import { marqueeDragger } from './marqueeDragger.js';
import { nodeMoveDragger } from './nodeMoveDragger.js';
import { viewPanDragger } from '../input/viewPanDragger.js';
import { linkOffsetDragger } from './linkOffsetDragger.js';
import { createLinkDragger } from '../input/createLinkDragger.js';

/**
 * Which box edges each compass handle moves.
 *
 * `x1`/`x2` are the left and right edges, `y1`/`y2` the top and bottom. Corners list two, sides one.
 */
export const HANDLE_EDGES = {
  nw: ['x1', 'y1'],
  n: ['y1'],
  ne: ['x2', 'y1'],
  e: ['x2'],
  se: ['x2', 'y2'],
  s: ['y2'],
  sw: ['x1', 'y2'],
  w: ['x1'],
};

/**
 * The edges a resize sub-item moves, or an empty list if it is not a resize handle.
 *
 * The sub-id is of the form `<direction>-<something>`, so only the part before the first dash is the direction.
 */
export function handleEdgesFor(subItem) {
  if (!subItem.subId || subItem.type !== 'resize') return [];
  const direction = subItem.subId.split('-')[0];
  return HANDLE_EDGES[direction];
}

/** The sub-id of a resize handle, or null for anything else. */
export function resizeSubIdOf(subItem) {
  return subItem.subId && subItem.type === 'resize' ? subItem.subId : null;
}

/**
 * Whether a link's shape is dictated by its routing rather than by dragging.
 *
 * A link whose path is `horizontal` or `vertical` is routed by the layout, and one in a chart where link dragging is
 * switched off cannot be reshaped either. In both cases grabbing it should not start a link dragger.
 */
export function linkIsPathRouted(item, options) {
  if (!item || item.type !== 'link') return false;

  const draggingDisabled = options.drag && !options.drag.links;
  const routed = options.linkStyle
    && (options.linkStyle.path === 'horizontal' || options.linkStyle.path === 'vertical');

  return !!(draggingDisabled || routed);
}

/**
 * Decides what kind of drag a pointer press should begin.
 *
 * Returns a kind name, an item to drag, or null for "nothing". Only the primary button starts a drag at all.
 *
 * The order of the tests is the policy, and it is not arbitrary:
 *
 *   1. **Map mode** overrides everything: pressing empty space or an item pans the map, and pressing a chart
 *      background falls through to whatever the overlays want.
 *   2. **A resize handle** on a node beats the node itself, so grabbing a corner resizes rather than moves.
 *   3. **A link** yields a link dragger unless its path is routed — and a **self-link** yields nothing, since there
 *      is no meaningful offset to drag on a loop.
 *   4. **Hand mode** turns empty space and links into panning.
 *   5. Otherwise: a node moves, and empty space marquee-selects.
 *
 * @returns {string|object|null} a kind name, a link item, or null
 */
export function chooseDraggerKind(chart, id, item, subItem, button, inMapMode) {
  // Only the primary button drags.
  if (button !== 0) return null;

  const { controller, overlays } = chart;

  const node = item?.type === 'node' && item;
  const link = item?.type === 'link' && item;

  const options = controller.options();
  const handMode = options.handMode;

  if (inMapMode && handMode) {
    // Empty space or a real item pans the map; anything else is the overlays' business.
    return id === null || item ? 'map' : overlays.chooseDefaultDragger(id);
  }

  if (item && subItem.type === 'resize') return 'resize';

  if (link && !linkIsPathRouted(link, options)) {
    // A self-link has no draggable offset.
    return link.id1 === link.id2 ? null : 'link';
  }

  if (handMode && (id === null || link)) return 'pan';

  if (node) return 'node';

  if (id === null || link) return 'marquee';

  return overlays.chooseDefaultDragger(id);
}

/**
 * Builds the dragger for a pointer press, or null if the press starts nothing.
 *
 * Clears the transient layer before starting any of the view-level draggers, so a previous interaction's temporary
 * items do not linger under the new one. Note the resize and link draggers are built *before* that clear, since they
 * act on a real item rather than on the view.
 */
export function createDragger(chart, id, pointerProps, subItem, options, inMapMode) {
  const { model } = chart;

  const itemId = idWithoutSuffix(id);
  const item = itemId !== null ? model.getByID(itemId) : null;

  const node = item?.type === 'node' ? item : null;
  const link = item?.type === 'link' ? item : null;

  const kind = chooseDraggerKind(
    chart, id, item, subItem, pointerProps.button, !!inMapMode,
  );

  if (kind === 'map') return panDragger(chart, id, pointerProps);

  if (node && kind === 'resize') {
    return resizeDragger(chart, handleEdgesFor(subItem), pointerProps);
  }

  if (link) {
    if (kind === 'create-link') return createLinkDragger(chart, link, pointerProps);
    if (kind === 'link') return linkOffsetDragger(chart, link, pointerProps);
  }

  model.clearExtraItemsInTransientLayer();

  if (kind === 'pan') return viewPanDragger(chart, pointerProps, model.selection.clear);
  if (kind === 'node') return nodeMoveDragger(chart, pointerProps, options);
  if (kind === 'marquee') return marqueeDragger(chart, pointerProps);

  return null;
}

/**
 * A dragger that resizes a node or an open combo.
 *
 * **Where the size lives depends on what is being resized.** A plain node's size is `w`/`h` on the item; an open
 * combo's is `oc.w`/`oc.h`, because a combo has both a collapsed and an expanded size and only the expanded one is
 * being dragged. Every read and write below branches on that.
 *
 * **Two modifiers change the geometry.** The symmetry modifier (`consistentCtrl`, and always on for a combo) grows
 * the box equally in both directions about its centre, so the centre does not move. The aspect modifier (`shift`)
 * keeps the original width-to-height ratio, and afterwards the box is re-anchored so the fixed edges stay fixed
 * despite the ratio having changed the other dimension.
 *
 * **A circular node ignores both** and keeps width and height equal, since a circle has only one dimension.
 *
 * CORRUPTION FIXED (GAPS §2), two substituted literals in the same expression. The per-edge handler read:
 *
 * ```js
 * const o = "combo", i = "getGraphEngine";
 * ```
 *
 * Both are substituted literals from the decoder table — `"combo"` is `n[0]` and `"getGraphEngine"` is `n[1]`, where
 * `n` is the edge name being handled. So `o` is the **axis letter** and `i` the **corner digit**. This is confirmed
 * independently by the sibling function `F` (`edgeAnchorOf` here), which decodes the very same encoding explicitly
 * as `t[0]` and `"1" === t[1]`. Left as found, every edge would have been treated as the string `"combo"` and no
 * resize could work at all.
 *
 * Two further sites in the drag handler read `F("createLink")` and `F("arrange")` with `"createLink"` = `e[1]` and
 * `"arrange"` = `e[0]` — the second and first edges of the handle — and likewise `"arrange"[0]` for their axis
 * letters.
 *
 * @param {object} chart
 * @param {string[]} edges the edges this handle moves, e.g. `['x1', 'y1']`
 * @param {object} pointerProps
 */
export function resizeDragger(chart, edges, pointerProps) {
  const {
    events, legacyEvents, getView,
    model: { getNodeByID, setDirty, updateItemInWidgetsCache },
    controller: { combo, options },
  } = chart;

  const { id, dragging: { startX, startY, started }, modifierKeys } = pointerProps;
  const { combos } = options();

  let ended = false;
  let lastProps = pointerProps;

  const itemId = idWithoutSuffix(id);
  let item = getNodeByID(itemId);

  const isCircle = item.sh === 'circle';
  const isCombo = !!item._combo;

  // A combo is sized by its open record; a plain node by its own w/h.
  const width = isCombo ? (item.oc.w ?? 0) : (item.w ?? 0);
  const height = isCombo ? (item.oc.h ?? 0) : (item.h ?? 0);

  const halfWidth = width / 2;
  const halfHeight = height / 2;

  /** The box as it was when the drag began. Every edge is measured against this, not against the live item. */
  const start = {
    x: item.x,
    y: item.y,
    w: width,
    h: height,
    x1: item.x - halfWidth,
    y1: item.y - halfHeight,
    x2: item.x + halfWidth,
    y2: item.y + halfHeight,
    ratioH: height / width,
    ratioW: width / height,
  };

  let keepAspect = modifierKeys.shift;
  // A combo always resizes symmetrically about its centre.
  let symmetric = modifierKeys.consistentCtrl || isCombo;

  if (legacyEvents.trigger('dragstart', 'resize', itemId, startX, startY, null)) return null;

  /* Each of these moves one edge to a new coordinate, holding the opposite edge, and recentres the item
   * between the two. They return the resulting extent. */

  const moveLeftEdge = (to) => {
    const fixed = start.x + halfWidth;
    item.x = (to + fixed) / 2;
    return fixed - to;
  };
  const moveRightEdge = (to) => {
    const fixed = start.x - halfWidth;
    item.x = (fixed + to) / 2;
    return to - fixed;
  };
  const moveTopEdge = (to) => {
    const fixed = start.y + halfHeight;
    item.y = (to + fixed) / 2;
    return fixed - to;
  };
  const moveBottomEdge = (to) => {
    const fixed = start.y - halfHeight;
    item.y = (fixed + to) / 2;
    return to - fixed;
  };

  /**
   * The coordinate an edge is anchored to, and which way its dimension grows from there.
   *
   * `x1` anchors to the *right* edge and grows negatively; `x2` anchors to the left and grows positively. This is
   * the explicit spelling of the encoding that the corruption obscured elsewhere.
   */
  const edgeAnchorOf = (edge) => {
    const axis = edge[0];
    const isFarSide = edge[1] === '1';
    return {
      position: start[`${axis}${isFarSide ? '2' : '1'}`],
      direction: isFarSide ? -1 : 1,
    };
  };

  /** Writes a new extent along one axis, honouring shape and modifiers. */
  const applyExtent = (axis, extent) => {
    const dimension = axis === 'x' ? 'w' : 'h';
    const other = dimension === 'w' ? 'h' : 'w';
    const ratio = axis === 'x' ? start.ratioH : start.ratioW;

    if (isCombo) {
      // A circular combo has one dimension, so both follow.
      if (combos?.shape === 'circle') item.oc[other] = extent;
      item.oc[dimension] = extent;
      return;
    }

    if (isCircle) {
      item.w = extent;
      item.h = extent;
      return;
    }

    item[dimension] = extent;
    if (keepAspect) item[other] = extent * ratio;
  };

  /** Handles one edge of the grabbed handle, for a pointer at (worldX, worldY). */
  const dragEdge = (worldX, worldY, edge) => {
    const axis = edge[0];
    const cornerDigit = edge[1];

    const extentFor = (to, from) => {
      // Symmetric: the centre holds and the box grows both ways, so twice the distance.
      if (symmetric) return 2 * Math.abs(to - from);
      // Corner digit 1 is the near edge (left/top), 2 the far edge (right/bottom), and each
      // moves the edge it names while holding the opposite one.
      if (cornerDigit === '1') return axis === 'x' ? moveLeftEdge(to) : moveTopEdge(to);
      return axis === 'x' ? moveRightEdge(to) : moveBottomEdge(to);
    };

    const extent = axis === 'x'
      ? extentFor(worldX, start.x)
      : extentFor(worldY, start.y);

    applyExtent(axis, extent);
    setDirty(itemId);
  };

  return {
    type: 'resize',
    rebuild: 2,
    scrollable: true,
    setLastProps: (props) => { lastProps = props; },
    getLastProps: () => lastProps,
    getCursor: () => 'move',

    dragMove(props) {
      const { x, y, modifierKeys: { consistentCtrl, shift } } = props;
      if (!started) return;

      const view = getView();
      const worldX = view.viewToWorldX(x);
      const worldY = view.viewToWorldY(y);

      keepAspect = shift;
      symmetric = consistentCtrl || isCombo;

      edges.forEach(edge => dragEdge(worldX, worldY, edge));

      // Keeping the aspect ratio changes the dimension the pointer is not driving, so the box has to be
      // re-anchored afterwards or the fixed edges would drift.
      if (keepAspect && !symmetric) {
        const halfW = item.w / 2;
        const halfH = item.h / 2;

        if (edges.length === 2) {
          const second = edgeAnchorOf(edges[1]);
          if (edges[1][0] === 'x') item.x = second.position + halfW * second.direction;
          else item.y = second.position + halfH * second.direction;
        }

        const first = edgeAnchorOf(edges[0]);
        if (edges[0][0] === 'x') item.x = first.position + halfW * first.direction;
        else item.y = first.position + halfH * first.direction;
      }

      // Dragging an edge past its opposite gives a negative extent; a combo keeps it, a node does not.
      if (!isCombo) {
        item.w = Math.abs(item.w);
        item.h = Math.abs(item.h);
      }

      updateItemInWidgetsCache(item);
    },

    endDrag(cancelled) {
      if (ended) return;
      ended = true;

      getView().cancelScroll();
      item = getNodeByID(itemId);

      const { x: endX, y: endY } = lastProps;

      /** The size reached by the drag, kept aside while the item is put back to its starting box. */
      const dragged = {
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        oc: { w: item.oc?.w ?? 0, h: item.oc?.h ?? 0 },
      };

      // Restore the original box first, so a refused or cancelled drag leaves nothing behind.
      if (isCombo) {
        item.oc.w = start.w;
        item.oc.h = start.h;
      } else {
        item.w = start.w;
        item.h = start.h;
      }
      item.x = start.x;
      item.y = start.y;

      const refused = legacyEvents.trigger('dragend', 'resize', itemId, endX, endY);

      if (refused || cancelled) {
        setDirty(itemId);
      } else {
        legacyEvents.trigger('prechange', 'resize');
        if (started) {
          events.fire('prechange', { type: 'resize' });

          // Accepted, so put the dragged size back.
          if (isCombo) {
            item.oc.w = dragged.oc.w;
            item.oc.h = dragged.oc.h;
          } else {
            item.w = dragged.w;
            item.h = dragged.h;
          }
          item.x = dragged.x;
          item.y = dragged.y;

          combo.internalUse.afterComboResize(itemId);
        }
      }

      legacyEvents.trigger('dragcomplete', 'resize', itemId, endX, endY);
      updateItemInWidgetsCache(item);
    },
  };
}
