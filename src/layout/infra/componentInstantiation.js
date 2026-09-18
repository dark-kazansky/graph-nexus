/**
 * Renderer selection and component instantiation — the bottom of the creation
 * pipeline.
 *
 * `createComponent` decides between the WebGL and canvas renderers and then hands
 * off to `instantiateComponent`, which builds the component and registers it.
 *
 * DEVIATION (GAPS.md §4): `buildComponent` is taken as an injected argument rather than
 * imported, matching the approach already used in `componentFactory.js`.
 *
 * UPDATE: the builder itself (`RS`) is now ported, as `componentBuilder.js`, and so are all three of the
 * controllers it needs. The injection is kept anyway, for a reason that has changed: the chart controller
 * (`VI`) deliberately has **no single module to import** — it is eight slices with no facade, because ten
 * of the bindings its API literals name are destroyed in the artifact (see the DECISION in `GAPS.md`). So
 * one seam has to stay open, and here is the least intrusive place. Callers pass the real
 * `buildComponent` with the controllers bound in.
 *
 * Refactored from the minified bundle: `nL` -> createComponent, `rL` ->
 * instantiateComponent.
 */

import { hasCanvas2d } from '../../items/browserSupport.js';
import {
  forgetChart,
  getCorsAdapter,
  imageBasePath,
  privateCharts,
  publicCharts,
  renderingMode,
} from '../../chart/chartRegistry.js';
import { disableWebgl, webglSupported } from '../../webgl/webglSupport.js';

/** Fallback size when the target element measures zero in either direction. */
const DEFAULT_DIMENSION = 100;

/**
 * Builds a component and registers it under its id.
 *
 * The component is given a callback that removes it from both registries, so it can
 * unregister itself when destroyed rather than leaving the registries to be reaped
 * from outside.
 *
 * PRESERVED FRAGILITY (GAPS.md §5): when `buildComponent` throws, the error is
 * reported through the callback and this returns — but if there is *no* callback,
 * the catch swallows it and execution falls through to `publicCharts[id].webgl`,
 * which throws a `TypeError` because nothing was registered. That TypeError is what
 * propagates to `createComponent`'s WebGL fallback. The consequence is that the
 * fallback only engages when no callback was supplied, which in practice is never,
 * since the whole pipeline passes one. Left as found: making the fallback work in
 * both cases means guessing at the intent.
 *
 * @param {Function} buildComponent injected builder
 */
export function instantiateComponent(
  definition,
  width,
  height,
  useWebgl,
  forceWebgl,
  callback,
  buildComponent
) {
  const id = definition.id;

  try {
    const built = buildComponent(
      definition,
      width,
      height,
      imageBasePath(),
      useWebgl,
      forceWebgl,
      getCorsAdapter()
    );

    publicCharts[id] = built.publicApi;
    privateCharts[id] = built.privateApi;

    built.privateApi.privateSetRemoveComponentReference(() => {
      delete publicCharts[id];
      delete privateCharts[id];
    });
  } catch (error) {
    if (callback) {
      callback(error);
      return;
    }
  }

  publicCharts[id].webgl = useWebgl;
  publicCharts[id].canvas = true;

  if (callback) callback(null, publicCharts[id]);
}

/**
 * Chooses a renderer and instantiates the component.
 *
 * WebGL is attempted when the mode allows it, the component is a chart, and either
 * the capability probe passed or WebGL was explicitly forced. A failure falls back to
 * canvas and disables WebGL for the rest of the session, so the cost is paid once
 * rather than per component — unless it was forced, in which case the caller wants to
 * know and the error is rethrown.
 *
 * Any existing component under this id is dropped first, so recreating in place does
 * not leave the old one registered.
 *
 * @param {Function} buildComponent injected builder
 */
export function createComponent(definition, width, height, callback, buildComponent) {
  forgetChart(definition.id);

  const componentWidth = width || DEFAULT_DIMENSION;
  const componentHeight = height || DEFAULT_DIMENSION;

  const mode = renderingMode();
  const forceWebgl = mode === 'force-webgl';
  const webglAllowed = mode !== 'canvas' && definition.type === 'chart';

  if (webglAllowed && (webglSupported() || forceWebgl)) {
    try {
      instantiateComponent(
        definition,
        componentWidth,
        componentHeight,
        true,
        forceWebgl,
        callback,
        buildComponent
      );
    } catch (error) {
      // Forced means the caller needs to know WebGL was unavailable.
      if (forceWebgl) throw error;
      disableWebgl();
      instantiateComponent(
        definition,
        componentWidth,
        componentHeight,
        false,
        false,
        callback,
        buildComponent
      );
    }
    return;
  }

  if (hasCanvas2d()) {
    instantiateComponent(
      definition,
      componentWidth,
      componentHeight,
      false,
      false,
      callback,
      buildComponent
    );
    return;
  }

  // Reported as a bare string rather than an Error, matching the artifact.
  callback('Could not create HTML5 canvas.');
}
