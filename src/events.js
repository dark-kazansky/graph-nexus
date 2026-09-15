/**
 * Event plumbing.
 *
 * Refactored from the minified `graphvizs` bundle:
 *   class l  -> EventEmitter
 *   c()      -> createEventBus
 *   u        -> nullEventBus
 */

/**
 * Minimal emitter. Handlers are stored per event name in a Map keyed by the
 * handler itself, so registering the same function twice is a no-op.
 */
export class EventEmitter {
  constructor() {
    /** @type {Map<string, Map<Function, Function>>} */
    this.handlersByEvent = new Map();
  }

  on(eventName, handler) {
    if (typeof handler !== 'function') return;

    let handlers = this.handlersByEvent.get(eventName);
    if (!handlers) {
      handlers = new Map();
      this.handlersByEvent.set(eventName, handlers);
    }
    handlers.set(handler, handler);
  }

  /**
   * off()                      -> clear every handler
   * off(eventName)             -> clear all handlers for that event
   * off(eventName, handler)    -> remove that single handler
   *
   * ASYMMETRY WORTH KNOWING (pinned in `core-events.mjs`): the "clear everything" branch tests
   * `!eventName`, so ANY falsy name takes it. `on('')` happily registers a handler under the empty
   * string, but `off('')` — or `off(0)`, or `off(null)` — does not remove it: it wipes every handler
   * for every event. A caller holding a computed event name that comes back empty therefore
   * unsubscribes the whole emitter rather than nothing.
   *
   * Transcribed as found. No call site passes a falsy name, so there is no evidence about intent, and
   * distinguishing "no argument" from "empty argument" would change a public API on a guess.
   *
   * Note also that clearing empties each event's handler Map but leaves the Map itself in place, so
   * `handlersByEvent` keeps a key for every event ever registered.
   */
  off(eventName, handler) {
    if (!eventName) {
      this.handlersByEvent.forEach(handlers => handlers.clear());
      return;
    }

    const handlers = this.handlersByEvent.get(eventName);
    if (!handlers) return;

    if (handler) handlers.delete(handler);
    else handlers.clear();
  }

  fire(eventName, event) {
    const handlers = this.handlersByEvent.get(eventName);
    if (!handlers) return;
    handlers.forEach(handler => handler(event));
  }
}

/**
 * Dual-channel bus: an internal channel for engine-to-engine messaging and a
 * public channel for consumers. Firing on the public channel also emits an
 * `all` event carrying `{ name, event }`.
 */
export function createEventBus() {
  const internal = new EventEmitter();
  const external = new EventEmitter();

  return {
    on(eventName, handler) {
      external.on(eventName, handler);
    },
    off(eventName, handler) {
      external.off(eventName, handler);
    },
    privateOn(eventName, handler) {
      internal.on(eventName, handler);
    },
    privateOff(eventName, handler) {
      internal.off(eventName, handler);
    },
    fire(eventName, event) {
      internal.fire(eventName, event);
      external.fire('all', { name: eventName, event });
      external.fire(eventName, event);
    },
    privateFire(eventName, event) {
      internal.fire(eventName, event);
    },
  };
}

/** Drop-in bus that discards everything. Used when eventing is disabled. */
export const nullEventBus = {
  on() {},
  off() {},
  fire() {},
  privateOn() {},
  privateOff() {},
  privateFire() {},
};
