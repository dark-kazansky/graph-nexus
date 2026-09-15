/**
 * Public surface of the refactored core.
 *
 * These modules are a clean-named port of the core of the minified `graphvizs`
 * bundle in ../test.js. Later rendering, export and chart subsystems are
 * incrementally exposed as their readable ports become available.
 */

export * from './constants.js';
export * from './events.js';
export * from './handlerRegistry.js';
export * from './coreUtils.js';
export * from './geometry.js';
export * from './color.js';
export * from './unicode.js';
export * from './bidiTypes.js';
export * from './bidi.js';
export * from './textMeasurement.js';
export * from './styleProperties.js';
export * from './random.js';
export * from './lazyIterators.js';
export * from './arrayOps.js';
export * from './itemNormalizer.js';
export * from './tensor.js';

// box.js exports deliberately generic names (create, copy, width, union, ...),
// so only the namespace is re-exported here. Import the module directly if you
// need the individual functions. Note `union` at this level is the union-find
// one from connectedComponents.js; the box version is `boxes.union`.
export { boxes } from './box.js';
export * from './quadtree.js';
export * from './vertexArrays.js';
export * from './graphTraversal.js';
export * from './graphMetrics.js';
export * from './connectedComponents.js';
export * from './propertyBags.js';
export * from './adjacencyGraph.js';
export * from './delaunay.js';
export * from './concavity.js';
export * from './binPacking.js';

// circlePacking also exports a `Solver`, which collides with binPacking's.
// Only the namespace is re-exported; import the module for the class.
export { InterleavingCircles, circlePacking } from './circlePacking.js';
export * from './enclosingCircle.js';
export * from './dbscan.js';
export * from './layoutMath.js';
export * from './layoutCommon.js';
export * from './phasedLayout.js';
export { DefaultSchedule, GroupPacking, createGroupPacking, diskPacking,
         GROUP_PACKING_DEFAULTS, COMBO_PACKING_DEFAULTS,
         OverlapRemoval, removeOverlaps } from './diskPacking.js';
export { RectPacking, createRectPacking, rectPacking, RECT_PACKING_DEFAULTS,
         PinLayout, createPin, pin } from './rectPacking.js';
export { createPack, createPackingStrategy, pack, PACKING_STRATEGIES,
         PACK_DEFAULTS, ADAPTIVE_PACKING_OVERRIDES } from './pack.js';
export { ForceDirected, GroupEngine, createForceDirected, forceDirected,
         FORCE_DIRECTED_DEFAULTS, unbiasedMoment, biasedRepulsionKernel,
         attractionKernel, edgeReweightingKernel, createVertexState,
         createEdgeState, createClusterState, createSharedEdgeState,
         Schedule as ForceDirectedSchedule } from './forceDirected.js';
export { LinkRelaxation, createLinkRelaxation, linkRelaxation,
         LINK_RELAXATION_DEFAULTS } from './linkRelaxation.js';
export { OrganicLayout, createOrganic, organic, OrganicPhase,
         INITIALISATION_MODES, ORGANIC_DEFAULTS } from './organic.js';
export { Lens, LensSchedule, createLens, createLensPhase, lens, LENS_DEFAULTS,
         LENS_PHASE_DEFAULTS, lensRepulsionKernel, analysisProps } from './lens.js';
export { AdaptiveProxy, SetTimeoutRunner, LayoutName, createLayout, layouts }
  from './layoutRunner.js';
export * from './analysisGraph.js';
export { betweenness } from './betweenness.js';
export { dijkstra, distances, closeness } from './shortestPath.js';
export { clusters, weightedDegrees } from './clusters.js';
export { eigenCentrality } from './eigenCentrality.js';
export { createAnalysisCache, createAnalysisModel } from './analysisCache.js';
export { kCores, pageRank } from './nodeRanking.js';
export { linkIdsBetween, markLinks, neighbourLinks, neighbours } from './neighbours.js';
export { shortestPaths } from './shortestPaths.js';
export { createGraphAnalysis, createNullGraphAnalysis } from './graphAnalysis.js';
export { createStandaloneAnalysis } from './standaloneAnalysis.js';
export {
  detailForScale, firstNumberIn, rampAt, resolveContainer, sizeCanvasToContainer,
} from './canvasSizing.js';
export {
  PointerInput, buttonIndexFor, createGestureState, createPointerState,
  elementRelativePoint, platformCtrlKey, preventDefault, updatePointerState,
} from './pointerInput.js';
export { DEFAULT_REDRAW_QUALITY, createDrawScheduler } from './drawScheduler.js';
export { NUDGE_LIMITS, createIconAlignmentStore } from './iconAlignment.js';
export {
  createShapeList, isOutsideViewport, transformPointByAnchor, transformRectByAnchor,
  transformSegmentByAnchor,
} from './anchorTransforms.js';
export {
  flowOffset, resolveStrokePattern, solveDashPattern, solveFlowPattern,
} from './dashPatterns.js';
export {
  COARSE_QUADRATURE, FINE_QUADRATURE, FINE_SAMPLE_COUNT, bezierLength,
  coarseSegmentDeltaAt, evaluateAcrossSplit, evaluateCubic, evaluateCubicDerivative,
  fineSegmentDeltaAt, remapThroughMidpoint, splitCubic,
} from './bezierMath.js';
export {
  arcGradient, buildArcSegments, interpolateColourRamp, pointOnCircle, renderArc,
} from './arcRendering.js';
export {
  buildBezierGradients, buildTangentGradient, projectOntoRay, renderBezier,
} from './bezierRendering.js';
export {
  buildRoundedRectPath, renderCircle, resolveBorderWidth, resolveFillAndStroke,
} from './shapeRendering.js';
export {
  forgetChart, getCorsAdapter, imageBasePath, nextComponentId, privateCharts,
  publicCharts, renderingMode, setCorsAdapter,
} from './chartRegistry.js';
export {
  addDocumentListeners, addListener, callFirstAvailable, elementPageOffset,
  firstDefinedDocumentFlag, fullScreenCapable, hasCanvas2d, hasDashedLineSupport,
  installFullscreenChangeListener, isFullscreenElement, notifyFullscreenChange,
  pointerPagePosition, requestFullscreen, toggleFullScreen,
} from './browserSupport.js';
export {
  create, createChart, createOne, isDomElement, missingElementError,
  normaliseDefinition, reportMissingElement, throwMissingElement,
} from './componentFactory.js';
export {
  disableWebgl, getWebglContext, resetWebglProbe, webglDriverInfo, webglSupported,
} from './webglSupport.js';
export { createComponent, instantiateComponent } from './componentInstantiation.js';
export {
  BUILD_LICENCE, BUILD_VERSION, info, paths, setSize, webglDiagnostics,
} from './chartControl.js';
export {
  CHART_METHODS, NESTED_ASYNC_METHODS, NESTED_FACTORIES, adaptChartResult,
  lastArgIsCallback, withCallbacks,
} from './callbackAdapter.js';
export {
  rectBounds, renderCustomShape, renderImage, renderLine, renderRect,
} from './rectRendering.js';
export {
  PRIMITIVE_RENDERERS, createUnboundedViewport, renderPrimitive, renderText,
  renderTriangle,
} from './primitiveRenderers.js';
export { drawLayers, setPrimitiveRenderer } from './drawLoop.js';
export {
  addGradientStop, applyDash, beginRotation, createGradient, drawCircle, drawImage,
  drawRect, drawRoundedRect, drawText, drawTriangle, resetDash, resolveStyle,
  strokeArc, strokeBezier, strokeLine, strokePath,
} from './canvas2dBackend.js';
export {
  CANVAS_2D_HANDLERS, clearCanvas, compositeCanvas, createOffscreenContext, drawToCanvas,
} from './canvasRenderer.js';
export {
  anchorOffset, circleContainsPoint, circleContainsRect, primitiveBounds,
} from './primitiveBounds.js';
export { FLOATS_PER_ANCHOR, createAnchorBuffer, textureDimensionFor } from './anchorBuffer.js';
export {
  drawCircleHandle, drawHandlesForPrimitive, drawResizeHandles, drawSquareHandle,
} from './selectionHandles.js';
export { createLinkedList } from './linkedList.js';
export { createGroup, createGroupTree } from './groupTree.js';
export {
  applyCssGradient, paintBackgroundColour, paintBackgroundGradient,
} from './backgroundPaint.js';
export {
  makeArcBuilder, makeBezierBuilder, makeCircleBuilder, makeImageBuilder,
  makeLineBuilder, makeRectBuilder, makeTextBuilder, makeTriangleBuilder,
} from './primitiveFactory.js';
export { EXTRAS_LIST_ID, createPrimitiveLayers } from './primitiveLayers.js';
export {
  ALL_LAYER_FLAGS, LAYER, LAYER_FLAGS, SEGMENT_CONTENT_LAYERS, SELECTION_BORDER_FOR,
  createLayerStack,
} from './layerStack.js';
export {
  BASE_RADIUS, DEFAULT_NODE_RADIUS, DUMMY_ID_PATTERN, DUMMY_ID_PREFIX, LINK_LENGTH_MODES,
  asRect, bodyRadiusAndHeight, boxCentre, boxCorners, buildAdjacencyMap, clampTightness,
  defaultDummyBounds, jitterPositions, nodeLayoutWidth, splitIntoComponents,
} from './layoutGeometry.js';
export {
  DETAIL, boundsOfCachedBoxes, boundsOfNodes, centreOfNodes, createNodeMetrics,
  nodeBodyRadius, nodeBox, nodeBoxAt, nodeCircle, nodeLayoutHeight,
} from './nodeMetrics.js';
export {
  GROUP_SHAPE, assignLegacyRadii, enclosingCircleOf, sizeAndCentre, sizeAround,
  tightnessToSpacing,
} from './layoutSizing.js';
export {
  NODE_SHAPE, cornerRadiiToPadding, createHaloScratch, effectiveScaleFactor, hasUsableDimensions,
  isOpenCombo, resolveNodeShape, writeHaloBounds,
} from './nodeShape.js';
export { withItemLayer } from './itemLayerScope.js';
export { roundedRectRegions } from './hitRegions.js';
export { parseSubId } from './subItemIds.js';
export { createItemEvent, createKeyEvent, createPointerEvent } from './eventPayloads.js';
export {
  dragDelta, fireDragOver, handleDragMove, maybeScrollDuringDrag, panAtBoundaryEnabled,
  setHitTestingDisabled,
} from './dragInteraction.js';
export { createLinkDragger } from './createLinkDragger.js';
export { linkOffsetDragger } from './linkOffsetDragger.js';
export { panDragger } from './panDragger.js';
export { marqueeDragger } from './marqueeDragger.js';
export {
  alsoDragFromLegacyRequest, comboParentsOf, nodeMoveDragger,
} from './nodeMoveDragger.js';
export { viewPanDragger } from './viewPanDragger.js';
export {
  GLYPH_BORDER_RADIUS_STEPS, GLYPH_MIN_SCALE, effectiveScale, glyphBorderColour, glyphContent,
  glyphRadius, glyphStyle,
} from './glyphSizing.js';
export {
  COMBO_ID_PREFIX, COMBO_LINK_ID_PREFIX, HALF_PI, TWO_PI, paddingMultiplier,
} from './comboPacking.js';
export { createComboConcentricLayout } from './comboConcentricLayout.js';
export {
  emptyAdaptiveState, makeLayoutCompletionHandler, runLayoutAsync, runLayoutSync,
} from './layoutDrivers.js';
export {
  LENS_BASE, PACKING_PADDING, buildFixedGroupProperties, buildLayoutProperties,
} from './layoutProperties.js';
export { createLayoutFactory } from './layoutFactory.js';
export { gridPlacement, ringPlacement } from './gridPlacement.js';
export {
  knownIds, placeShell, radialPlacement, translateArranged,
} from './radialPlacement.js';
export { arrange, tidyArrange } from './arrange.js';
export {
  ARROW_AXIS_RATIO, ARROW_HALF_ANGLE, ARROW_SIZES, arrowLength, emitArrowhead,
} from './arrowheads.js';
export { createLayoutGraphBuilder } from './layoutGraphBuilder.js';
export {
  accumulateCharge, applyRepulsion, insertPoint, makeQuadNode, visitQuadtree,
} from './nbodyRepulsion.js';
export {
  applyAttraction, integrateNode, layoutParameters, orientToFurthest, runIterations,
  runOrganicAsync, runOrganicSync, separateEdgeEnds, separatePair, vertexBoxes,
} from './organicLayout.js';
export {
  collapseUnpinnedToCentre, runOrganicComponents,
} from './organicOrchestrator.js';
export {
  assignTreePositions, assignTreeX, assignTreeY, levelCount, levelMetrics,
  neighboursAtLevel, orientationTransform, xExtent,
} from './treeLayout.js';
export {
  createGridArranger, gridDimensions, normaliseGridShape, visitExpandingGroups,
} from './gridArranger.js';
export {
  buildDirectedAdjacency, buildIncidence, enumerateCycles, findCyclicSubgraph,
} from './cycleDetection.js';
export {
  chooseEdgesToReverse, makeAcyclic, reverseEdges, weakestDirectedEdge,
} from './cycleRemoval.js';
export { assignLevelsByPeeling } from './layerAssignment.js';
export { inferEdgeDirections } from './edgeDirection.js';
export {
  addBothEnds, assignLevelsToComponents, buildTightTree, cutValueAndTailSegment,
  findNegativeCutEdge, growTightTree, layerComponent, normaliseLevels, optimiseLayering,
  seedTightTree, setInTree,
} from './networkSimplex.js';
export {
  assignCustomLevels, assignLevelsFromProperty, buildLevelIndexMap,
} from './customLevels.js';
export { assignLevels, assignLevelsByDistance } from './distanceLevels.js';
export { createDummyInserter } from './dummyChains.js';
export { insertDummiesForEdges, reconnectOrphans } from './dummyInsertion.js';
export { arrangeGroupMembers, createGroupNode } from './nodeGrouping.js';
export { mergeTwins } from './twinMerging.js';
export {
  applyOrientation, groupByComponentAndLevel, layoutRadial, meanRealNodeRadius,
} from './radialHierarchy.js';
export { layoutHierarchy } from './hierarchyLayout.js';
export { poolLevelsAcrossComponents, shiftedX } from './sequentialAlignment.js';
export {
  alignOnePass, alignToMedianNeighbour, assignHorizontalCoordinates, assignOneCorner,
  placeBlock, sizeSplitFor,
} from './brandesKopf.js';
export {
  assignVerticalCoordinates, gapBetweenLevels, levelExtents,
} from './sequentialVertical.js';
export {
  distributeGroupPosition, spaceAndPackComponents, spaceLevelsEqually, spaceLevelsJustified,
} from './sequentialSpacing.js';
export {
  ALIGNED_SPACING, buildLevelStructure, compactOrderPositions, EXTENT_READERS_BY_DIRECTION,
  initialiseLevelAdjacency, measureExtents, runSequentialCoordinates, SEQUENTIAL_LAYOUT_NAME,
} from './sequentialStructure.js';
export { dummyChainEndpoints, findRealChainEnd } from './dummyChainEnds.js';
export {
  compareNeighbourSets, countCrossingsBetweenLevels, countCrossingsWeighted,
  sortEdgesByEndpointOrder,
} from './crossingCount.js';
export { orderLevelByBarycenter } from './barycenterOrdering.js';
export { refineAllLevelsBySwaps, refineLevelBySwaps } from './crossingReduction.js';
export { reduceCrossingsBySweeping } from './crossingSweep.js';
export {
  orderComponentsByPosition, partitionComponentsForPacking,
} from './componentOrdering.js';
export {
  applyOrientationToLevels, assignInternalLinkOffsets, ORIENTATIONS, toNonNegativeNumber,
} from './internalLinkDetours.js';
export { adaptiveStateFor, layoutSequential } from './sequentialLayout.js';
export {
  createLayoutDispatcher, reconcilePackingAndTidy,
} from './layoutDispatcher.js';
export { ADAPT_MODES, addMissing, normaliseAdaptMode } from './comboHelpers.js';
export { createComboPendingChanges } from './comboPendingChanges.js';
export {
  chooseDraggerKind, createDragger, HANDLE_EDGES, handleEdgesFor, linkIsPathRouted,
  resizeDragger, resizeSubIdOf,
} from './resizeDragger.js';
export {
  applyGesture, defaultDragOptions, draggerForRequestedType, handleClick,
  handleContextMenu, handleDoubleClick, handleDragStart, handlePointerDown,
  handlePointerUp, inertDragger, stopDragAndReadZoom, updateSelectionFromClick,
} from './pointerHandlers.js';
export {
  handleKeyDown, handleKeyUp, KEY, NUDGE_DISTANCE, removableSelection,
} from './keyboardHandlers.js';
export { CURSOR_ASSETS, CURSOR_ASSET_NAMES } from './cursorAssets.js';
export {
  createWheelEvent, cursorForItem, GRAB_CURSOR, handleHoverMove, handlePointerMoveRaw,
  handlePointerUpEvent, handleWheel, wireInputHandlers,
} from './inputWiring.js';
export {
  createAnimation, createAnimationRunner, createTween,
} from './animationQueue.js';
export {
  applyChildPositions, comboPadding, countVisibleLeaves, glyphAllowance, padByInsets,
} from './comboGeometry.js';
export { createImageStore, defaultImageFactory } from './imageStore.js';
export { arcPath, pathFromPoints, roundedRectanglePath } from './svgPaths.js';
export { drawSmoothArea } from './canvasSmoothArea.js';
export {
  clipShapeBounds, collapseDegenerateHalf, isTooShortForDecoration,
} from './linkGeometry.js';
export { applyFormatOptions, drawExportBackground } from './exportSetup.js';
export { createImageExportPlugin } from './imageExportPlugin.js';
export {
  createPdfExportPlugin, loadPdfFonts, preparePdfDocument,
  drawImage as pdfDrawImage,
} from './pdfExportPlugin.js';
export {
  containsEmoji, EMOJI_CODEPOINT_RANGES, isEmojiCharacter,
} from './emojiRanges.js';
export {
  drawEmoji, drawFontIcon, drawGlyphAsImage,
  drawLine as pdfDrawLine,
  drawPath as pdfDrawPath,
  drawText as pdfDrawText,
  drawTriangle as pdfDrawTriangle,
} from './pdfText.js';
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
} from './pdfShapes.js';
export {
  accumulateTranslate, captureMapLayers, captureOverlays, captureTiles, drawCapturedMapLayers,
  forEachElement, renderMapToDataUri,
} from './mapTileCapture.js';
export { createExportView } from './exportView.js';
export { createOverlayManager } from './overlayManager.js';
export {
  createAttributionImage, createBackgroundExportOverlays, createMapAttributionExportOverlays,
  createRequiredExportOverlays, renderExportOverlays,
} from './exportOverlays.js';
export { createImageExporter, loadExportPlugin, renderAndFinishExport } from './imageExporter.js';
export {
  appendFontFace, createSvgExportPlugin, createTestExportPlugin, embedFonts,
} from './svgExportPlugin.js';
export {
  addLinearGradient, appendImage, appendText, appendTriangle, CUT_OUT_CLIP_PATH_ID, cutOutClipPath,
  fontIconAsImage, imageBoxAttributes, positionAttributes,
} from './svgTextAndImages.js';
export {
  appendArc, appendBezier, appendCircle, appendLine, appendPath, appendRectangle,
  fillAttributes, outlineAttributes, rotationTransform, strokeAttributes,
} from './svgShapes.js';
export {
  arrayBufferToBase64, createSvgElement, SVG_FONT_FORMATS, SVG_NAMESPACE, WEB_SAFE_FONT_FAMILIES,
} from './svgElements.js';
export {
  checkFontFormat, EMBEDDABLE_FONT_FORMATS, EXPORT_ERRORS, FONT_DATA_URI_ENCODING, FONT_WARNINGS,
  GENERIC_FAMILY_ALIASES, loadFonts, PDF_STANDARD_FONTS, pushFontWarning, warnAboutFallbacks,
  wrapExportErrors,
} from './exportFonts.js';
export { createDeferredCallbacks } from './deferredCallbacks.js';
export {
  circularCutoutOf, highResSourceFor, imageTypeOf, invalidImageError, newImageRecord, toDataUri,
  UNASSIGNED_ATLAS_COORDINATES,
} from './imageRecords.js';
export {
  applyTransfer, rerouteNeighbourLinks, resizeChangedCombos, validateTransferTargets,
} from './comboTransfer.js';
export { createComboLayouts } from './comboLayouts.js';
export { createDebugCanvas, createImageRecolourer } from './imageRecolouring.js';
export {
  chooseAtlasSize, downscaleFor, newTextureBank, packImageAtlas, prepareImages, renderGlyphToCanvas,
} from './textureAtlas.js';
export {
  ancestryDepth, anyIsCombo, collectDescendants, comboContents, findEnclosingCombo, leafNodeIdsOf,
} from './comboQueries.js';
export { createComboLinkRouting } from './comboLinkRouting.js';
export { createFadeAnimations } from './chartFadeAnimations.js';
export { createWaitSpinner } from './waitSpinner.js';
export { cubicBezierEase, defaultEase, linearEase } from './bezierEasing.js';
export { createLayoutOrchestrator } from './layoutOrchestrator.js';
export {
  decodeShifted, evaluationOverlayIdentifiers, EVALUATION_BORDER_OFFSETS,
  EVALUATION_FILL_OFFSETS, EVALUATION_WATERMARK_OFFSETS, OBFUSCATION_KEY,
} from './brandingStrings.js';
export {
  COLOUR_OPTIONS, createChartOptions, DEFAULT_AGGREGATE_LINKS, DEFAULT_CONTROL_COLOUR,
  defaultBand, defaultBands, defaultCombos, defaultDrag, defaultLinkStyle, defaultLogo,
  defaultNavigation, defaultOverview, defaultRendering, defaultTruncateLabels,
  OPTIONS_NEEDING_OVERLAY_UPDATE, OPTIONS_NEEDING_REDRAW, SIDE_EFFECTS_BY_OPTION,
} from './chartOptions.js';
export {
  createShadowColourMap, createShadowHitTester, MAX_SEARCH_STEPS, NOTHING_HIT,
} from './shadowHitTest.js';
export {
  buildComboNode,
  defaultArrangeName, defaultComboGlyph, geoPositionOf, initialiseComboNode, labelTextOf,
  newComboRecord, newLinkComboRecord, stringifyIds, styleTemplateFrom, toIdSet, uniqueId,
} from './comboItemBuilders.js';
export {
  centredExtent, chainsHorizontally, continuesPreviousLine, groupHeight, groupWidth,
  horizontalAnchorOf, horizontalBucketOf, measureLabelBounds, mergeMaxMargins,
  remainingExtent, remainingHeight, remainingWidth, resolveLabelGroup, stretchAnchorOf,
  toLabelLineGroup, unitHeight, verticalAnchorOf, verticalBucketOf,
} from './labelMetrics.js';
export { createLabel } from './labelObject.js';
export { buildLabelWidgets } from './labelWidgets.js';
export { createNodeWidgetBuilder } from './nodeWidgetBuilder.js';
export { createChartViewportApi } from './chartViewportApi.js';
export { applyCombosShorthand, clampOpacity, createChartItemsApi } from './chartItemsApi.js';
export { createChartLifecycleApi } from './chartLifecycleApi.js';
export { createChartExportApi } from './chartExportApi.js';
export { createChartExpandApi } from './chartExpandApi.js';
export { assembleChartApi, chartApiNoop } from './chartApiSurface.js';
export { createChartQueryHelpers } from './chartQueryHelpers.js';
export { wireChartServices, wireDrawScheduling } from './chartWiring.js';
export {
  CHART_PRIVATE_MEMBERS, CHART_PUBLIC_MEMBERS, CHART_SEAMS, createChartController,
} from './chartApi.js';
export {
  buildStructuralGraph, groupByIdenticalNeighbourhood, LAYOUT_NAMES,
  LAYOUTS_WITH_CONSISTENT, LAYOUTS_WITH_FIXED, LAYOUTS_WITH_PACKING,
  layoutStructural, placeUnlessFixed,
} from './structuralLayout.js';

// deepMerge exports a generic isPlainObject; only the merge entry point is
// re-exported to keep the flat namespace clean.
export { mergeAll } from './deepMerge.js';

// Auto-fit label text: line splitting, word wrapping and the binary/linear
// font-size search used when a label must be squeezed into a fixed box.
export {
  truncateAndSplitLines, wrapLines, wrapLinesCached,
  findFittingFontSize, fittingFontSizeCached, clearFontSizeCaches,
} from './autoFitFontSize.js';

// Link end clipping: how far along a link each endpoint node's shape reaches,
// expressed as a fraction of the link's length.
export {
  toLinkSpace, bandExitFraction, rayExitFraction, boxBandExitFraction,
  circleExitFraction, shapesExitFraction, shapesExitFractionShrunkAndShifted,
  endpointClipFraction, endpointClipFractionShrunk,
} from './linkClipping.js';

// Link endpoints: clipping a straight link to its nodes, backing off for
// arrowheads, and recording label edit regions.
export {
  nodeDrawsBorderOrFill, tightModeInset, trimLinkEnds, backOffForArrowhead,
  joinPointUnusable, uprightTextAngle, accumulateEditRegion,
} from './linkEndpoints.js';

// The two leaf emitters shared by every link renderer: the zero-sized placeholder
// for an undrawable link, and a single fitted label.
export { emitHiddenLink, emitLinkLabel } from './linkPrimitives.js';

// Straight/Bezier link emission and the Bezier endpoint-clipping pipeline.
export {
  clipBezierToNodes, clipFractionWithProjectionLimit, findBezierEndpoint,
  measureBezierMidpoint, trimBezierControlPoints,
} from './bezierLinkGeometry.js';
export {
  buildBezierControlPoints, emitBezierLink, emitStraightLink, placeBezierAnchors,
} from './linkRendering.js';

// The private accessor smuggled through a chart's public `toString`.
export {
  INTERNAL_API_TOKEN, installInternalApiHandle, readInternalApi,
} from './apiHandle.js';

// WebGL scene state, and the per-frame draw list built from it.
export { createWebglScene, buildDrawList } from './webglSceneState.js';

// The component builder: canvas, image store, controller and frame loop.
// Takes the three still-unported controllers as injected functions.
export { buildComponent, resetTabIndex } from './componentBuilder.js';

// The WebGL renderer's view camera: a 4x4 column-major transform plus a zoom scalar,
// both uploaded directly to the shaders.
export { createWebglCamera } from './webglCamera.js';

// Link decorations, circular links, interaction, and partial large-controller recovery.
export { ICON_BOX_FACTOR, emitFontIcon, emitGlyph, emitGlyphRow } from './glyphRendering.js';
export {
  arcEndpointsInsideShape, arcEndpointsVisible, circleBoxAngles, circleCircleAngles,
  circleHorizontalSegmentAngles, circleVerticalSegmentAngles, foldTrimAngle, trimArcAngleToNode,
} from './arcLinkGeometry.js';
export { emitArcArrowhead, emitArcLink } from './arcLinkRendering.js';
export { createInteractionsController } from './interactionsController.js';
export {
  preventChartDoubleClick, preventNonMapDragStart, wireLeafletInput,
} from './leafletInput.js';
export { onceEvent } from './onceEvent.js';
export { createLeafletMapController } from './leafletMapController.js';
// Bubbles: the callout box with a tail that a link or node can carry.
export { buildBubbleDescriptor, emitBubble, emitBubbleTail, largestOf } from './bubbleRendering.js';
// The halo pass, shared by all three link shapes.
export { emitLinkHalos } from './arcLinkRendering.js';
// The item generator: the model's nodes and links turned into primitives.
// `animated` and `currentArrowLength` are injected — neither body survived; see the module.
export { createItemGenerator } from './itemGenerator.js';

// Event-silent adapter from combo layout requests to the ordinary dispatcher.
export { createComboLayoutAdapter } from './comboLayoutAdapter.js';
// The viewport: pan, zoom, and the world/view transforms. `bA`'s written-off verdict reversed —
// 17 of its 45 API members were lost declarations and all but one are recovered; see the module.
export { createViewport } from './viewport.js';

// Slippy-map mode: the projected chart state, the Leaflet navigation wrapper, and the
// facade the chart API exposes as `chart.map()`.
export { createMapState } from './mapState.js';
export { createMapNavigation } from './mapNavigation.js';
export { createMapFacade } from './mapFacade.js';
// Style animation: colour preparation and the per-property interpolators.
// Verified by `cross-check.mjs`, a mutation-derived regression suite (see GAPS.md).
export {
  ANIMATABLE_PROPERTIES, PAINT_REBUILD_PROPERTIES, ENDPOINT_PROPERTIES, prepareStyleColours,
  prepareAnimationColours, interpolateStyleValue, interpolateDonutStyle,
  interpolateNestedStyle, styleChangeSeverity, PROPERTY_INTERPOLATORS,
} from './styleAnimation.js';
// Item shape descriptors and the restyle pass applied to a cached widget.
// Verified by `cross-check.mjs`.
export {
  makeCircleDescriptor, makeRectangleDescriptor, hasVisibleBorder, makeBorderDescriptor,
  makeHaloDescriptors, applyItemStyleToWidget,
} from './itemStyleRendering.js';
// Item enumeration and selection, and the mutable item model beneath them.
export {
  matchesItemScope, includeSelectedLinkEndpoints, selectLinksBetweenSelectedNodes,
  createItemSelection,
} from './itemSelection.js';
export { isFullyBackedOff, createItemModel } from './itemModel.js';
// Selection/hover state and property animation, plus link aggregation.
export { createSelectionAnimation } from './selectionAnimation.js';
export { createAggregateLinkManager } from './linkAggregation.js';
// The item/interaction controller: one closure owning the model, selection, widget caches,
// dirty tracking and the aggregation queue. Erased offset/reveal arithmetic and ten lost
// facade declarations are injected seams; see the module header.
export { PendingLinkAggregation, createInteractionController } from './interactionController.js';
// The WebGL renderer core: framebuffers, the draw loop, the shadow/overview/pixel passes.
// Its five shader programs live in the unported 26,000-27,999 region and are injected.
export { createWebglRendererCore } from './webglRendererCore.js';
// The renderer facade `componentBuilder` injects today — becomes a one-line import once the
// atlas store and buffer builder are ported.
export { createWebglRenderer } from './webglRenderer.js';

// Label placement: compass points, alignment resolution across a label stack, and the
// offsets each label ends up with.
export {
  COMPASS_ALIGNMENTS, alignOffset, positionLabel, stackLabelOffsets, marginOffset,
  labelId, indexedLabelId, labelSpecs, verticalLabelOffset, horizontalLabelOffset,
  resolveVertical, resolveHorizontal, resolveAlignment, stretchAxis,
} from './labelAlignment.js';
// Shader compilation, and the eight GLSL sources extracted from the artifact.
export {
  compileShader, linkProgram, linkShaderPair, resetGlBindings,
} from './shaderProgram.js';
export { SHADER_SOURCES } from './data/shaderSources.js';
// The five GLSL programs. Note `createTriangleShader` takes the scene, the other four take the context.
export {
  ARC_COLOUR_BYTES, ARC_CORE_FLOATS, ARC_POSITION_FLOATS, ARC_SHADOW_BYTES,
  BEZIER_VERTEX_FLOATS, LINE_VERTEX_FLOATS, TRIANGLE_COLOUR_BYTES, TRIANGLE_POSITION_FLOATS,
  TRIANGLE_SHADOW_BYTES, TRIANGLE_TEXTURE_FLOATS,
  createArcShader, createBezierShader, createLineShader,
  createRenderToTextureShader, createTriangleShader,
} from './webglShaders.js';

// Glyph placement: turning a compass point or an angle into an offset on a node's
// outline, for circles, rectangles and open combos.
export {
  growDirectionFor, circleEdgeOffset, rectEdgeOffset, compassGlyphOffset, glyphOffset,
  GLYPH_ID_SEPARATOR,
} from './glyphPlacement.js';
// Which glyphs a string needs, and which come from the emoji image atlas rather than the text atlas.
export { createGlyphResolver } from './atlasGlyphs.js';

// The ring of proportional coloured arcs drawn around a node.
export { describeDonut } from './donutRing.js';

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
} from './dateFormat.js';
// Time bar settings, the zoom-rate ladder, its primitive layers and histogram hit testing.
export {
  TIMEBAR_LAYER_DEFINITIONS, TimebarLayer, TIMEBAR_LINE_ID_PATTERN, TIMEBAR_BAR_LINE_ID,
  createTimebarOptions, createTimebarLayers, createSmoothAreaEmitter, histogramBarHitPoint,
  histogramLineHitPoint, normaliseTimebarLineId,
} from './timebarOptions.js';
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
} from './timebarPointer.js';
// Time bar painting: bars, selection overlays, the smooth-area histogram and its Gaussian kernel.
export {
  SELECTION_LINE_ID_SEPARATOR, SMOOTH_SAMPLES_PER_BAR, createTimeBarDrawing, drawHistogramBars,
  drawSelectionArea, drawSelectionAreas, drawSelectionLine, drawSelectionLines,
  drawSmoothAreaHistogram, buildHistogram, buildSmoothArea, accumulateSmoothArea,
  buildGaussianKernel, collectGroupValues, createEmptyTotals, rangeHasMarkedItem,
  recordSelectionValues, sampleSmoothTotals,
} from './timebarDrawing.js';
// The time bar model (ranges, ticks, items, selection) and the controller that drives it.
export { createTimebarModel } from './timebarModel.js';
export { createTimebarController } from './timebarController.js';
// Packing quads and arcs into the WebGL vertex buffers. Two decoder-table recoveries; see the module.
export {
  ARC_SEGMENTS, ARC_SEGMENT_VERTICES, LINE_TYPE, QUAD_VERTICES,
  packArc, packArcPrimitive, packCircle, packQuad, shadowColourFor, shouldRebuildItem,
  writeArcColours, writeArcCore, writeArcPositions, writeArcShadow,
  writeQuadColours, writeQuadPositions, writeQuadShadow, writeQuadTexture,
} from './webglQuadPacking.js';

// Glyph widgets: the circle-or-pill shapes a node's glyphs draw as, the insets that
// place them, and the self-link anchor they displace.
export {
  describeGlyphWidget, glyphOffsetsAndSelfLink, describeNodeGlyphs, describeBubbleGlyphs,
} from './glyphWidgets.js';

// The guard every method on a destroyed chart is replaced with.
export { throwChartDestroyed } from './chartRegistry.js';

// The time bar's composition root: the factory `componentBuilder` calls for a non-chart component.
export { createTimebarComponent, throwDestroyed } from './timebarComponent.js';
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
} from './webglLineWriters.js';
export {
  buildTextAtlas, createAtlasBankContext, buildAtlasesForFonts, chooseAtlasTextureSize,
  measureFontGlyphRunWidth, layoutAndDrawAtlases, atlasContextForBank, drawFontGlyphs,
  layoutFontGlyphs, writeGlyphQuadTexture, writeTextQuads, packTextPrimitive,
  writeArrowheadArcShadow, writeArrowheadArcCore, writeArrowheadArcPositions,
  writeArrowheadArcColours, packArrowheadArc, writeArrowheadElement, packArrowhead,
  packTriangle, packTrianglePrimitive,
} from './webglPrimitiveWriters.js';
// The per-frame atlas and buffer controller, the font-icon atlas, and per-layer buffer state.
export {
  DEFAULT_PACKERS, UNPORTED_PACKERS, buildFontIconAtlas, chooseFontIconAtlasSize,
  createTextureUpdater, copyLayerDescriptor, createLayerState,
} from './webglAtlasLayers.js';
