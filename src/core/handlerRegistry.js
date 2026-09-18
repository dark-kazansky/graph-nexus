/**
 * Bind/trigger handler registry with error capture.
 *
 * Refactored from the minified bundle:
 *   d  -> log
 *   h  -> forEachEventName
 *   g  -> createHandlerRegistry
 *   p  -> nullHandlerRegistry
 *
 * The original relied on a module-level `f` flag shared by every registry,
 * which meant suppressing one registry suppressed them all. That flag is now
 * per-registry state.
 */

const MAX_RECORDED_ERRORS = 10;

export function log(...parts) {
  console.log(parts.join(' '));
}

/**
 * Event names arrive as a single string that may be comma and/or whitespace
 * separated, e.g. `"click, dblclick  hover"`.
 */
export function forEachEventName(eventNames, visit) {
  eventNames
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .forEach(visit);
}

export function createHandlerRegistry() {
  /** @type {Record<string, Array<{handler: Function, context: any}>>} */
  let handlersByEvent = {};
  const recordedErrors = [];
  let suppressed = false;

  function bind(eventNames, handler, context) {
    forEachEventName(eventNames, eventName => {
      if (!handlersByEvent[eventName]) handlersByEvent[eventName] = [];
      handlersByEvent[eventName].push({ handler, context });
    });
  }

  /**
   * unbind()                    -> drop everything
   * unbind(eventNames)          -> drop all handlers for those events
   * unbind(eventNames, handler) -> drop that one handler
   */
  function unbind(eventNames, handler) {
    if (!eventNames) {
      handlersByEvent = {};
      return;
    }

    forEachEventName(eventNames, eventName => {
      if (!handler) {
        handlersByEvent[eventName] = [];
        return;
      }
      const existing = handlersByEvent[eventName];
      if (!existing) return;
      handlersByEvent[eventName] = existing.filter(entry => entry.handler !== handler);
    });
  }

  function recordError(eventName, error) {
    const message =
      `${new Date().toString()} Function bound to '${eventName}' ` +
      `threw error: ${error.toString()}`;

    log(message);
    recordedErrors.push(message);
    if (recordedErrors.length > MAX_RECORDED_ERRORS) recordedErrors.shift();
  }

  /**
   * Invokes handlers for `eventName` followed by the wildcard `all` handlers.
   * Returns true if any handler returned a truthy value (used to signal
   * "consumed" / "prevent default" upstream).
   */
  function trigger(eventName, ...args) {
    if (suppressed) return false;

    let consumed = false;

    // Specific handlers receive the event args; `all` handlers additionally
    // receive the event name as their first argument.
    const channels = [
      { key: eventName, args },
      { key: 'all', args: [eventName, ...args] },
    ];

    channels.forEach(({ key, args: handlerArgs }) => {
      const handlers = handlersByEvent[key];
      if (!handlers) return;

      handlers.slice().forEach(entry => {
        try {
          consumed = entry.handler.apply(entry.context || null, handlerArgs) || consumed;
        } catch (error) {
          recordError(eventName, error);
        }
      });
    });

    return consumed;
  }

  function getErrors() {
    return recordedErrors.slice();
  }

  function suppress(shouldSuppress) {
    suppressed = shouldSuppress;
  }

  return { bind, unbind, trigger, getErrors, suppress };
}

/** No-op registry with the same shape, for disabled instances. */
export const nullHandlerRegistry = {
  bind() {},
  unbind() {},
  trigger: () => false,
  getErrors: () => [],
  suppress() {},
};
