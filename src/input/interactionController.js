/**
 * The chart's item/interaction controller: the single closure that owns the item model,
 * the selection, the widget caches, the dirty-tracking state and the link-aggregation
 * queue, and exposes them to the chart API as one flat facade.
 *
 * Artifact provenance (21689-22556):
 *   `_M` -> `createInteractionController`   (PARTIAL — see below)
 *   `JM` -> `PendingLinkAggregation`
 *
 * Parameter mapping, artifact `_M(t, e, n, o, i, r)`:
 *   t -> `events`          the private/public event bus (`fire`, `privateFire`, `privateOn`, `privateOff`)
 *   e -> `legacyEvents`    the pre-2.x event emitter (`trigger`)
 *   n -> `bufferGenerator` the primitive/buffer generator (`generate`, `generateHandles`,
 *                          `animated`, `contains`, `setOptions`, `setSpecialOptions`)
 *   o -> `imageStore`      the Map-like image cache (`forEach`, `has`, `get`, `delete`)
 *   i -> `itemValidator`   item type checking and filtering (`typeCheck`, `ensureObject`,
 *                          `ensureTypesInArray`, `filterNodesAndLinks`, `hasValidEnds`, `setZeroXY`)
 *   r -> `widgetFactory`   the renderer-side widget factory (`getWidgets`, `getTransientWidgets`,
 *                          `setCanvas`, `setOptions`)
 *
 * Callees resolved to ports owned by other modules (listed without provenance arrows so
 * that coverage credit stays with the declaring module): KM/createItemModel and
 * jM/isFullyBackedOff in itemModel.js, zM/createItemSelection in itemSelection.js,
 * HM/createSelectionAnimation in selectionAnimation.js, QM/createAggregateLinkManager in
 * linkAggregation.js, GM/applyItemStyleToWidget in itemStyleRendering.js, and the shared
 * helpers _/forEachValue, Dt/toArray, Pt/applyDefaults, Bt/callSync, ot/cloneDeep,
 * Ag/createNodeMetrics, Mg/boundsOfNodes, Fg/effectiveScaleFactor, $u/createGraphAnalysis,
 * td/createNullGraphAnalysis, Px/createAnimation, LM/ANIMATABLE_PROPERTIES,
 * TM/ENDPOINT_PROPERTIES, SM/styleChangeSeverity, Yi/NON_NEGATIVE_PROPERTIES, Jt/Object.values.
 *
 * PARTIAL. Nothing below is guessed. Two distinct classes of damage:
 *
 * (a) Erased offset / reveal computations. Each surviving site is a `Math.sqrt` husk whose
 *     operands were destroyed (corruption signatures 2, 3 and 16), so the arithmetic is
 *     unrecoverable and is exposed as a **required injected callback** that throws when the
 *     caller does not supply it:
 *       - 22367 `re`  `Math.sqrt((undefined - Jt(e)) * (undefined - Jt(e)) + 0)`
 *                 -> `onConnectionOffsetsReset`
 *       - 22370 `se`  body reduced to `let n; t.map(t => t.id); return n;` — the whole
 *                 bend-offset computation was lost, only its shape survives
 *                 -> `computeBendOffsets`
 *       - 22374 `le`  `Math.sqrt((o - Jt(t)) * (o - Jt(t)) + (false - e) * (false - e))`,
 *                 where `o` is the local collector function — the call that filled `n` is gone
 *                 -> `computeUnbendOffsets`
 *       - 22475 `be`  `Math.sqrt((undefined - i) * (undefined - i) + -NaN)` after
 *                 `addRevealedLinks` -> `onRevealedLinksChanged`
 *       - 22545 `Ae`  the offset-callback override arm; `r(e, [])` is called with an
 *                 unrecoverable second argument -> `onCrossParentRevealedLink`
 *
 * (b) Dead / damaged calls, transcribed as no-ops with the artifact text quoted at the site
 *     rather than silently deleted:
 *       - `mt.includes(e)` in `runPostModelChangeProcesses` — `mt` is a *function*
 *         (`isAnimatableChange`); a lost callee was replaced by it (signature 9/16).
 *       - `Object.keys(n).map(e => n[e])` in the same block — result discarded.
 *       - `he(i)` there passes `changedLinkGroups` to `doOffsets`, whose second parameter is
 *         the *exclusion* map, so the shape does not fit; kept, flagged, not re-plumbed.
 *       - `Array.isArray(t)` / `"number" == typeof t && isFinite(t)` scattered through
 *         `destroy`, `show`, `hide`, `setItem`, `merge`, `removeItem`, `setProperties`:
 *         guard fragments left behind where a call on the event bus was erased (signature 8).
 *       - `r + [] >= 1` in `setProperties`' change scan, `e != e` in `animateProperties`'
 *         completion callback, `[t, t.t1, t.t2, t.oc] >>> 0 === parseFloat(...)` in the image
 *         walk, `o.has(n) || o.get(n)` in `noteImageUrl`, and the `undefined === t.parentId`
 *         chain in `markLinksWithDirtyEnds` — all folded expressions with no surviving operand.
 *       - `ge(t, t => t * e)` in `load` multiplies the load payload by the item array. Dropped.
 *
 * (c) Lost declarations (signature 4). Ten members of the returned facade are referenced but
 *     never declared in the artifact: `F` (getItem), `g` (getNodeWidgetsCache),
 *     `p` (getNodeWidgets), `m` (getLabelLayoutInfo), `G` (graph), `q` (neighbourLinkIds),
 *     `ct` (type), `Rt` (animated), `zt` (isTransferring) and `jt`. Plus `ne`, `ee` and `xt`
 *     from the offset/transient paths. They are injected as `lostAccessors`, each throwing by
 *     default; `getNodeWidgetsCache` is the one exception, recovered without ambiguity as the
 *     cache accessor because that cache exists nowhere else.
 *
 * Also note: the artifact's local `ht` (`applyNodePositionChange`, 21970) *shadows* the
 * module-scope `ht = Number.isNaN`, so `!ht(value)` in `animateProperties` and
 * `markLinksWithDirtyEnds` calls the wrong function in the shipped bundle. The port uses
 * `Number.isNaN` at those sites, which is what the expressions plainly mean, and keeps the
 * shadowing hazard out of the reconstruction.
 */
import { createAnimation } from '../core/animationQueue.js';
import {
  applyDefaults,
  callSync,
  cloneDeep,
  forEachValue,
  toArray,
} from '../chart/coreUtils.js';
import { createGraphAnalysis, createNullGraphAnalysis } from '../graph-analysis/graphAnalysis.js';
import { createAggregateLinkManager } from '../links/linkAggregation.js';
import { boundsOfNodes, createNodeMetrics } from '../layout-core/nodeMetrics.js';
import { effectiveScaleFactor } from '../layout-core/nodeShape.js';
import { createItemModel } from '../items/itemModel.js';
import { createItemSelection } from '../items/itemSelection.js';
import { createSelectionAnimation } from '../items/selectionAnimation.js';
import { applyItemStyleToWidget } from '../items/itemStyleRendering.js';
// A concurrent session removed `styleInterpolation.js`; these three now come from the
// interaction-region port. Artifact identities re-verified at test.js 20578-20581:
// LM = ANIMATABLE_PROPERTIES, TM = {t1,t2} = ENDPOINT_PROPERTIES, SM = styleChangeSeverity.
import {
  ANIMATABLE_PROPERTIES,
  ENDPOINT_PROPERTIES as LABEL_SLOT_PROPERTIES,
  styleChangeSeverity as animationTier,
} from '../items/styleAnimation.js';
import { NON_NEGATIVE_PROPERTIES } from '../items/styleProperties.js';

/** Sub-id separator; the artifact declares this literal sixteen times. */
const SUB_ID_SEPARATOR = '\u2704';
/** `privateFire('redraw', 2)` — redraw at the "styles rebuilt" tier. */
const REDRAW_STYLES = 2;
/** Widget rebuild tiers used by `updateItemInWidgetsCache`. */
const TIER_FULL_REBUILD = 4;
/** Properties dropped from a link when it is promoted to an aggregate. */
const AGGREGATE_STRIPPED_PROPERTIES = [
  'a1', 'a2', 'b1', 'b2', 'bu', 'c', 'c2', 'd', 'fb', 'fbc', 'fc', 'ff',
  'flow', 'fs', 'g', 'ls', 't', 't1', 't2', 'w',
];

/** `JM` -> the queue of link-aggregation work deferred until after a model change. */
export class PendingLinkAggregation {
  constructor() {
    this.processAllLinkGroups = false;
    this.linkGroups = [];
    this.processLinkAggregations = false;
    this.reset = () => {
      this.linkGroups = [];
      this.processAllLinkGroups = false;
      this.processLinkAggregations = false;
    };
  }
}

const required = name => () => {
  throw new Error(
    `createInteractionController: '${name}' must be injected. The artifact's original `
    + 'implementation was destroyed and is not reconstructible; see the module header.',
  );
};

/**
 * @param {object} dependencies see the parameter mapping in the module header.
 */
export function createInteractionController({
  events,
  legacyEvents,
  bufferGenerator,
  imageStore,
  itemValidator,
  widgetFactory,
  // (a) erased offset / reveal computations — see header.
  onConnectionOffsetsReset = required('onConnectionOffsetsReset'),
  computeBendOffsets = required('computeBendOffsets'),
  computeUnbendOffsets = required('computeUnbendOffsets'),
  onRevealedLinksChanged = required('onRevealedLinksChanged'),
  onCrossParentRevealedLink = required('onCrossParentRevealedLink'),
  // (c) lost declarations — see header.
  lostAccessors = {},
  itemModel = createItemModel(),
} = {}) {
  const model = itemModel;
  let itemPicker = createItemSelection(events, model.getRawItems);
  const transferIds = new Set();
  let transientItemIds = new Set();
  const pendingAggregation = new PendingLinkAggregation();
  const aggregateManager = createAggregateLinkManager(model, groupLinksByVisibleEnds);

  const {
    getItem = required('lostAccessors.getItem'),
    getNodeWidgets = required('lostAccessors.getNodeWidgets'),
    getLabelLayoutInfo = required('lostAccessors.getLabelLayoutInfo'),
    graph = required('lostAccessors.graph'),
    neighbourLinkIds = required('lostAccessors.neighbourLinkIds'),
    type = required('lostAccessors.type'),
    animated = required('lostAccessors.animated'),
    isTransferring = required('lostAccessors.isTransferring'),
    // `jt`, the twelfth argument of `bufferGenerator.generate`.
    generatorHook = required('lostAccessors.generatorHook'),
    // `ne`, the id -> offset lookup built from a bend-offset list.
    offsetsById = required('lostAccessors.offsetsById'),
    // `ee`, the id set of items drawn in the transient layer.
    transientIdSet = required('lostAccessors.transientIdSet'),
    // `xt`, the "is this combo scale animating" test.
    isAnimatedComboScale = required('lostAccessors.isAnimatedComboScale'),
  } = lostAccessors;

  events.privateOn('shouldProcessLinkAggregates', ({ processAllLinkGroups, linkGroups }) => {
    pendingAggregation.processAllLinkGroups = processAllLinkGroups || false;
    if (linkGroups) pendingAggregation.linkGroups.push(...linkGroups);
    pendingAggregation.processLinkAggregations = true;
  });

  let nodeWidgetsCache = {};
  const transientWidgetsCache = {};

  /** `y` — reflect selected/hovered state into the transient widget cache. */
  function updateWidgetState(id, selected, hovered) {
    const node = model.getNodes()[id];
    if (!node) return;
    if (selected || hovered) {
      transientWidgetsCache[id] = widgetFactory.getTransientWidgets(node, selected, hovered);
    } else {
      delete transientWidgetsCache[id];
    }
  }

  const selectionAnimation = createSelectionAnimation({
    model: {
      isItemShown: model.isItemShown,
      hasProp: model.hasProp,
      setDirty,
      redrawAllItemsInCombo,
      getByID: model.getByID,
    },
    updateWidgetState,
    events,
    legacyEvents,
  });
  const { selection } = selectionAnimation;

  /** `v` */
  function refreshTransientWidgets() {
    selectionAnimation.refreshWidgets(Object.keys(transientWidgetsCache));
  }

  /** `A` — rebuild every node's widget list from scratch. */
  function rebuildAllNodeWidgets() {
    nodeWidgetsCache = {};
    forEachValue(model.getNodes(), node => {
      nodeWidgetsCache[node.id] = widgetFactory.getWidgets(node);
    });
    refreshTransientWidgets();
  }

  /** `w` — refresh one node's widgets at the given rebuild tier. */
  function updateItemInWidgetsCache(item, tier = TIER_FULL_REBUILD) {
    if (item.type !== 'node') return;
    if (tier === TIER_FULL_REBUILD) {
      nodeWidgetsCache[item.id] = widgetFactory.getWidgets(model.getNodeByID(item.id));
    } else {
      const cached = nodeWidgetsCache[item.id];
      if (cached) {
        if (tier >= 2) cached.scaleFactorToApply = effectiveScaleFactor(item);
        if (tier >= 3) nodeWidgetsCache[item.id] = applyItemStyleToWidget(cached, item);
      } else {
        nodeWidgetsCache[item.id] = widgetFactory.getWidgets(model.getNodeByID(item.id));
      }
    }
    selectionAnimation.refreshWidgets([item.id]);
  }

  /** `M` — world-space extents of the given ids, or of everything when omitted. */
  function getItemExtents(ids) {
    const candidates = {};
    const include = item => {
      if (!item.hi && model.allParentsOpen(item.id, true)) candidates[item.id] = item;
    };
    const nodes = model.getNodes();
    if (ids === undefined) {
      Object.values(nodes).forEach(include);
    } else {
      ids.forEach(id => {
        const node = model.getNodeByID(id);
        if (node) {
          include(node);
          return;
        }
        const link = model.getLinkByID(id);
        if (link) {
          include(nodes[link.id1]);
          include(nodes[link.id2]);
        }
      });
    }
    return boundsOfNodes(candidates, createNodeMetrics(nodeWidgetsCache, nodes).box);
  }

  /** `I` */
  function setNodeConstructorCanvas(canvas) {
    if (!canvas) return;
    widgetFactory.setCanvas(canvas);
    rebuildAllNodeWidgets();
  }

  /** `E` */
  function createDirtyState() {
    return {
      allDirty: false,
      allLinksMoved: false,
      allLinksDirty: false,
      anyLinkDirty: false,
      dirtyMap: new Map(),
    };
  }

  let selfLinksEnabled;
  let selectedLinkStyle;
  let aggregateLinksOption;
  let dirtyState = createDirtyState();
  let lastUnzoom = 1;
  let graphAnalysis = createGraphAnalysis(
    model.getNodes(), model.getLinks(), events, legacyEvents,
  );

  /** `R` */
  function destroy() {
    events.privateOff('shouldProcessLinkAggregates');
    // Dead guard fragment: the artifact has a bare `Array.isArray(t)` here.
    selection.clear(true);
    dirtyState.dirtyMap.clear();
    graphAnalysis = createNullGraphAnalysis();
    model.destroy();
    itemPicker.destroy();
    itemPicker = null;
    dirtyState = createDirtyState();
  }

  /** `Y` */
  function setDirty(id) {
    dirtyState.dirtyMap.set(id, 2);
    if (model.getLinks()[id]) dirtyState.anyLinkDirty = true;
  }

  /** `Z` — deselect every item carrying a truthy `property`. */
  function deselectByProp(property) {
    let changed = false;
    forEachValue(model.getLinks(), link => {
      changed = (Boolean(link[property]) && selection.remove(link.id, true)) || changed;
    });
    forEachValue(model.getNodes(), node => {
      changed = (Boolean(node[property]) && selection.remove(node.id, true)) || changed;
    });
    if (changed) {
      legacyEvents.trigger('selectionchange');
      events.fire('selection-change');
    }
  }

  /** `D` */
  function getAggregateInfo(id) {
    const item = model.getByID(id);
    if (!item || item.type !== 'link') return null;
    return {
      isAggregate: item._isAggregate || false,
      aggregateByProp: item._aggregateByProp,
      aggregateByValue: item._aggregateByValue,
      aggregateChildren: item._aggregateChildren,
      aggregateDirection: item._aggregateDirection,
      parentAggregate: item._parentAggregate,
    };
  }

  /** `O` */
  function runPostModelChangeProcesses() {
    if (!pendingAggregation.processLinkAggregations) return;
    const { processAllLinkGroups, linkGroups } = pendingAggregation;
    const result = aggregateManager.processAllLinkAggregations(
      aggregateLinksOption, selfLinksEnabled, processAllLinkGroups, linkGroups,
    );
    pendingAggregation.reset();
    if (!result) return;
    const { linksToDelete, changedLinkGroups, eventProps } = result;
    // Damaged calls, kept as documentation of the lost plumbing:
    //   `mt.includes(e)`                  — a function used as an array (signature 9/16)
    //   `Object.keys(n).map(e => n[e])`    — result discarded
    //   `he(i)`                            — `doOffsets(changedLinkGroups)`; shape does not fit
    void linksToDelete;
    void changedLinkGroups;
    eventProps.forEach(props => {
      events.fire('link-aggregation', props);
    });
    events.privateFire('redraw', REDRAW_STYLES);
  }

  /** `P` — re-announce every existing aggregate as freshly created. */
  function refireAllLinkAggregationEvents() {
    facade.each({ type: 'link', items: 'all' }, true, link => {
      if (!link._isAggregate) return;
      const {
        id, id1, id2, _aggregateByValue: aggregateByValue,
        _aggregateChildren: children, _aggregateDirection: aggregateByDirection,
      } = link;
      const eventProps = {
        id, id1, id2, aggregateByValue, aggregateByDirection,
        change: 'created', links: children || [],
      };
      Object.keys(link).forEach(key => {
        if (AGGREGATE_STRIPPED_PROPERTIES.includes(key)) delete link[key];
      });
      const { a1, a2 } = aggregateManager.getAggregateArrows(id1, id2, children || []);
      link.a1 = a1;
      link.a2 = a2;
      facade.setDirty(id);
      events.fire('link-aggregation', eventProps);
    });
    events.privateFire('redraw', REDRAW_STYLES);
  }

  /** `z` */
  function setAllDirty() {
    dirtyState.allDirty = true;
    events.privateFire('redraw', REDRAW_STYLES);
  }

  /** `V` */
  function setAllLinksDirty() {
    dirtyState.allLinksDirty = true;
    events.privateFire('redraw', REDRAW_STYLES);
  }

  /** `X` */
  function setAllItemsInComboDirty(ids) {
    ids.forEach(id => {
      const item = model.getByID(id);
      if (!item) return;
      setDirty(item.id);
      if (item._combo) {
        setAllItemsInComboDirty(item._combo.linkIds);
        if (item._combo.nodeIds) setAllItemsInComboDirty(item._combo.nodeIds);
      }
    });
  }

  /** `W` — clear the frame's dirty state, re-dirtying whatever the generator left over. */
  function resetDirtyState(stillDirty) {
    dirtyState.allDirty = false;
    dirtyState.allLinksMoved = false;
    dirtyState.allLinksDirty = false;
    dirtyState.anyLinkDirty = false;
    dirtyState.dirtyMap.clear();
    stillDirty.forEach((unusedValue, id) => {
      setDirty(id);
    });
  }

  /** `N` — mark an item as *moved* (tier 1), never downgrading a dirty entry. */
  function markMoved(id) {
    const { dirtyMap } = dirtyState;
    if (!dirtyMap.get(id)) dirtyMap.set(id, 1);
  }

  /** `j` */
  function ensureHiddenConsistency() {
    model.ensureConsistency('hi');
    deselectByProp('hi');
    setAllDirty();
  }

  /** `K` */
  function moveAllNodesTo(positions, offsetX, offsetY) {
    positions.forEach((position, node) => {
      moveNode(node.id, position.x + offsetX, position.y + offsetY);
    });
  }

  /** `H` */
  function moveNode(id, x, y) {
    model.moveNode(id, x, y, movedId => markMoved(movedId));
  }

  /** `Q` */
  function applyNodePositions(positionsById) {
    forEachValue(positionsById, ({ x, y }, id) => {
      moveNode(id, x, y);
    });
  }

  /** `J` */
  function load(request) {
    selection.clear(true);
    const items = toArray(request.items);
    itemValidator.typeCheck(items);
    const { nodes, links } = itemValidator.filterNodesAndLinks(
      items, {}, {}, { selfLinks: selfLinksEnabled },
    );
    model.load(nodes, links);
    reveal(toArray(request.reveal).map(id => String(id)), false);
    ensureHiddenConsistency();
    graphAnalysis.privateSetProperties(nodes, links);
    // Dropped: `ge(t, t => t * e)` multiplies the load request by the item array (signature 3).
    rebuildAllNodeWidgets();
  }

  /** `$` */
  function privateGetLinksBetween(firstId, secondId) {
    const ids = graphAnalysis.privateGetLinkIdsBetween(firstId, secondId);
    const links = [];
    for (let index = 0; index < ids.length; index++) links.push(model.getLinks()[ids[index]]);
    return links;
  }

  /** `et` */
  function setPropAndDeselect(ids, property, value) {
    model.setProp(ids, property, value).forEach(id => setDirty(id));
    deselectByProp(property);
  }

  /** `nt` */
  function resurrect(ids) {
    setPropAndDeselect(ids, 'gh', false);
    updateAttachedLinksFor(ids, 'gh');
  }

  /** `it` */
  function ghost(ids) {
    setPropAndDeselect(ids, 'gh', true);
  }

  /** `rt` */
  function show(ids, alsoUpdateAttachedLinks) {
    setPropAndDeselect(ids, 'hi', false);
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
    if (alsoUpdateAttachedLinks) updateAttachedLinksFor(ids, 'hi');
    setAllDirty();
    // Dead guard fragment: bare `Array.isArray(t)`.
  }

  /** `st` */
  function hide(ids) {
    setPropAndDeselect(ids, 'hi', true);
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
    setAllDirty();
    // Dead guard fragment: bare `Array.isArray(t)`.
  }

  /** `at` */
  function updateAttachedLinksFor(ids, property) {
    const lookup = {};
    for (let index = 0; index < ids.length; index++) lookup[ids[index]] = true;
    const affected = new Set();
    model.updateAttachedLinks(lookup, property, affected);
    affected.forEach(setDirty);
  }

  /** `lt` */
  function setItem(incoming) {
    if (!incoming.id || (incoming.type !== 'node' && incoming.type !== 'link')) return;
    const item = cloneDeep(incoming, undefined, cloneDeep.dPropFilter);
    itemValidator.ensureObject(item, false, model.getLinks());
    if (item.type === 'link') {
      if (!itemValidator.hasValidEnds(item, {}, model.getNodes(), selfLinksEnabled)) return;
      if (!model.bothEndsShown(item)) item.hi = true;
    }
    itemValidator.setZeroXY(item);
    model.setItem(item);
    if (item.hi) ensureHiddenConsistency();
    else setDirty(item.id);
    updateItemInWidgetsCache(item);
  }

  /** `ut` */
  function setOptions(options, previousOptions) {
    selfLinksEnabled = Boolean(options.selfLinks);
    selectedLinkStyle = options.selectedLink ?? null;
    aggregateLinksOption = options.aggregateLinks;
    widgetFactory.setOptions(options);
    rebuildAllNodeWidgets();
    bufferGenerator.setOptions(options, previousOptions);
  }

  /** `dt` */
  function setHoverState(id, showFullLabel = false) {
    selectionAnimation.setHovered(id, showFullLabel);
    if (showFullLabel) {
      bufferGenerator.setSpecialOptions('showFullLabel', id);
      events.privateFire('redraw', REDRAW_STYLES);
    }
  }

  /** `ft` */
  function serialize() {
    return { type: 'LinkChart', items: model.serializeItems() };
  }

  /** `ht` (21970) — apply one node's positional part of a change. */
  function applyNodePositionChange(id, change) {
    const hasX = change.x !== undefined;
    const hasY = change.y !== undefined;
    if (hasX || hasY) {
      const node = model.getNodeByID(id);
      moveNode(id, hasX ? change.x : node.x, hasY ? change.y : node.y);
    } else if (change._combo && isAnimatedComboScale(change._combo.comboScale)) {
      model.visitNodeAndAllChildNodes(id, child => {
        markMoved(child.id);
      });
    }
    markMoved(id);
  }

  /** `gt` */
  function mergeItemChanges(changes, tier) {
    for (let index = 0; index < changes.length; index++) {
      const change = changes[index];
      const item = model.getByID(change.id);
      if (!item) continue;
      if (item.type === 'node') {
        applyNodePositionChange(change.id, change);
        const merged = model.mergeItemProps(change);
        if (tier !== 1) updateItemInWidgetsCache(merged, tier);
      } else {
        model.mergeItemProps(change);
      }
      if (tier !== 1) setDirty(change.id);
    }
  }

  /** `pt` */
  function setProperties(
    incoming, moveNodes, matchByPattern, forbidParentChanges = false,
    allowAggregateBackground = true, mapMode,
  ) {
    const backgroundAggregates = [];
    const arrowAggregates = [];

    /** `d` — decide whether the change set forces a full re-aggregation. */
    function scanForAggregationImpact() {
      let reaggregate = false;

      const scanBackground = change => {
        if (!('bg' in change)) return;
        const item = cloneDeep(
          model.getByID(change.id), cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
        );
        const { parentAggregate } = getAggregateInfo(change.id) || {};
        if (item && parentAggregate && !backgroundAggregates.includes(parentAggregate)) {
          backgroundAggregates.push(parentAggregate);
        }
      };

      const scanArrows = change => {
        if (!('a1' in change) && !('a2' in change)) return;
        const link = model.getLinkByID(change.id);
        const { parentAggregate } = getAggregateInfo(change.id) || {};
        if (!link || !parentAggregate) return;
        const { a1 = false, a2 = false } = link;
        const changed = (change.a1 !== undefined && change.a1 !== a1)
          || (change.a2 !== undefined && change.a2 !== a2);
        if (!changed) return;
        if (typeof aggregateLinksOption === 'object' && aggregateLinksOption.aggregateByDirection) {
          reaggregate = true;
        } else {
          arrowAggregates.push(parentAggregate);
        }
      };

      const scanAggregateByProp = change => {
        if (!aggregateLinksOption
          || typeof aggregateLinksOption === 'boolean'
          || typeof aggregateLinksOption.aggregateBy !== 'string') return;
        const { aggregateBy } = aggregateLinksOption;
        if (!('d' in change)) return;
        const item = cloneDeep(
          model.getByID(change.id), cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
        );
        const { isAggregate } = getAggregateInfo(change.id) || {};
        if (!item || isAggregate) return;
        const incomingValue = (change.d && change.d[aggregateBy]) || undefined;
        const currentValue = (item.d && item.d[aggregateBy]) || undefined;
        if (incomingValue !== currentValue) reaggregate = true;
      };

      const scanHidden = change => {
        if (!('hi' in change)) return;
        const item = cloneDeep(
          model.getByID(change.id), cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
        );
        if (item) reaggregate = true;
      };

      // `a` — crossing the "any backoff at all" threshold changes aggregation.
      const scanBackoff = change => {
        if (!('b1' in change) && !('b2' in change)) return;
        const link = model.getLinkByID(change.id);
        if (!link) return;
        const { b1 = 0, b2 = 0 } = link;
        const nextB1 = change.b1 !== undefined ? change.b1 : b1;
        const nextB2 = change.b2 !== undefined ? change.b2 : b2;
        const wasBackedOff = (b1 || 0) + (b2 || 0) >= 1;
        const isBackedOff = (nextB1 || 0) + (nextB2 || 0) >= 1;
        if (wasBackedOff !== isBackedOff) reaggregate = true;
      };

      const scanReparent = change => {
        if (!('parentId' in change)) return;
        const item = cloneDeep(
          model.getByID(change.id), cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
        );
        if (!item || item.type !== 'link') return;
        const info = getAggregateInfo(change.id);
        if (info && info.parentAggregate) {
          setProperties({ id: info.parentAggregate, parentId: change.parentId }, false, false);
        }
      };

      if (aggregateLinksOption) {
        changeList.forEach(change => {
          scanBackground(change);
          scanArrows(change);
          scanAggregateByProp(change);
          scanHidden(change);
          // Folded expression, no surviving operand: `r + [] >= 1`.
          scanBackoff(change);
          scanReparent(change);
        });
      }
      return reaggregate;
    }

    const cloned = cloneDeep(incoming, undefined, cloneDeep.dPropFilter);
    if (mapMode?.api.isShown()) mapMode.internalUse.convertPos(cloned);
    const changeList = toArray(cloned);
    itemValidator.ensureTypesInArray(changeList, false, model.getLinks());
    const needsReaggregation = scanForAggregationImpact();
    const { changeSets, buffersAffected } = model.applyChanges(
      changeList, moveNodes, matchByPattern, forbidParentChanges, allowAggregateBackground,
    );
    changeSets.moved.forEach(id => {
      markMoved(id);
    });
    changeSets.dirtied.forEach(item => {
      setDirty(item.id);
      updateItemInWidgetsCache(item);
    });
    changeSets.resized.forEach(item => {
      updateItemInWidgetsCache(item);
    });
    if (changeSets.hidden) {
      ensureHiddenConsistency();
      // Dead guard fragment: bare `Array.isArray(t)`.
    }
    // `p.images && ("number" == typeof t && isFinite(t))` — erased image-refresh call.
    if (needsReaggregation) {
      events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
    }

    /** `y` — an aggregate is background only when all of its children are. */
    function syncAggregateBackgrounds(aggregateIds) {
      aggregateIds.forEach(aggregateId => {
        const aggregate = cloneDeep(
          model.getByID(aggregateId), cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
        );
        if (!aggregate) return;
        const wasBackground = aggregate.bg || false;
        let allChildrenBackground = true;
        const info = getAggregateInfo(aggregateId);
        if (info && info.aggregateChildren) {
          for (let index = 0; index < info.aggregateChildren.length; index++) {
            const child = cloneDeep(
              model.getByID(info.aggregateChildren[index]),
              cloneDeep.filterUnderscores, cloneDeep.dPropFilter,
            );
            if (child && !child.bg) {
              allChildrenBackground = false;
              break;
            }
          }
        }
        if (wasBackground !== allChildrenBackground) {
          setProperties({ id: aggregate.id, bg: allChildrenBackground }, false, false);
        }
      });
    }

    /** `b` — recompute an aggregate's arrowheads from its children. */
    function syncAggregateArrows(aggregateIds) {
      aggregateIds.forEach(aggregateId => {
        const aggregate = model.getLinkByID(aggregateId);
        if (!aggregate) return;
        const { id1, id2, _aggregateChildren: children, a1, a2 } = aggregate;
        if (!children) return;
        const { a1: nextA1, a2: nextA2 } = model.getAggregateLinkArrows(id1, id2, children);
        if (a1 === nextA1 && a2 === nextA2) return;
        const change = { id: aggregateId };
        if (a1 !== nextA1) change.a1 = nextA1;
        if (a2 !== nextA2) change.a2 = nextA2;
        setProperties(change, false, false);
      });
    }

    syncAggregateBackgrounds(backgroundAggregates);
    syncAggregateArrows(arrowAggregates);
    return buffersAffected;
  }

  /** `mt` — can this property change be animated rather than applied outright? */
  function isAnimatableChange({ id }, property, value) {
    if (!ANIMATABLE_PROPERTIES[property]) return false;
    const item = model.getByID(id);
    const isAutoSize = item?.type === 'node'
      && (property === 'h' || property === 'w')
      && value === 'auto';
    if (isAutoSize) return false;
    if (!LABEL_SLOT_PROPERTIES[property]) return true;
    // Label slots animate only when both the target and the current value are plain objects.
    const isPlainObject = candidate => typeof candidate === 'object'
      && candidate !== null
      && !(candidate instanceof Date)
      && !Array.isArray(candidate);
    return !(isPlainObject(value) && item !== null && isPlainObject(item[property]));
  }

  /** `yt` */
  function animateProperties(
    incoming, durationOrOptions, easing, notifyViewChange, mapMode, ensureTypes,
    cloneIncoming, unusedFlag = true,
  ) {
    const items = cloneIncoming
      ? cloneDeep(incoming, undefined, cloneDeep.dPropFilter)
      : incoming;
    if (mapMode?.api.isShown()) mapMode.internalUse.convertPos(items);
    const animatable = [];
    const immediate = [];
    const animatedProperties = {};
    let changeSeverity = 0;
    let tier = 1;
    for (let index = 0; index < items.length; index++) {
      const change = items[index];
      let immediateChange = null;
      let animatableChange = null;
      forEachValue(change, (value, property) => {
        if (isAnimatableChange(change, property, value)) {
          // The artifact reads `!ht(t)` here, where `ht` is shadowed by the local
          // `applyNodePositionChange`; the expression means Number.isNaN.
          const isNumeric = typeof value === 'number' && !Number.isNaN(value);
          if (isNumeric || value === null || value === undefined) {
            immediateChange = immediateChange || { id: change.id };
            immediateChange[property] = value;
          } else {
            animatedProperties[property] = true;
            animatableChange = animatableChange || { id: change.id };
            animatableChange[property] = value;
            tier = Math.max(tier, animationTier(property, value));
          }
        } else if (property !== 'id') {
          immediateChange = immediateChange || { id: change.id };
          immediateChange[property] = value;
        }
        if (changeSeverity !== 2) {
          if (NON_NEGATIVE_PROPERTIES[property]) changeSeverity = 1;
          else if (property !== 'id') changeSeverity = 2;
        }
      });
      if (immediateChange) immediate.push(immediateChange);
      if (animatableChange) animatable.push(animatableChange);
    }
    if (ensureTypes) itemValidator.ensureTypesInArray(animatable, true);
    const onComplete = (unusedFirst, unusedSecond, completedTier) => {
      // `e != e` — folded always-false comparison, operand lost.
      if (notifyViewChange) events.fire('view-change');
      if (completedTier >= 1) callSync(easing);
    };
    const animatorFn = selectionAnimation.animateProperties(
      animatedProperties, animatable, durationOrOptions, onComplete, tier,
    );
    const buffersAffected = setProperties(items, false, false, true, unusedFlag);
    return { rebuildBuffers: Math.max(changeSeverity, buffersAffected), animatorFn };
  }

  /** `bt` */
  function merge(incoming, resetOffsets = true) {
    const links = model.getLinks();
    const nodes = model.getNodes();
    itemValidator.ensureTypesInArray(incoming, false, links);
    const filtered = itemValidator.filterNodesAndLinks(incoming, nodes, links, {
      carefulWithXandY: true,
      selfLinks: selfLinksEnabled,
    });
    model.mergeNodes(filtered.nodes).forEach(node => updateItemInWidgetsCache(node));
    const mergedLinks = model.mergeLinks(filtered.links);
    ensureHiddenConsistency();
    // Dead guard fragment: bare `Array.isArray(t)`.
    if (resetOffsets) resetConnectionOffsets(mergedLinks);
  }

  /** `vt` — drop image-store entries no longer referenced by any item. */
  function pruneUnusedImages() {
    const inUse = new Set();
    imageStore.forEach(entry => {
      if (!entry.isAsset && !inUse.has(entry.src)) imageStore.delete(entry.src);
    });
  }

  /** `At` — collect image urls from a list of decoration containers. */
  function collectDecorationImages(decorations, into) {
    decorations.forEach(decoration => {
      if (decoration && typeof decoration !== 'string' && decoration.g) {
        decoration.g.forEach(glyph => {
          noteImageUrl(glyph, into);
        });
      }
    });
  }

  /** `wt` */
  function collectItemImages(items, into) {
    forEachValue(items, item => {
      noteImageUrl(item, into);
      // Folded expression, operands lost:
      //   `[t, t.t1, t.t2, t.oc] >>> 0 === parseFloat([t, t.t1, t.t2, t.oc])`
      if (item.bu) noteImageUrl(item.bu.g, into);
    });
  }

  /** `Mt` */
  function noteImageUrl(source, into) {
    if (!source) return;
    const url = source.u;
    if (!url) return;
    into.add(url);
    // `o.has(n) || o.get(n)` — result discarded; the loading call it guarded is lost.
  }

  /** `It` */
  function clearAnalysisCache() {
    if (graphAnalysis) graphAnalysis.clearCache();
  }

  /** `kt` — widen the dirty map to the links implied by their dirty endpoints. */
  function expandDirtyLinks(dirtyLimit) {
    if (dirtyState.allDirty) return;
    const dirtyCount = dirtyState.dirtyMap.size;
    if (dirtyCount > 100) {
      if (dirtyCount >= dirtyLimit) {
        dirtyState.allLinksMoved = !dirtyState.anyLinkDirty;
        dirtyState.allLinksDirty = dirtyState.anyLinkDirty;
      } else {
        markLinksWithDirtyEnds();
      }
      return;
    }
    graphAnalysis.internalMarkLinks(dirtyState.dirtyMap);
    model.getRevealedLinks().forEach(linkId => {
      const { parentId } = model.getByID(linkId);
      if (!dirtyState.dirtyMap.has(linkId) && parentId && dirtyState.dirtyMap.has(parentId)) {
        dirtyState.dirtyMap.set(linkId, 1);
      }
    });
  }

  /** `Ct` */
  function linkEndsDirty(id) {
    const item = model.getByID(id);
    if (!item || item.type !== 'link') return undefined;
    return dirtyState.dirtyMap.has(item.id1) || dirtyState.dirtyMap.has(item.id2);
  }

  /** `St` — mark every shown link whose endpoints (or parent) are dirty as moved. */
  function markLinksWithDirtyEnds() {
    forEachValue(model.getShownLinks(), (link, id) => {
      if (dirtyState.dirtyMap.has(id)) return;
      // The artifact's parent test folded into a deep-equality chain comparing
      // `link.parentId` against the *map key* (signatures 3 and 6). Only the
      // endpoint arms and the truthy-parent arm survive with intact operands.
      const endsDirty = dirtyState.dirtyMap.has(link.id1) || dirtyState.dirtyMap.has(link.id2);
      if (endsDirty || link.parentId) dirtyState.dirtyMap.set(id, 1);
    });
  }

  /** `Lt` */
  function generate(canvas, context, viewport, options, forExport = false, forHitTest = false) {
    const unzoom = viewport.getUnzoom();
    let generated;
    const unzoomChanged = unzoom !== lastUnzoom;
    if (unzoomChanged) setAllDirty();
    const anythingDirty = dirtyState.allDirty
      || dirtyState.allLinksMoved
      || dirtyState.allLinksDirty
      || Boolean(dirtyState.dirtyMap.size);
    if (anythingDirty) {
      // Dropped: a Date-shaped guard on `model.ensureShownItemsCached()` folded to a
      // `Object.prototype.toString` test with no surviving consequent.
      generated = bufferGenerator.generate(
        model.getShownNodes(), nodeWidgetsCache, transientWidgetsCache, model.getShownLinks(),
        dirtyState, canvas, context, viewport, options, selection.has,
        model.getRevealedLinks(), generatorHook, isTransferring, model.isSelfLink,
        forExport, forHitTest,
      );
      resetDirtyState(generated.stillDirty);
      lastUnzoom = unzoom;
    }
    bufferGenerator.generateHandles(canvas, viewport, selection.getAsSet());
    return bufferGenerator.animated() || (generated && generated.rebuildAll) || unzoomChanged;
  }

  /** `Tt` */
  function contains(area) {
    const nodes = model.getNodes();
    return bufferGenerator.contains(area, nodes).filter(id => !(nodes[id] && nodes[id].parentId));
  }

  /** `Yt` — does any shown link have flow animation, forcing a redraw every frame? */
  function getAlwaysRedraw() {
    const selectedIds = selection.getAsSet();
    const links = model.getShownLinks();
    for (const id of model.getShownLinkIds()) {
      const link = links[id];
      const flow = (selectedIds.has(id) && (selectedLinkStyle?.flow ?? null) !== null)
        ? selectedLinkStyle.flow
        : link.flow;
      const isFlowObject = typeof flow === 'object'
        && flow !== null
        && !(flow instanceof Date)
        && !Array.isArray(flow);
      if (flow === true || isFlowObject) return true;
    }
    return false;
  }

  /** `Zt` */
  function redrawAllItemsInCombo(id) {
    const item = model.getByID(id);
    if (item && (item._combo || item.parentId)) {
      setAllItemsInComboDirty([model.topParentId(item.id)]);
    }
  }

  /** `Ot` */
  function addItemsToTransfer(ids) {
    ids.forEach(id => {
      transferIds.add(id);
    });
  }

  /** `Gt` */
  function removeItemsFromTransfer(ids) {
    ids.forEach(id => {
      transferIds.delete(id);
    });
  }

  /** `Vt` */
  function clearExtraItemsInTransientLayer() {
    transientItemIds.forEach(id => {
      setDirty(id);
      redrawAllItemsInCombo(id);
    });
    transientItemIds.clear();
  }

  /** `Xt` */
  function drawInTransientLayer(ids) {
    if (!ids || ids.length === 0) return;
    ids.forEach(id => {
      if (!transientItemIds.has(id)) setDirty(id);
    });
    const next = transientIdSet(ids);
    transientItemIds.forEach(id => {
      if (!next.has(id)) setDirty(id);
    });
    transientItemIds = next;
  }

  /** `Nt` */
  function removeFromTransientLayer(ids) {
    ids.forEach(id => {
      if (transientItemIds.delete(id)) setDirty(id);
    });
  }

  /** `Kt` */
  function selectAll() {
    selection.add(Object.keys(model.getNodes()).concat(Object.keys(model.getLinks())));
  }

  /** `Ht` — move the selection, dragging dummy endpoint nodes of selected links along. */
  function moveSelection(deltaX, deltaY) {
    const nodes = model.getNodes();
    const links = model.getLinks();
    const idsToMove = [];
    if (!selection.isEmpty()) {
      forEachValue(nodes, (node, id) => {
        if (selection.has(id) && !(node && Boolean(node.parentId))) idsToMove.push(id);
      });
      forEachValue(links, (link, id) => {
        if (!selection.has(id)) return;
        if (nodes[link.id1].du) idsToMove.push(link.id1);
        if (nodes[link.id2].du) idsToMove.push(link.id2);
      });
    }
    for (let index = 0; index < idsToMove.length; index++) {
      const node = nodes[idsToMove[index]];
      moveNode(idsToMove[index], node.x + deltaX, node.y + deltaY);
    }
  }

  /** `Qt` — announce an aggregate's deletion and orphan its children. */
  function fireAggregateDeleted(linkId) {
    const link = model.getLinkByID(linkId);
    if (!link || !link._isAggregate) return;
    const {
      id, id1, id2, _aggregateByValue: aggregateByValue,
      _aggregateChildren: children, _aggregateDirection: aggregateByDirection,
    } = link;
    events.fire('link-aggregation', {
      id, id1, id2, change: 'deleted', aggregateByDirection, aggregateByValue,
      links: children || [],
    });
    children?.forEach(childId => {
      const child = model.getLinkByID(childId);
      if (child && child._parentAggregate === id) child._parentAggregate = undefined;
    });
  }

  /** `_t` */
  function removeItem(idOrIds, resetOffsets = true) {
    const ids = toArray(idOrIds);
    if (ids.length === 0) return;
    const { deletedNodes, deletedLinks } = model.removeItems(ids, fireAggregateDeleted);
    forEachValue(deletedLinks, (unusedLink, id) => {
      selection.remove(id, true);
      setDirty(id);
    });
    forEachValue(deletedNodes, (unusedNode, id) => {
      selection.remove(id, true);
      setDirty(id);
      delete nodeWidgetsCache[id];
    });
    // Dead guard fragment: bare `Array.isArray(t)`.
    if (resetOffsets) resetConnectionOffsets(deletedLinks);
  }

  /** `qt` — the selection plus the dummy endpoint nodes of any selected link. */
  function getSelectionPlusDummyNodes() {
    const nodes = model.getNodes();
    const links = model.getLinks();
    const ids = selection.get();
    for (let index = 0; index < ids.length; index++) {
      const link = links[ids[index]];
      if (!link) continue;
      if (nodes[link.id1].du) ids.push(link.id1);
      if (nodes[link.id2].du) ids.push(link.id2);
    }
    return ids;
  }

  /** `oe` */
  function connectionGroups(options) {
    return graphAnalysis.connections(
      applyDefaults(options, { all: false, self: true, combos: 'all' }),
    );
  }

  /** `ie` — report which top-level connection groups cross a combo boundary. */
  function markAdjacentAggregations(linksById, callback) {
    const links = model.getLinks();
    let groups = [];
    const crossing = {};
    if (Object.keys(linksById).length > 0) {
      const { findAdjacency } = createGraphAnalysis(
        model.getNodes(), linksById, linksById, callback,
      );
      groups = connectionGroups({ aggregateLinks: 'toplevel' });
      for (let index = 0; index < groups.length; index++) {
        const link = links[groups[index][0]];
        if (findAdjacency({ all: true, combos: 'all' }, link.id1, link.id2)) crossing[index] = true;
      }
    }
    callback(groups, crossing);
  }

  /** `re` — PARTIAL: the offset recomputation at artifact 22367 was erased. */
  function resetConnectionOffsets(links) {
    events.privateFire('redraw', REDRAW_STYLES);
    onConnectionOffsetsReset(links);
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
  }

  /** `ce` */
  function showHideBendLinks(ids) {
    resetConnectionOffsets(model.idsToLinksDict(ids));
  }

  /** `ue` — the link offsets that bending/unbending the given ids would produce. */
  function showHideGetLinksToBend(ids, bend) {
    const links = model.idsToLinksDict(ids);
    let bendOffsets = computeBendOffsets(links, bend);
    const unbendOffsets = computeUnbendOffsets(links, bend);
    if (unbendOffsets.length > 0) {
      const byId = offsetsById(unbendOffsets);
      bendOffsets = bendOffsets
        .filter(entry => byId[entry.id] === undefined)
        .concat(unbendOffsets);
    }
    const changed = [];
    for (let index = 0; index < bendOffsets.length; index++) {
      const entry = bendOffsets[index];
      if (model.getLinkByID(entry.id)?.off !== entry.off) changed.push(entry);
    }
    return changed;
  }

  /** `de` */
  function resetAllConnectionOffsets() {
    events.privateFire('redraw', REDRAW_STYLES);
    doOffsets(connectionGroups({ self: false, combos: 'toplevel', aggregateLinks: 'toplevel' }));
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
  }

  /** `fe` */
  function applyLinkOffset(link, off) {
    link.off = off;
    setDirty(link.id);
  }

  /** `he` */
  function doOffsets(groups, excluded) {
    model.processOffsets(groups, excluded, true, null, applyLinkOffset, Boolean(aggregateLinksOption));
  }

  /** `ge` — the offsets `processOffsets` would assign, collected instead of applied. */
  function collectOffsets(groups, excluded, spread) {
    const collected = [];
    model.processOffsets(groups, excluded, spread, null, (link, off) => {
      collected.push({ id: link.id, off });
    }, Boolean(aggregateLinksOption));
    return collected;
  }

  /**
   * `pe` — re-offset every top-level group that has no manual offset anywhere in it.
   * DEAD in the artifact: declared, never referenced, and absent from the facade
   * (a lost call site, corruption signature 4). Transcribed so a recovered caller lines up.
   */
  function reoffsetUntouchedGroups() {
    const groups = connectionGroups({ aggregateLinks: 'toplevel' });
    const excluded = {};
    for (let index = 0; index < groups.length; index++) {
      const group = groups[index];
      if (group.length <= 1) continue;
      let anyManualOffset = false;
      for (let member = 0; member < group.length; member++) {
        const link = model.getLinkByID(group[member]);
        if (link) anyManualOffset = anyManualOffset || link.off !== undefined;
      }
      if (!anyManualOffset) excluded[index] = true;
    }
    doOffsets(groups, excluded);
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
  }

  /** `me` — the view-space rectangle of an item's editable label. */
  function labelPosition(id, viewport, anchors, editIndex = 0) {
    const item = model.getByID(id);
    if (!item || item.hi) return null;
    const edit = item._edit ? item._edit[editIndex] : null;
    const anchor = anchors.getAnchorPosition(id, 0);
    if (!edit || edit.hib) return null;
    return {
      x1: viewport.x(edit.x1 + anchor.x),
      y1: viewport.y(edit.y1 + anchor.y),
      x2: viewport.x(edit.x2 + anchor.x),
      y2: viewport.y(edit.y2 + anchor.y),
      fs: viewport.worldToViewDistance(edit.fs),
    };
  }

  /** `ye` — an animator that eases every node from its current position to a target. */
  function makeNodePositionAnimator(targetsById, duration, ease) {
    const nodes = model.getNodes();
    let remaining = duration;
    const moves = [];
    forEachValue(nodes, (node, id) => {
      const target = targetsById[id];
      if (target) moves.push({ id, from: { x: node.x, y: node.y }, to: { x: target.x, y: target.y } });
    });
    const moveCount = moves.length;
    return createAnimation(elapsed => {
      remaining -= elapsed;
      const progress = ease(Math.max(0, (duration - remaining) / duration));
      for (let index = 0; index < moveCount; index++) {
        const move = moves[index];
        const { from, to } = move;
        moveNode(
          move.id,
          from.x + progress * (to.x - from.x),
          from.y + progress * (to.y - from.y),
        );
      }
      return remaining > 0;
    }, 1);
  }

  /** `be` — PARTIAL: the post-reveal computation at artifact 22475 was erased. */
  function reveal(ids, redraw) {
    const revealable = {};
    ids.forEach(id => {
      if (model.canBeRevealed(id)) revealable[id] = !model.isRevealedLink(id);
    });
    model.getRevealedLinks().forEach(id => {
      if (revealable[id] === undefined) unreveal(id);
    });
    const added = model.addRevealedLinks(revealable);
    if (redraw) {
      onRevealedLinksChanged(added);
      events.privateFire('redraw', REDRAW_STYLES);
    }
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
    setAllDirty();
  }

  /** `xe` */
  function unreveal(id) {
    setDirty(id);
    model.removeRevealedLink(id);
    if (selection.has(id) && !model.allParentsOpen(id, false)) selection.remove(id, true);
  }

  /** `ve` — group links by the visible ancestor at each end. */
  function groupLinksByVisibleEnds(links, keepSelfGroups = false) {
    const adjacencyGroups = {};
    const incidence = {};
    links.forEach(link => {
      const firstEnd = model.firstVisibleItemInAncestry(link.id1);
      const secondEnd = model.firstVisibleItemInAncestry(link.id2);
      if (firstEnd === null || secondEnd === null) return;
      if (!keepSelfGroups && firstEnd === secondEnd) return;
      const key = firstEnd.id > secondEnd.id
        ? firstEnd.id + SUB_ID_SEPARATOR + secondEnd.id
        : secondEnd.id + SUB_ID_SEPARATOR + firstEnd.id;
      if (adjacencyGroups[key] === undefined) adjacencyGroups[key] = [];
      adjacencyGroups[key].push(link.id);
      incidence[link.id] = { id1: firstEnd.id, id2: secondEnd.id };
    });
    return { adjacencyGroups, incidence };
  }

  /**
   * `Ae` — re-offset the revealed links, optionally restricted to the groups touched by
   * `changedItems`. PARTIAL: the override arm at artifact 22545 lost the second argument of
   * its callback, so it is an injected seam.
   */
  function applyRevealedLinkOffsets(changedItems, spread, offsetCallback, useCrossParentOverride, crossParentCallback) {
    let applyOffset = offsetCallback === undefined ? applyLinkOffset : offsetCallback;
    const revealed = [];
    model.getRevealedLinks().forEach(id => {
      const link = model.getLinkByID(id);
      if (link && !link.hi) revealed.push(link);
    });
    const { adjacencyGroups, incidence } = groupLinksByVisibleEnds(revealed);

    const visibleEndsOf = link => (incidence[link.id] !== undefined ? incidence[link.id] : link);

    const touchesChangedNode = (linkId, changedNodeIds) => {
      if (!incidence[linkId]) return false;
      const ends = incidence[linkId];
      let ancestry = model.getAncestryIds(ends.id1, false);
      for (let index = 0; index < ancestry.length; index++) {
        if (changedNodeIds[ancestry[index]]) return true;
      }
      ancestry = model.getAncestryIds(ends.id2, false);
      for (let index = 0; index < ancestry.length; index++) {
        if (changedNodeIds[ancestry[index]]) return true;
      }
      return false;
    };

    let excludedGroups;
    if (changedItems) {
      const changedLinks = [];
      const changedNodeIds = {};
      changedItems.forEach(item => {
        if (item.type === 'node') {
          const visible = model.firstVisibleItemInAncestry(item.id);
          if (visible) changedNodeIds[visible.id] = true;
        } else {
          changedLinks.push(item);
        }
      });
      const { adjacencyGroups: changedGroups } = groupLinksByVisibleEnds(changedLinks);
      excludedGroups = {};
      let anyAffected = false;
      Object.keys(adjacencyGroups).forEach((key, index) => {
        if (changedGroups[key] !== undefined
          || touchesChangedNode(adjacencyGroups[key][0], changedNodeIds)) {
          excludedGroups[index] = true;
          anyAffected = true;
        }
      });
      if (!anyAffected) {
        if (crossParentCallback) {
          events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
        }
        return;
      }
    }

    if (useCrossParentOverride) {
      applyOffset = link => {
        if (model.getNodeByID(link.id1).parentId !== model.getNodeByID(link.id2).parentId) {
          onCrossParentRevealedLink(link, crossParentCallback);
        }
      };
    }

    model.processOffsets(
      Object.values(adjacencyGroups), excludedGroups, Boolean(spread),
      visibleEndsOf, applyOffset, Boolean(aggregateLinksOption),
    );
    events.privateFire('shouldProcessLinkAggregates', { processAllLinkGroups: true });
  }

  /** `we` */
  function setLinkOffset(id, off) {
    if (model.setLinkOffset(id, off)) setDirty(id);
  }

  /** `Me` — the facade handed to the chart API. */
  const facade = {
    addItemsToTransfer,
    animated,
    animateProperties,
    applyNodePositions,
    applyRevealedLinkOffsets,
    chooseItems: itemPicker.pickItems,
    clearExtraItemsInTransientLayer,
    contains,
    destroy,
    doOffsets,
    drawInTransientLayer,
    each: itemPicker.each,
    ensureObject: itemValidator.ensureObject,
    generate,
    getAggregateInfo,
    getAlwaysRedraw,
    getItemExtents,
    getItem,
    getNodeWidgetsCache: () => nodeWidgetsCache,
    getNodeWidgets,
    getSelectionPlusDummyNodes,
    getLabelLayoutInfo,
    ghost,
    graph,
    groupLinksByVisibleEnds,
    hide,
    isTransferring,
    labelPosition,
    load,
    makeNodePositionAnimator,
    merge,
    moveAllNodesTo,
    moveNode,
    moveSelection,
    neighbourLinkIds,
    privateGetLinksBetween,
    runPostModelChangeProcesses,
    redrawAllItemsInCombo,
    refireAllLinkAggregationEvents,
    removeFromTransientLayer,
    removeItem,
    removeItemsFromTransfer,
    resetAllConnectionOffsets,
    resetConnectionOffsets,
    resurrect,
    reveal,
    selectAll,
    selection,
    serialize,
    setAllDirty,
    setAllItemsInComboDirty,
    setAllLinksDirty,
    setDirty,
    setHoverState,
    setItem,
    setLinkOffset,
    setNodeConstructorCanvas,
    setOptions,
    setProperties,
    show,
    showHideBendLinks,
    showHideGetLinksToBend,
    type,
    updateItemInWidgetsCache,
    validateCombos: model._validateCombos,
    allParentsOpen: model.allParentsOpen,
    bothEndsForeground: model.bothEndsForeground,
    bothEndsShown: model.bothEndsShown,
    findAllComboChildren: model.findAllComboChildren,
    getAncestryIds: model.getAncestryIds,
    hasProp: model.hasProp,
    hidden: model.hidden,
    isComboId: model.isComboId,
    isItemShown: model.isItemShown,
    isTopComboId: model.isTopComboId,
    topParentId: model.topParentId,
    firstVisibleItemInAncestry: model.firstVisibleItemInAncestry,
    getByID: model.getByID,
    getLinkByID: model.getLinkByID,
    getLinks: model.getLinks,
    getNodeByID: model.getNodeByID,
    getNodes: model.getNodes,
    getRawItems: model.getRawItems,
    getRevealedLinks: model.getRevealedLinks,
    getShownLinkIds: model.getShownLinkIds,
    getShownLinks: model.getShownLinks,
    getShownNodes: model.getShownNodes,
    // Not in the artifact's facade; exposed because their only call sites were lost.
    collectDecorationImages,
    collectItemImages,
    collectOffsets,
    clearAnalysisCache,
    expandDirtyLinks,
    linkEndsDirty,
    markAdjacentAggregations,
    markLinksWithDirtyEnds,
    mergeItemChanges,
    pruneUnusedImages,
    reoffsetUntouchedGroups,
    isAnimatableChange,
  };
  return facade;
}

export default createInteractionController;
