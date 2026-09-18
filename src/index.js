/**
 * Public surface of the refactored core.
 *
 * These modules are a clean-named port of the core of the minified `graphvizs`
 * bundle in ../test.js. Later rendering, export and chart subsystems are
 * incrementally exposed as their readable ports become available.
 */

export * from './core/constants.js';
export * from './core/events.js';
export * from './core/handlerRegistry.js';
export * from './chart/coreUtils.js';
export * from './geometry/geometry.js';
export * from './core/color.js';
export * from './text/unicode.js';
export * from './text/bidiTypes.js';
export * from './text/bidi.js';
export * from './chart/textMeasurement.js';
export * from './items/styleProperties.js';
export * from './core/random.js';
export * from './core/lazyIterators.js';
export * from './core/arrayOps.js';
export * from './items/itemNormalizer.js';
export * from './geometry/tensor.js';

// box.js exports deliberately generic names (create, copy, width, union, ...),
// so only the namespace is re-exported here. Import the module directly if you
// need the individual functions. Note `union` at this level is the union-find
// one from connectedComponents.js; the box version is `boxes.union`.
export { boxes } from './geometry/box.js';
export * from './geometry/quadtree.js';
export * from './geometry/vertexArrays.js';
export * from './graph-core/graphTraversal.js';
export * from './graph-core/graphMetrics.js';
export * from './graph-core/connectedComponents.js';
export * from './core/propertyBags.js';
export * from './graph-core/adjacencyGraph.js';
export * from './geometry/delaunay.js';
export * from './geometry/concavity.js';
export * from './packing-core/binPacking.js';

// circlePacking also exports a `Solver`, which collides with binPacking's.
// Only the namespace is re-exported; import the module for the class.
export { InterleavingCircles, circlePacking } from './packing-core/circlePacking.js';
export * from './geometry/enclosingCircle.js';
export * from './core/dbscan.js';
export * from './layout-core/layoutMath.js';
export * from './layout-core/layoutCommon.js';
export * from './layout-core/phasedLayout.js';
export { DefaultSchedule, GroupPacking, createGroupPacking, diskPacking,
         GROUP_PACKING_DEFAULTS, COMBO_PACKING_DEFAULTS,
         OverlapRemoval, removeOverlaps } from './packing-core/diskPacking.js';
export { RectPacking, createRectPacking, rectPacking, RECT_PACKING_DEFAULTS,
         PinLayout, createPin, pin } from './layout/packing/rectPacking.js';
export { createPack, createPackingStrategy, pack, PACKING_STRATEGIES,
         PACK_DEFAULTS, ADAPTIVE_PACKING_OVERRIDES } from './layout/packing/pack.js';
export { ForceDirected, GroupEngine, createForceDirected, forceDirected,
         FORCE_DIRECTED_DEFAULTS, unbiasedMoment, biasedRepulsionKernel,
         attractionKernel, edgeReweightingKernel, createVertexState,
         createEdgeState, createClusterState, createSharedEdgeState,
         Schedule as ForceDirectedSchedule } from './layout/force/forceDirected.js';
export { LinkRelaxation, createLinkRelaxation, linkRelaxation,
         LINK_RELAXATION_DEFAULTS } from './layout/force/linkRelaxation.js';
export { OrganicLayout, createOrganic, organic, OrganicPhase,
         INITIALISATION_MODES, ORGANIC_DEFAULTS } from './layout/force/organic.js';
export { Lens, LensSchedule, createLens, createLensPhase, lens, LENS_DEFAULTS,
         LENS_PHASE_DEFAULTS, lensRepulsionKernel, analysisProps } from './items/lens.js';
export { AdaptiveProxy, SetTimeoutRunner, LayoutName, createLayout, layouts }
  from './layout-core/layoutRunner.js';
export * from './graph-core/analysisGraph.js';
export { betweenness } from './graph-analysis/betweenness.js';
export { dijkstra, distances, closeness } from './graph-analysis/shortestPath.js';
export { clusters, weightedDegrees } from './graph-analysis/clusters.js';
export { eigenCentrality } from './graph-analysis/eigenCentrality.js';
export { createAnalysisCache, createAnalysisModel } from './graph-analysis/analysisCache.js';
export { kCores, pageRank } from './layout/layered/nodeRanking.js';
export { linkIdsBetween, markLinks, neighbourLinks, neighbours } from './graph-analysis/neighbours.js';
export { shortestPaths } from './graph-analysis/shortestPaths.js';
export { createGraphAnalysis, createNullGraphAnalysis } from './graph-analysis/graphAnalysis.js';
export { createStandaloneAnalysis } from './graph-analysis/standaloneAnalysis.js';
export {
  detailForScale, firstNumberIn, rampAt, resolveContainer, sizeCanvasToContainer,
} from './chart/canvasSizing.js';
export {
  PointerInput, buttonIndexFor, createGestureState, createPointerState,
  elementRelativePoint, platformCtrlKey, preventDefault, updatePointerState,
} from './input/pointerInput.js';
export { DEFAULT_REDRAW_QUALITY, createDrawScheduler } from './render/drawScheduler.js';
export { NUDGE_LIMITS, createIconAlignmentStore } from './items/iconAlignment.js';
export {
  createShapeList, isOutsideViewport, transformPointByAnchor, transformRectByAnchor,
  transformSegmentByAnchor,
} from './geometry/anchorTransforms.js';
export {
  flowOffset, resolveStrokePattern, solveDashPattern, solveFlowPattern,
} from './render/dashPatterns.js';
export {
  COARSE_QUADRATURE, FINE_QUADRATURE, FINE_SAMPLE_COUNT, bezierLength,
  coarseSegmentDeltaAt, evaluateAcrossSplit, evaluateCubic, evaluateCubicDerivative,
  fineSegmentDeltaAt, remapThroughMidpoint, splitCubic,
} from './geometry/bezierMath.js';
export {
  arcGradient, buildArcSegments, interpolateColourRamp, pointOnCircle, renderArc,
} from './render/arcRendering.js';
export {
  buildBezierGradients, buildTangentGradient, projectOntoRay, renderBezier,
} from './render/bezierRendering.js';
export {
  buildRoundedRectPath, renderCircle, resolveBorderWidth, resolveFillAndStroke,
} from './render/shapeRendering.js';
export {
  forgetChart, getCorsAdapter, imageBasePath, nextComponentId, privateCharts,
  publicCharts, renderingMode, setCorsAdapter,
} from './chart/chartRegistry.js';
export {
  addDocumentListeners, addListener, callFirstAvailable, elementPageOffset,
  firstDefinedDocumentFlag, fullScreenCapable, hasCanvas2d, hasDashedLineSupport,
  installFullscreenChangeListener, isFullscreenElement, notifyFullscreenChange,
  pointerPagePosition, requestFullscreen, toggleFullScreen,
} from './items/browserSupport.js';
export {
  create, createChart, createOne, isDomElement, missingElementError,
  normaliseDefinition, reportMissingElement, throwMissingElement,
} from './layout/infra/componentFactory.js';
export {
  disableWebgl, getWebglContext, resetWebglProbe, webglDriverInfo, webglSupported,
} from './webgl/webglSupport.js';
export { createComponent, instantiateComponent } from './layout/infra/componentInstantiation.js';
export {
  BUILD_LICENCE, BUILD_VERSION, info, paths, setSize, webglDiagnostics,
} from './items/chartControl.js';
export {
  CHART_METHODS, NESTED_ASYNC_METHODS, NESTED_FACTORIES, adaptChartResult,
  lastArgIsCallback, withCallbacks,
} from './chart/callbackAdapter.js';
export {
  rectBounds, renderCustomShape, renderImage, renderLine, renderRect,
} from './render/rectRendering.js';
export {
  PRIMITIVE_RENDERERS, createUnboundedViewport, renderPrimitive, renderText,
  renderTriangle,
} from './render/primitiveRenderers.js';
export { drawLayers, setPrimitiveRenderer } from './render/drawLoop.js';
export {
  addGradientStop, applyDash, beginRotation, createGradient, drawCircle, drawImage,
  drawRect, drawRoundedRect, drawText, drawTriangle, resetDash, resolveStyle,
  strokeArc, strokeBezier, strokeLine, strokePath,
} from './render/canvas2dBackend.js';
export {
  CANVAS_2D_HANDLERS, clearCanvas, compositeCanvas, createOffscreenContext, drawToCanvas,
} from './render/canvasRenderer.js';
export {
  anchorOffset, circleContainsPoint, circleContainsRect, primitiveBounds,
} from './render/primitiveBounds.js';
export { FLOATS_PER_ANCHOR, createAnchorBuffer, textureDimensionFor } from './geometry/anchorBuffer.js';
export {
  drawCircleHandle, drawHandlesForPrimitive, drawResizeHandles, drawSquareHandle,
} from './draggers/selectionHandles.js';
export { createLinkedList } from './graph-analysis/linkedList.js';
export { createGroup, createGroupTree } from './graph-analysis/groupTree.js';
export {
  applyCssGradient, paintBackgroundColour, paintBackgroundGradient,
} from './render/backgroundPaint.js';
export {
  makeArcBuilder, makeBezierBuilder, makeCircleBuilder, makeImageBuilder,
  makeLineBuilder, makeRectBuilder, makeTextBuilder, makeTriangleBuilder,
} from './render/primitiveFactory.js';
export { EXTRAS_LIST_ID, createPrimitiveLayers } from './render/primitiveLayers.js';
export {
  ALL_LAYER_FLAGS, LAYER, LAYER_FLAGS, SEGMENT_CONTENT_LAYERS, SELECTION_BORDER_FOR,
  createLayerStack,
} from './render/layerStack.js';
export {
  BASE_RADIUS, DEFAULT_NODE_RADIUS, DUMMY_ID_PATTERN, DUMMY_ID_PREFIX, LINK_LENGTH_MODES,
  asRect, bodyRadiusAndHeight, boxCentre, boxCorners, buildAdjacencyMap, clampTightness,
  defaultDummyBounds, jitterPositions, nodeLayoutWidth, splitIntoComponents,
} from './layout-core/layoutGeometry.js';
export {
  DETAIL, boundsOfCachedBoxes, boundsOfNodes, centreOfNodes, createNodeMetrics,
  nodeBodyRadius, nodeBox, nodeBoxAt, nodeCircle, nodeLayoutHeight,
} from './layout-core/nodeMetrics.js';
export {
  GROUP_SHAPE, assignLegacyRadii, enclosingCircleOf, sizeAndCentre, sizeAround,
  tightnessToSpacing,
} from './layout-core/layoutSizing.js';
export {
  NODE_SHAPE, cornerRadiiToPadding, createHaloScratch, effectiveScaleFactor, hasUsableDimensions,
  isOpenCombo, resolveNodeShape, writeHaloBounds,
} from './layout-core/nodeShape.js';
export { withItemLayer } from './render/itemLayerScope.js';
export { roundedRectRegions } from './draggers/hitRegions.js';
export { parseSubId } from './chart/subItemIds.js';
export { createItemEvent, createKeyEvent, createPointerEvent } from './core/eventPayloads.js';
export {
  dragDelta, fireDragOver, handleDragMove, maybeScrollDuringDrag, panAtBoundaryEnabled,
  setHitTestingDisabled,
} from './input/dragInteraction.js';
export { createLinkDragger } from './input/createLinkDragger.js';
export { linkOffsetDragger } from './draggers/linkOffsetDragger.js';
export { panDragger } from './draggers/panDragger.js';
export { marqueeDragger } from './draggers/marqueeDragger.js';
export {
  alsoDragFromLegacyRequest, comboParentsOf, nodeMoveDragger,
} from './draggers/nodeMoveDragger.js';
export { viewPanDragger } from './input/viewPanDragger.js';
export {
  GLYPH_BORDER_RADIUS_STEPS, GLYPH_MIN_SCALE, effectiveScale, glyphBorderColour, glyphContent,
  glyphRadius, glyphStyle,
} from './text/glyphSizing.js';
export {
  COMBO_ID_PREFIX, COMBO_LINK_ID_PREFIX, HALF_PI, TWO_PI, paddingMultiplier,
} from './combos/comboPacking.js';
export { createComboConcentricLayout } from './combos/comboConcentricLayout.js';
export {
  emptyAdaptiveState, makeLayoutCompletionHandler, runLayoutAsync, runLayoutSync,
} from './layout-core/layoutDrivers.js';
export {
  LENS_BASE, PACKING_PADDING, buildFixedGroupProperties, buildLayoutProperties,
} from './layout-core/layoutProperties.js';
export { createLayoutFactory } from './layout-core/layoutFactory.js';
export { gridPlacement, ringPlacement } from './layout/packing/gridPlacement.js';
export {
  knownIds, placeShell, radialPlacement, translateArranged,
} from './layout/packing/radialPlacement.js';
export { arrange, tidyArrange } from './layout/packing/arrange.js';
export {
  ARROW_AXIS_RATIO, ARROW_HALF_ANGLE, ARROW_SIZES, arrowLength, emitArrowhead,
} from './render/arrowheads.js';
export { createLayoutGraphBuilder } from './layout/infra/layoutGraphBuilder.js';
export {
  accumulateCharge, applyRepulsion, insertPoint, makeQuadNode, visitQuadtree,
} from './layout/force/nbodyRepulsion.js';
export {
  applyAttraction, integrateNode, layoutParameters, orientToFurthest, runIterations,
  runOrganicAsync, runOrganicSync, separateEdgeEnds, separatePair, vertexBoxes,
} from './layout-core/organicLayout.js';
export {
  collapseUnpinnedToCentre, runOrganicComponents,
} from './layout/force/organicOrchestrator.js';
export {
  assignTreePositions, assignTreeX, assignTreeY, levelCount, levelMetrics,
  neighboursAtLevel, orientationTransform, xExtent,
} from './layout-core/treeLayout.js';
export {
  createGridArranger, gridDimensions, normaliseGridShape, visitExpandingGroups,
} from './packing-core/gridArranger.js';
export {
  buildDirectedAdjacency, buildIncidence, enumerateCycles, findCyclicSubgraph,
} from './layout/layered/cycleDetection.js';
export {
  chooseEdgesToReverse, makeAcyclic, reverseEdges, weakestDirectedEdge,
} from './layout/layered/cycleRemoval.js';
export { assignLevelsByPeeling } from './layout/layered/layerAssignment.js';
export { inferEdgeDirections } from './layout/layered/edgeDirection.js';
export {
  addBothEnds, assignLevelsToComponents, buildTightTree, cutValueAndTailSegment,
  findNegativeCutEdge, growTightTree, layerComponent, normaliseLevels, optimiseLayering,
  seedTightTree, setInTree,
} from './layout/layered/networkSimplex.js';
export {
  assignCustomLevels, assignLevelsFromProperty, buildLevelIndexMap,
} from './layout/force/customLevels.js';
export { assignLevels, assignLevelsByDistance } from './layout/force/distanceLevels.js';
export { createDummyInserter } from './layout/layered/dummyChains.js';
export { insertDummiesForEdges, reconnectOrphans } from './layout/layered/dummyInsertion.js';
export { arrangeGroupMembers, createGroupNode } from './graph-analysis/nodeGrouping.js';
export { mergeTwins } from './layout/layered/twinMerging.js';
export {
  applyOrientation, groupByComponentAndLevel, layoutRadial, meanRealNodeRadius,
} from './layout/infra/radialHierarchy.js';
export { layoutHierarchy } from './layout/infra/hierarchyLayout.js';
export { poolLevelsAcrossComponents, shiftedX } from './layout-core/sequentialAlignment.js';
export {
  alignOnePass, alignToMedianNeighbour, assignHorizontalCoordinates, assignOneCorner,
  placeBlock, sizeSplitFor,
} from './layout/layered/brandesKopf.js';
export {
  assignVerticalCoordinates, gapBetweenLevels, levelExtents,
} from './layout/infra/sequentialVertical.js';
export {
  distributeGroupPosition, spaceAndPackComponents, spaceLevelsEqually, spaceLevelsJustified,
} from './layout/infra/sequentialSpacing.js';
export {
  ALIGNED_SPACING, buildLevelStructure, compactOrderPositions, EXTENT_READERS_BY_DIRECTION,
  initialiseLevelAdjacency, measureExtents, runSequentialCoordinates, SEQUENTIAL_LAYOUT_NAME,
} from './layout-core/sequentialStructure.js';
export { dummyChainEndpoints, findRealChainEnd } from './layout/layered/dummyChainEnds.js';
export {
  compareNeighbourSets, countCrossingsBetweenLevels, countCrossingsWeighted,
  sortEdgesByEndpointOrder,
} from './layout/layered/crossingCount.js';
export { orderLevelByBarycenter } from './layout/layered/barycenterOrdering.js';
export { refineAllLevelsBySwaps, refineLevelBySwaps } from './layout/layered/crossingReduction.js';
export { reduceCrossingsBySweeping } from './layout/layered/crossingSweep.js';
export {
  orderComponentsByPosition, partitionComponentsForPacking,
} from './graph-core/componentOrdering.js';
export {
  applyOrientationToLevels, assignInternalLinkOffsets, ORIENTATIONS, toNonNegativeNumber,
} from './links/internalLinkDetours.js';
export { adaptiveStateFor, layoutSequential } from './layout/infra/sequentialLayout.js';
export {
  createLayoutDispatcher, reconcilePackingAndTidy,
} from './layout/infra/layoutDispatcher.js';
export { ADAPT_MODES, addMissing, normaliseAdaptMode } from './core/comboHelpers.js';
export { createComboPendingChanges } from './combos/comboPendingChanges.js';
export {
  chooseDraggerKind, createDragger, HANDLE_EDGES, handleEdgesFor, linkIsPathRouted,
  resizeDragger, resizeSubIdOf,
} from './draggers/resizeDragger.js';
export {
  applyGesture, defaultDragOptions, draggerForRequestedType, handleClick,
  handleContextMenu, handleDoubleClick, handleDragStart, handlePointerDown,
  handlePointerUp, inertDragger, stopDragAndReadZoom, updateSelectionFromClick,
} from './input/pointerHandlers.js';
export {
  handleKeyDown, handleKeyUp, KEY, NUDGE_DISTANCE, removableSelection,
} from './input/keyboardHandlers.js';
export { CURSOR_ASSETS, CURSOR_ASSET_NAMES } from './export/cursorAssets.js';
export {
  createWheelEvent, cursorForItem, GRAB_CURSOR, handleHoverMove, handlePointerMoveRaw,
  handlePointerUpEvent, handleWheel, wireInputHandlers,
} from './input/inputWiring.js';
export {
  createAnimation, createAnimationRunner, createTween,
} from './core/animationQueue.js';
export {
  applyChildPositions, comboPadding, countVisibleLeaves, glyphAllowance, padByInsets,
} from './combos/comboGeometry.js';
export { createImageStore, defaultImageFactory } from './export/imageStore.js';
export { arcPath, pathFromPoints, roundedRectanglePath } from './export/svgPaths.js';
export { drawSmoothArea } from './timebar/canvasSmoothArea.js';
export {
  clipShapeBounds, collapseDegenerateHalf, isTooShortForDecoration,
} from './links/linkGeometry.js';
export { applyFormatOptions, drawExportBackground } from './export/exportSetup.js';
export { createImageExportPlugin } from './export/imageExportPlugin.js';
export {
  createPdfExportPlugin, loadPdfFonts, preparePdfDocument,
  drawImage as pdfDrawImage,
} from './export/pdfExportPlugin.js';
export {
  containsEmoji, EMOJI_CODEPOINT_RANGES, isEmojiCharacter,
} from './text/emojiRanges.js';
export {
  drawEmoji, drawFontIcon, drawGlyphAsImage,
  drawLine as pdfDrawLine,
  drawPath as pdfDrawPath,
  drawText as pdfDrawText,
  drawTriangle as pdfDrawTriangle,
} from './export/pdfText.js';
export {
  applyFill as pdfApplyFill,
  applyOutline as pdfApplyOutline,
  applyStroke as pdfApplyStroke,
  beginTransparencyGroup,
  drawArc as pdfDrawArc,
  drawBezier as pdfDrawBezier,
  drawCircle as pdfDrawCircle,
  drawRectangle as pdfDrawRectangle,
  endTransparencyGroup,
  paint as pdfPaint,
  pdfLinearGradient,
} from './export/pdfShapes.js';
export {
  accumulateTranslate, captureMapLayers, captureOverlays, captureTiles, drawCapturedMapLayers,
  forEachElement, renderMapToDataUri,
} from './map/mapTileCapture.js';
export { createExportView } from './export/exportView.js';
export { createOverlayManager } from './items/overlayManager.js';
export {
  createAttributionImage, createBackgroundExportOverlays, createMapAttributionExportOverlays,
  createRequiredExportOverlays, renderExportOverlays,
} from './export/exportOverlays.js';
export { createImageExporter, loadExportPlugin, renderAndFinishExport } from './export/imageExporter.js';
export {
  appendFontFace, createSvgExportPlugin, createTestExportPlugin, embedFonts,
} from './export/svgExportPlugin.js';
export {
  addLinearGradient, appendImage, appendText, appendTriangle, CUT_OUT_CLIP_PATH_ID, cutOutClipPath,
  fontIconAsImage, imageBoxAttributes, positionAttributes,
} from './export/svgTextAndImages.js';
export {
  appendArc, appendBezier, appendCircle, appendLine, appendPath, appendRectangle,
  fillAttributes, outlineAttributes, rotationTransform, strokeAttributes,
} from './export/svgShapes.js';
export {
  arrayBufferToBase64, createSvgElement, SVG_FONT_FORMATS, SVG_NAMESPACE, WEB_SAFE_FONT_FAMILIES,
} from './export/svgElements.js';
export {
  checkFontFormat, EMBEDDABLE_FONT_FORMATS, EXPORT_ERRORS, FONT_DATA_URI_ENCODING, FONT_WARNINGS,
  GENERIC_FAMILY_ALIASES, loadFonts, PDF_STANDARD_FONTS, pushFontWarning, warnAboutFallbacks,
  wrapExportErrors,
} from './text/exportFonts.js';
export { createDeferredCallbacks } from './core/deferredCallbacks.js';
export {
  circularCutoutOf, highResSourceFor, imageTypeOf, invalidImageError, newImageRecord, toDataUri,
  UNASSIGNED_ATLAS_COORDINATES,
} from './chart/imageRecords.js';
export {
  applyTransfer, rerouteNeighbourLinks, resizeChangedCombos, validateTransferTargets,
} from './combos/comboTransfer.js';
export { createComboLayouts } from './combos/comboLayouts.js';
export { createDebugCanvas, createImageRecolourer } from './export/imageRecolouring.js';
export {
  chooseAtlasSize, downscaleFor, newTextureBank, packImageAtlas, prepareImages, renderGlyphToCanvas,
} from './webgl/textureAtlas.js';
export {
  ancestryDepth, anyIsCombo, collectDescendants, comboContents, findEnclosingCombo, leafNodeIdsOf,
} from './combos/comboQueries.js';
export { createComboLinkRouting } from './combos/comboLinkRouting.js';
export { createFadeAnimations } from './items/chartFadeAnimations.js';
export { createWaitSpinner } from './items/waitSpinner.js';
export { cubicBezierEase, defaultEase, linearEase } from './core/bezierEasing.js';
export { createLayoutOrchestrator } from './layout/infra/layoutOrchestrator.js';
export {
  decodeShifted, evaluationOverlayIdentifiers, EVALUATION_BORDER_OFFSETS,
  EVALUATION_FILL_OFFSETS, EVALUATION_WATERMARK_OFFSETS, OBFUSCATION_KEY,
} from './core/brandingStrings.js';
export {
  COLOUR_OPTIONS, createChartOptions, DEFAULT_AGGREGATE_LINKS, DEFAULT_CONTROL_COLOUR,
  defaultBand, defaultBands, defaultCombos, defaultDrag, defaultLinkStyle, defaultLogo,
  defaultNavigation, defaultOverview, defaultRendering, defaultTruncateLabels,
  OPTIONS_NEEDING_OVERLAY_UPDATE, OPTIONS_NEEDING_REDRAW, SIDE_EFFECTS_BY_OPTION,
} from './items/chartOptions.js';
export {
  createShadowColourMap, createShadowHitTester, MAX_SEARCH_STEPS, NOTHING_HIT,
} from './draggers/shadowHitTest.js';
export {
  buildComboNode,
  defaultArrangeName, defaultComboGlyph, geoPositionOf, initialiseComboNode, labelTextOf,
  newComboRecord, newLinkComboRecord, stringifyIds, styleTemplateFrom, toIdSet, uniqueId,
} from './combos/comboItemBuilders.js';
export {
  centredExtent, chainsHorizontally, continuesPreviousLine, groupHeight, groupWidth,
  horizontalAnchorOf, horizontalBucketOf, measureLabelBounds, mergeMaxMargins,
  remainingExtent, remainingHeight, remainingWidth, resolveLabelGroup, stretchAnchorOf,
  toLabelLineGroup, unitHeight, verticalAnchorOf, verticalBucketOf,
} from './items/labelMetrics.js';
export { createLabel } from './text/labelObject.js';
export { buildLabelWidgets } from './items/labelWidgets.js';
export { createNodeWidgetBuilder } from './items/nodeWidgetBuilder.js';
export { createChartViewportApi } from './chart/chartViewportApi.js';
export { applyCombosShorthand, clampOpacity, createChartItemsApi } from './chart/chartItemsApi.js';
export { createChartLifecycleApi } from './chart/chartLifecycleApi.js';
export { createChartExportApi } from './export/chartExportApi.js';
export { createChartExpandApi } from './chart/chartExpandApi.js';
export { assembleChartApi, chartApiNoop } from './chart/chartApiSurface.js';
export { createChartQueryHelpers } from './chart/chartQueryHelpers.js';
export { wireChartServices, wireDrawScheduling } from './chart/chartWiring.js';
export {
  CHART_PRIVATE_MEMBERS, CHART_PUBLIC_MEMBERS, CHART_SEAMS, createChartController,
} from './chart/chartApi.js';
export {
  buildStructuralGraph, groupByIdenticalNeighbourhood, LAYOUT_NAMES,
  LAYOUTS_WITH_CONSISTENT, LAYOUTS_WITH_FIXED, LAYOUTS_WITH_PACKING,
  layoutStructural, placeUnlessFixed,
} from './layout/infra/structuralLayout.js';

// deepMerge exports a generic isPlainObject; only the merge entry point is
// re-exported to keep the flat namespace clean.
export { mergeAll } from './core/deepMerge.js';

// Auto-fit label text: line splitting, word wrapping and the binary/linear
// font-size search used when a label must be squeezed into a fixed box.
export {
  truncateAndSplitLines, wrapLines, wrapLinesCached,
  findFittingFontSize, fittingFontSizeCached, clearFontSizeCaches,
} from './text/autoFitFontSize.js';

// Link end clipping: how far along a link each endpoint node's shape reaches,
// expressed as a fraction of the link's length.
export {
  toLinkSpace, bandExitFraction, rayExitFraction, boxBandExitFraction,
  circleExitFraction, shapesExitFraction, shapesExitFractionShrunkAndShifted,
  endpointClipFraction, endpointClipFractionShrunk,
} from './links/linkClipping.js';

// Link endpoints: clipping a straight link to its nodes, backing off for
// arrowheads, and recording label edit regions.
export {
  nodeDrawsBorderOrFill, tightModeInset, trimLinkEnds, backOffForArrowhead,
  joinPointUnusable, uprightTextAngle, accumulateEditRegion,
} from './links/linkEndpoints.js';

// The two leaf emitters shared by every link renderer: the zero-sized placeholder
// for an undrawable link, and a single fitted label.
export { emitHiddenLink, emitLinkLabel } from './links/linkPrimitives.js';

// Straight/Bezier link emission and the Bezier endpoint-clipping pipeline.
export {
  clipBezierToNodes, clipFractionWithProjectionLimit, findBezierEndpoint,
  measureBezierMidpoint, trimBezierControlPoints,
} from './links/bezierLinkGeometry.js';
export {
  buildBezierControlPoints, emitBezierLink, emitStraightLink, placeBezierAnchors,
} from './links/linkRendering.js';

// The private accessor smuggled through a chart's public `toString`.
export {
  INTERNAL_API_TOKEN, installInternalApiHandle, readInternalApi,
} from './chart/apiHandle.js';

// WebGL scene state, and the per-frame draw list built from it.
export { createWebglScene, buildDrawList } from './webgl/webglSceneState.js';

// The component builder: canvas, image store, controller and frame loop.
// Takes the three still-unported controllers as injected functions.
export { buildComponent, resetTabIndex } from './chart/componentBuilder.js';

// The WebGL renderer's view camera: a 4x4 column-major transform plus a zoom scalar,
// both uploaded directly to the shaders.
export { createWebglCamera } from './webgl/webglCamera.js';

// Link decorations, circular links, interaction, and partial large-controller recovery.
export { ICON_BOX_FACTOR, emitFontIcon, emitGlyph, emitGlyphRow } from './render/glyphRendering.js';
export {
  arcEndpointsInsideShape, arcEndpointsVisible, circleBoxAngles, circleCircleAngles,
  circleHorizontalSegmentAngles, circleVerticalSegmentAngles, foldTrimAngle, trimArcAngleToNode,
} from './links/arcLinkGeometry.js';
export { emitArcArrowhead, emitArcLink } from './links/arcLinkRendering.js';
export { createInteractionsController } from './input/interactionsController.js';
export {
  preventChartDoubleClick, preventNonMapDragStart, wireLeafletInput,
} from './input/leafletInput.js';
export { onceEvent } from './core/onceEvent.js';
export { createLeafletMapController } from './map/leafletMapController.js';
// Bubbles: the callout box with a tail that a link or node can carry.
export { buildBubbleDescriptor, emitBubble, emitBubbleTail, largestOf } from './render/bubbleRendering.js';
// The halo pass, shared by all three link shapes.
export { emitLinkHalos } from './links/arcLinkRendering.js';
// The item generator: the model's nodes and links turned into primitives.
// `animated` and `currentArrowLength` are injected — neither body survived; see the module.
export { createItemGenerator } from './items/itemGenerator.js';

// Event-silent adapter from combo layout requests to the ordinary dispatcher.
export { createComboLayoutAdapter } from './combos/comboLayoutAdapter.js';
// The viewport: pan, zoom, and the world/view transforms. `bA`'s written-off verdict reversed —
// 17 of its 45 API members were lost declarations and all but one are recovered; see the module.
export { createViewport } from './input/viewport.js';

// Slippy-map mode: the projected chart state, the Leaflet navigation wrapper, and the
// facade the chart API exposes as `chart.map()`.
export { createMapState } from './map/mapState.js';
export { createMapNavigation } from './map/mapNavigation.js';
export { createMapFacade } from './map/mapFacade.js';
// Style animation: colour preparation and the per-property interpolators.
// Verified by `cross-check.mjs`, a mutation-derived regression suite (see GAPS.md).
export {
  ANIMATABLE_PROPERTIES, PAINT_REBUILD_PROPERTIES, ENDPOINT_PROPERTIES, prepareStyleColours,
  prepareAnimationColours, interpolateStyleValue, interpolateDonutStyle,
  interpolateNestedStyle, styleChangeSeverity, PROPERTY_INTERPOLATORS,
} from './items/styleAnimation.js';
// Item shape descriptors and the restyle pass applied to a cached widget.
// Verified by `cross-check.mjs`.
export {
  makeCircleDescriptor, makeRectangleDescriptor, hasVisibleBorder, makeBorderDescriptor,
  makeHaloDescriptors, applyItemStyleToWidget,
} from './items/itemStyleRendering.js';
// Item enumeration and selection, and the mutable item model beneath them.
export {
  matchesItemScope, includeSelectedLinkEndpoints, selectLinksBetweenSelectedNodes,
  createItemSelection,
} from './items/itemSelection.js';
export { isFullyBackedOff, createItemModel } from './items/itemModel.js';
// Selection/hover state and property animation, plus link aggregation.
export { createSelectionAnimation } from './items/selectionAnimation.js';
export { createAggregateLinkManager } from './links/linkAggregation.js';
// The item/interaction controller: one closure owning the model, selection, widget caches,
// dirty tracking and the aggregation queue. Erased offset/reveal arithmetic and ten lost
// facade declarations are injected seams; see the module header.
export { PendingLinkAggregation, createInteractionController } from './input/interactionController.js';
// The WebGL renderer core: framebuffers, the draw loop, the shadow/overview/pixel passes.
// Its five shader programs live in the unported 26,000-27,999 region and are injected.
export { createWebglRendererCore } from './webgl/webglRendererCore.js';
// The renderer facade `componentBuilder` injects today — becomes a one-line import once the
// atlas store and buffer builder are ported.
export { createWebglRenderer } from './webgl/webglRenderer.js';

// Label placement: compass points, alignment resolution across a label stack, and the
// offsets each label ends up with.
export {
  COMPASS_ALIGNMENTS, alignOffset, positionLabel, stackLabelOffsets, marginOffset,
  labelId, indexedLabelId, labelSpecs, verticalLabelOffset, horizontalLabelOffset,
  resolveVertical, resolveHorizontal, resolveAlignment, stretchAxis,
} from './text/labelAlignment.js';
// Shader compilation, and the eight GLSL sources extracted from the artifact.
export {
  compileShader, linkProgram, linkShaderPair, resetGlBindings,
} from './webgl/shaderProgram.js';
export { SHADER_SOURCES } from './data/shaderSources.js';
// The five GLSL programs. Note `createTriangleShader` takes the scene, the other four take the context.
export {
  ARC_COLOUR_BYTES, ARC_CORE_FLOATS, ARC_POSITION_FLOATS, ARC_SHADOW_BYTES,
  BEZIER_VERTEX_FLOATS, LINE_VERTEX_FLOATS, TRIANGLE_COLOUR_BYTES, TRIANGLE_POSITION_FLOATS,
  TRIANGLE_SHADOW_BYTES, TRIANGLE_TEXTURE_FLOATS,
  createArcShader, createBezierShader, createLineShader,
  createRenderToTextureShader, createTriangleShader,
} from './webgl/webglShaders.js';

// Glyph placement: turning a compass point or an angle into an offset on a node's
// outline, for circles, rectangles and open combos.
export {
  growDirectionFor, circleEdgeOffset, rectEdgeOffset, compassGlyphOffset, glyphOffset,
  GLYPH_ID_SEPARATOR,
} from './text/glyphPlacement.js';
// Which glyphs a string needs, and which come from the emoji image atlas rather than the text atlas.
export { createGlyphResolver } from './webgl/atlasGlyphs.js';

// The ring of proportional coloured arcs drawn around a node.
export { describeDonut } from './render/donutRing.js';

// ---------------------------------------------------------------------------------------------
// Region 24,000-25,999: the time bar component. Earlier notes labelled the region "WebGL
// renderer"; only its first 90 lines are WebGL, and those (`$I`/`tE`/`nE`/`oE`) are exported
// above from `shaderProgram.js`, which the shader programs already depend on.
// ---------------------------------------------------------------------------------------------
// UTC date arithmetic, token-based date formatting, and the categorical palette.
export {
  TIME_UNIT, DAYS_IN_MONTH, DEFAULT_DATE_LOCALE, DATE_TOKEN_PATTERN, DATE_TOKEN_FORMATTERS,
  CATEGORY_PALETTE, DEFAULT_SLIDER_COLOUR, floorToMultiple, assertUnitInRange, daysInMonth,
  utcFieldsToLocalDate, truncateUtcTime, addUtcInterval, padToTwoDigits, formatUtcDate,
  toUtcTimestamp, darkenPalette,
} from './core/dateFormat.js';
// Time bar settings, the zoom-rate ladder, its primitive layers and histogram hit testing.
export {
  TIMEBAR_LAYER_DEFINITIONS, TimebarLayer, TIMEBAR_LINE_ID_PATTERN, TIMEBAR_BAR_LINE_ID,
  createTimebarOptions, createTimebarLayers, createSmoothAreaEmitter, histogramBarHitPoint,
  histogramLineHitPoint, normaliseTimebarLineId,
} from './timebar/timebarOptions.js';
// Time bar pointer, keyboard, gesture and wheel handling.
// Suffixed: the chart's own input handlers already own these names, and the two sets are not
// interchangeable — the time bar handlers take (event, timeBarContext).
export {
  bindTimeBarInput, createGestureZoom, pointerPairXExtent,
  handleClick as handleTimebarClick,
  handleContextMenu as handleTimebarContextMenu,
  handleDoubleClick as handleTimebarDoubleClick,
  handleDragEnd as handleTimebarDragEnd,
  handleDragMove as handleTimebarDragMove,
  handleDragStart as handleTimebarDragStart,
  handleGestureChange as handleTimebarGestureChange,
  handleGestureEnd as handleTimebarGestureEnd,
  handleGestureStart as handleTimebarGestureStart,
  handleKeyDown as handleTimebarKeyDown,
  handleKeyUp as handleTimebarKeyUp,
  handlePointerDown as handleTimebarPointerDown,
  handlePointerMove as handleTimebarPointerMove,
  handlePointerUp as handleTimebarPointerUp,
  handleWheel as handleTimebarWheel,
} from './timebar/timebarPointer.js';
// Time bar painting: bars, selection overlays, the smooth-area histogram and its Gaussian kernel.
export {
  SELECTION_LINE_ID_SEPARATOR, SMOOTH_SAMPLES_PER_BAR, createTimeBarDrawing, drawHistogramBars,
  drawSelectionArea, drawSelectionAreas, drawSelectionLine, drawSelectionLines,
  drawSmoothAreaHistogram, buildHistogram, buildSmoothArea, accumulateSmoothArea,
  buildGaussianKernel, collectGroupValues, createEmptyTotals, rangeHasMarkedItem,
  recordSelectionValues, sampleSmoothTotals,
} from './timebar/timebarDrawing.js';
// The time bar model (ranges, ticks, items, selection) and the controller that drives it.
export { createTimebarModel } from './timebar/timebarModel.js';
export { createTimebarController } from './timebar/timebarController.js';
// Packing quads and arcs into the WebGL vertex buffers. Two decoder-table recoveries; see the module.
export {
  ARC_SEGMENTS, ARC_SEGMENT_VERTICES, LINE_TYPE, QUAD_VERTICES,
  packArc, packArcPrimitive, packCircle, packQuad, shadowColourFor, shouldRebuildItem,
  writeArcColours, writeArcCore, writeArcPositions, writeArcShadow,
  writeQuadColours, writeQuadPositions, writeQuadShadow, writeQuadTexture,
} from './webgl/webglQuadPacking.js';

// Glyph widgets: the circle-or-pill shapes a node's glyphs draw as, the insets that
// place them, and the self-link anchor they displace.
export {
  describeGlyphWidget, glyphOffsetsAndSelfLink, describeNodeGlyphs, describeBubbleGlyphs,
} from './render/glyphWidgets.js';

// The guard every method on a destroyed chart is replaced with.
export { throwChartDestroyed } from './chart/chartRegistry.js';

// The time bar's composition root: the factory `componentBuilder` calls for a non-chart component.
export { createTimebarComponent, throwDestroyed } from './timebar/timebarComponent.js';
// ---------------------------------------------------------------------------------------------
// Region 26,000-27,999: WebGL vertex packing. Two sibling writer modules feed the same buffers —
// lines, beziers, images, icons and rectangles in one, glyph runs, arrowheads and triangles in the
// other — plus the atlas/layer controller that drives both.
// ---------------------------------------------------------------------------------------------
export {
  BEZIER_SEGMENTS, JOIN_FRACTION_MAX, LINE_CORNER_ALONG, LINE_CORNER_ACROSS,
  writeBezierPositions, writeBezierVertices, packBezierPrimitive, packTexturedQuad,
  packImagePrimitive, packFontIconPrimitive, writeLineVertices, packLinePrimitive,
  packRectangleQuad, packRectanglePrimitive,
} from './webgl/webglLineWriters.js';
export {
  buildTextAtlas, createAtlasBankContext, buildAtlasesForFonts, chooseAtlasTextureSize,
  measureFontGlyphRunWidth, layoutAndDrawAtlases, atlasContextForBank, drawFontGlyphs,
  layoutFontGlyphs, writeGlyphQuadTexture, writeTextQuads, packTextPrimitive,
  writeArrowheadArcShadow, writeArrowheadArcCore, writeArrowheadArcPositions,
  writeArrowheadArcColours, packArrowheadArc, writeArrowheadElement, packArrowhead,
  packTriangle, packTrianglePrimitive,
} from './webgl/webglPrimitiveWriters.js';
// The per-frame atlas and buffer controller, the font-icon atlas, and per-layer buffer state.
export {
  DEFAULT_PACKERS, UNPORTED_PACKERS, buildFontIconAtlas, chooseFontIconAtlasSize,
  createTextureUpdater, copyLayerDescriptor, createLayerState,
} from './webgl/webglAtlasLayers.js';
