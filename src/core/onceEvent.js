/** Registers a listener that removes itself before its first invocation.
 * Artifact provenance: `pM` -> `onceEvent`.
 */
export function onceEvent(emitter, eventName, handler) {
  function onceHandler(...args) {
    emitter.off(eventName, onceHandler);
    handler(...args);
  }

  emitter.on(eventName, onceHandler);
}
