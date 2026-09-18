/**
 * The public component-creation pipeline: argument validation, definition
 * normalisation, and sequencing when several components are created at once.
 *
 * Three entry shapes exist, for historical reasons:
 *
 *   createChart(id, callback)                    size taken from the element
 *   createChart(id, width, height, callback)     size given explicitly
 *   create(definition | definition[])            promise-based, the modern form
 *
 * All three funnel into the same normaliser, which resolves an id, works out whether
 * the component is being placed *inside* a container or is *replacing* an element,
 * and rejects the combinations that cannot mean anything.
 *
 * DEVIATION FROM THE ARTIFACT'S STRUCTURE: the low-level creator (`nL`, which selects WebGL or canvas and
 * builds the component) sits at the bottom of every path here and is taken as an explicit
 * `createComponent` argument rather than imported.
 *
 * UPDATE: `nL` is now ported, as `componentInstantiation.js`'s `createComponent`. The injection stays
 * because that module injects its own builder in turn, and because rewiring an untested seam buys nothing
 * — but it is now a one-line import when a caller wants it. See GAPS.md §4.
 *
 * Refactored from the minified bundle:
 *   jS -> createChart          $S -> create            _S -> createOne
 *   KS -> throwMissingElement  HS -> missingElementError
 *   QS -> reportMissingElement inner `s` -> normaliseDefinition
 */

import { callSync, requestFrame, toArray } from '../../chart/coreUtils.js';
import { nextComponentId, publicCharts } from '../../chart/chartRegistry.js';

/** Component types the public API accepts. */
const VALID_TYPES = ['chart', 'timebar'];

/** Default when a definition does not say. */
const DEFAULT_TYPE = 'chart';

/**
 * Whether a value is a DOM element.
 *
 * `instanceof HTMLElement` is checked first but cannot be relied on alone: an
 * element from another document or frame has a different `HTMLElement`
 * constructor, so `nodeType === 1` is the fallback.
 */
export function isDomElement(value) {
  if (typeof value !== 'object' || value === null) return false;
  if (typeof HTMLElement === 'object' && value instanceof HTMLElement) return true;
  return value.nodeType === 1;
}

export function missingElementError(id) {
  return new Error(
    `Cannot create graphvizs component. No element with id "${id}" exists in the DOM`
  );
}

export function throwMissingElement(id) {
  throw missingElementError(id);
}

/** Reports a missing element through a callback rather than throwing. */
export function reportMissingElement(id, callback) {
  callSync(callback, missingElementError(id));
}

/**
 * Validates one definition and expands it into the internal shape.
 *
 * A component is positioned one of two ways, and they are mutually exclusive:
 *
 *   `container`  the component is created *inside* the given element
 *   `element`    the component *replaces* the given element
 *
 * With neither, the id is looked up in the document and that element is replaced.
 *
 * @param {string|HTMLElement|object} definition
 * @returns {{id, type, options, containerElement, elementToReplace}}
 * @throws {Error} on a duplicate id, a missing container, or an id and element both
 *   being supplied
 */
export function normaliseDefinition(definition) {
  let type = definition.type ? definition.type : DEFAULT_TYPE;
  let containerElement;

  const hasContainer = definition.container !== undefined;

  // A bare string *is* the id. Otherwise prefer an explicit id, then the id already
  // on the element being replaced, and only then generate one.
  const id =
    (typeof definition === 'string' && definition) ||
    definition.id ||
    (!hasContainer && definition.element && definition.element.id) ||
    nextComponentId(type);

  if (hasContainer) {
    // Only checked on the container path: on the replace path the element itself
    // identifies the target, so a reused id is not ambiguous.
    if (publicCharts[id]) throw new Error(`Component with id: ${id} already exists`);

    const container = definition.container;
    if (typeof container === 'string') {
      containerElement = document.getElementById(container);
      if (!containerElement) throw new Error(`Container not found, ${definition.container}`);
    } else {
      // A detached element cannot contain anything visible. `null` is allowed
      // through deliberately, as "no container".
      if (container !== null && !container.parentNode) {
        throw new Error(`Container not found, ${definition.container}`);
      }
      containerElement = container;
    }
  } else {
    if (isDomElement(definition.element) && definition.id) {
      throw new Error('Cannot pass a DOM element and an id to create, please pass only one.');
    }
    if (definition.element && !isDomElement(definition.element)) {
      throw new Error('You must pass a DOM element to the components element property.');
    }
  }

  const normalised = {
    id,
    type,
    options: definition.options,
    containerElement,
    elementToReplace: null,
  };

  // The definition may itself be the element to replace.
  if (isDomElement(definition)) {
    type = DEFAULT_TYPE;
    normalised.type = type;
    normalised.elementToReplace = definition;
    normalised.elementToReplace.id = id;
  } else if (isDomElement(definition.element)) {
    normalised.elementToReplace = definition.element;
    normalised.elementToReplace.id = id;
  }

  // PRESERVED DEFECT (GAPS.md §5): the artifact calls `KS()` with no argument here,
  // so the message reads `id "undefined"`. Only the wording differs — an error is
  // thrown either way — so it is left as found.
  if (normalised.elementToReplace && !normalised.elementToReplace.parentNode) {
    throwMissingElement(undefined);
  }

  if (!normalised.elementToReplace && !hasContainer) {
    normalised.elementToReplace = document.getElementById(id);
    if (!normalised.elementToReplace) throwMissingElement(id);
  }

  return normalised;
}

/**
 * Creates one component from a normalised definition.
 *
 * The size is read from whichever element the component will occupy, falling back to
 * the inline style when `clientWidth` is 0 — which is what a detached or
 * `display:none` element reports.
 *
 * PRESERVED DEFECT (GAPS.md §5): when `options()` returns a non-thenable the success
 * callback is never invoked, so the caller waits forever. Reachable only if the
 * component's `options` stops returning a promise.
 *
 * @param {object} definition already through `normaliseDefinition`
 * @param {Function} callback `(error, component)`
 * @param {Function} createComponent the injected low-level creator
 */
export function createOne(definition, callback, createComponent) {
  let width;
  let height;

  const target = definition.containerElement || definition.elementToReplace;
  const options = definition.options;

  /** Reports success on the next frame, so callers never see a synchronous return. */
  function succeed(component) {
    if (!callback) return;
    requestFrame(() => {
      callback(null, component);
    });
  }

  function finish(error, component) {
    if (error) {
      callSync(callback, error);
      return;
    }
    if (component && options) {
      // Applying options is asynchronous, so success waits on it.
      const applied = component.options(options);
      if ('then' in applied) {
        applied.then(() => {
          succeed(component);
        });
      }
      return;
    }
    succeed(component);
  }

  if (target) {
    width = target.clientWidth || +target.style.width.replace(/px$/, '');
    height = target.clientHeight || +target.style.height.replace(/px$/, '');
  }

  createComponent(definition, width, height, finish);
}

/**
 * Creates one or many components, resolving when all are ready.
 *
 * Components are created **one at a time**, each waiting for the previous, rather
 * than in parallel. That matters: creation measures the DOM and may insert elements,
 * so overlapping two creations could have each measure a layout the other is about
 * to change.
 *
 * TWO CORRUPTIONS FIXED (GAPS.md §2). Both calls that drive the sequence had been
 * replaced by `r(t, [])`, invoking the definitions array as a function:
 *
 *   `s ? r(r, []) : …`                  -> `createNext(definitions, 0, [])`
 *   `t[o + 1] ? r(t, []) : e(…)`        -> `createNext(defs, index + 1, results)`
 *
 * Constrained by the surrounding code rather than guessed: the only function in
 * scope taking three arguments is the worker itself, its parameters are
 * `(definitions, index, results)`, the guard `t[o + 1]` tests the *next* index, and
 * `results` is the array already being pushed into. Nothing else type-checks. As
 * found, `graphvizs.create` threw `r is not a function` immediately and could never
 * create anything.
 *
 * @param {object|object[]} definitions
 * @param {Function} createComponent the injected low-level creator
 * @returns {Promise<object|object[]>} an array in, an array out
 */
export function create(definitions, createComponent) {
  return new Promise(function (resolve, reject) {
    const wasArray = Array.isArray(definitions);
    const list = toArray(definitions);
    const typesValid = list.every(
      definition =>
        definition.type === null ||
        definition.type === undefined ||
        VALID_TYPES.includes(definition.type)
    );

    /** Creates `list[index]`, then either recurses or resolves. */
    function createNext(list, index, results) {
      let normalised;
      try {
        normalised = normaliseDefinition(list[index]);
      } catch (error) {
        reject(error);
        return;
      }

      createOne(
        normalised,
        (error, component) => {
          if (error) {
            reject(error);
            return;
          }
          results.push(component);
          if (list[index + 1]) createNext(list, index + 1, results);
          else resolve(wasArray ? results : results[0]);
        },
        createComponent
      );
    }

    if (list.length < 1) {
      reject(new Error('No definition passed to graphvizs.create'));
    } else if (typesValid) {
      createNext(list, 0, []);
    } else {
      reject(Error('The type of component passed to graphvizs.create is not valid'));
    }
  });
}

/**
 * The legacy callback-based entry point.
 *
 * Two arities are accepted. Without a size, the target element is measured; with
 * one, the given numbers win. A missing element is reported through the callback
 * rather than thrown, because this form predates the promise API.
 *
 * @param {Array} args the caller's arguments
 * @param {Function} createComponent the injected low-level creator
 */
export function createChart(args, createComponent) {
  let id;
  let width;
  let height;
  let callback;
  let element;

  switch (args.length) {
    case 0:
      throw new Error('createChart called with zero arguments');
    case 1:
    case 2:
      id = args[0];
      callback = args[1];
      element = document.getElementById(id);
      if (!element) {
        reportMissingElement(id, callback);
        return;
      }
      width = element.clientWidth;
      height = element.clientHeight;
      break;
    default:
      id = args[0];
      width = +args[1];
      height = +args[2];
      callback = args[3];
      element = document.getElementById(id);
      if (!element) {
        reportMissingElement(id, callback);
        return;
      }
  }

  createComponent(
    {
      id,
      type: DEFAULT_TYPE,
      options: undefined,
      elementToReplace: element,
      containerElement: undefined,
    },
    width,
    height,
    callback
  );
}
