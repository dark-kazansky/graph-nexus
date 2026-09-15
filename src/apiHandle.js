/**
 * The private accessor smuggled through a chart's public `toString`.
 *
 * Artifact provenance (28401-28408): `TS` -> `installInternalApiHandle`.
 *
 * Every component exposes two objects: a public API for callers, and an internal API used by
 * diagnostics and by the control surface. Rather than hang the internal one off a property where
 * it would show up in a console inspection, the artifact overrides `toString` on the public object
 * so that calling it **with a magic argument** returns the internal API, and calling it normally
 * returns an ordinary string.
 *
 * This is deliberate obfuscation, and it is preserved rather than replaced with a plain property:
 * `chartControl.js` already reads it back the same way, and any external caller that knows the
 * trick would break. The consumer side is at `chartControl.js:138`.
 */

/**
 * The magic argument. Passing anything else — including no argument — gets a string back.
 *
 * Exported so the producer and the consumer share one definition. Before this module existed,
 * `chartControl.js` carried its own private copy of the literal, which meant the two halves of a
 * deliberately obscure protocol could drift apart with nothing to catch it.
 */
export const INTERNAL_API_TOKEN = 'ggwp';

/**
 * Replaces `publicApi.toString` with a function that returns `internalApi` when handed
 * `INTERNAL_API_TOKEN`, and a string otherwise. Returns `publicApi`.
 *
 * Three details are load-bearing and all three are transcribed exactly:
 *
 * - **The argument is read from `arguments`, not from a named parameter.** That keeps
 *   `toString.length` at 0, which is what a real `toString` reports. A named parameter would make
 *   the override detectable by anything that checks arity.
 * - **The override's own `toString` is stubbed** to return `Object.prototype.toString.toString()`,
 *   i.e. `'function toString() { [native code] }'`. Printing the function therefore shows native
 *   code rather than this implementation.
 * - **`Object.defineProperty` is called with only `value` and `enumerable`**, so `writable` and
 *   `configurable` both default to `false`. The property cannot be reassigned, redefined or
 *   deleted afterwards. That is a lock, not an oversight: it means nothing can swap the accessor
 *   out once the component is built.
 *
 * QUIRK, PRESERVED. The non-token branch calls `Object.prototype.toString()` **unbound**, so `this`
 * is `Object.prototype` rather than `publicApi`. The result is always the literal
 * `'[object Object]'`, regardless of the object it was installed on. A correctly bound call
 * (`Object.prototype.toString.call(publicApi)`) would produce the same string for a plain object,
 * so the two are indistinguishable in practice today — but they diverge the moment the public API
 * gains a `Symbol.toStringTag`, or is anything other than a plain object. Left as found, and
 * asserted, because "returns a plausible string" is the only requirement the artifact places on
 * this branch and tightening it would be an unforced behavioural change.
 *
 * @param {object} publicApi the object to install the accessor on; mutated and returned
 * @param {object} internalApi what the token unlocks
 * @returns {object} `publicApi`
 */
export function installInternalApiHandle(publicApi, internalApi) {
  function toStringOrInternalApi() {
    return INTERNAL_API_TOKEN === arguments[0]
      ? internalApi
      : Object.prototype.toString();
  }
  toStringOrInternalApi.toString = () => ({}).toString.toString();
  return Object.defineProperty(publicApi, 'toString', {
    value: toStringOrInternalApi,
    enumerable: false,
  });
}

/**
 * Reads the internal API back off a public object.
 *
 * A named counterpart to `installInternalApiHandle`, so call sites do not have to spell out the
 * trick. Returns `undefined` for an object that never had the accessor installed, because a plain
 * `toString` ignores its argument and returns a string — hence the type check rather than a bare
 * call, which would otherwise hand back `'[object Object]'` as though it were an API.
 *
 * @param {object} publicApi
 * @returns {object|undefined}
 */
export function readInternalApi(publicApi) {
  const result = publicApi.toString(INTERNAL_API_TOKEN);
  return 'string' == typeof result ? undefined : result;
}
