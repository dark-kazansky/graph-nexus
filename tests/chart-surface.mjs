/**
 * Persisted suite for `assembleChartApi` (`src/chartApiSurface.js`), slice six of `VI`.
 *
 * Small module, but every one of its four rules is a boundary decision, and three of them are only
 * observable through interference: a public copy that does NOT write through, a private member that is
 * NOT public, and a spread order that decides which of two same-named members survives.
 *
 * Run: node chart-surface.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import { assembleChartApi, chartApiNoop } from '../src/chart/chartApiSurface.js';

const build = (o = {}) => assembleChartApi({
  publicMethods: o.publicMethods ?? { merge: () => 'MERGE', layout: () => 'LAYOUT' },
  privateMethods: o.privateMethods ?? { privateEach: () => 'EACH', chartType: 'controller' },
  events: o.events ?? {
    privateOn: () => 'ON', privateOff: () => 'OFF', privateFire: () => 'FIRE',
  },
  legacyEvents: o.legacyEvents ?? { bind: () => 'BIND', unbind: () => 'UNBIND' },
});

// --- the returned shape ----------------------------------------------------------------------------
{
  const surface = build();
  assert.deepStrictEqual(Object.keys(surface), ['public', 'internal']);
  assert.deepStrictEqual(Object.keys(surface.internal), ['api'],
    'the internal half is wrapped in an `api` field, which is what every caller destructures');
}

// --- RULE 1: the public handle is a COPY ----------------------------------------------------------
{
  const real = () => 'REAL';
  const publicMethods = { merge: real };
  const { public: publicApi, internal } = build({ publicMethods });

  assert.notStrictEqual(publicApi, publicMethods, 'not the same object');
  assert.strictEqual(publicApi.merge, real, 'but the same functions');

  publicApi.merge = () => 'MONKEY_PATCHED';
  assert.strictEqual(internal.api.merge, real,
    'patching the public handle does not reach the internal API');
  assert.strictEqual(publicMethods.merge, real, 'nor the object it was built from');
}
{
  // And the other direction: the internal API is its own object too.
  const { public: publicApi, internal } = build();
  internal.api.merge = () => 'INTERNAL_ONLY';
  assert.strictEqual(publicApi.merge(), 'MERGE', 'the public handle is unaffected');
}

// --- RULE 2: the internal API is a superset -------------------------------------------------------
{
  const { public: publicApi, internal } = build();
  assert.strictEqual(internal.api.merge(), 'MERGE', 'everything public is reachable internally');
  assert.strictEqual(internal.api.privateEach(), 'EACH', 'along with the private members');
  assert.strictEqual(publicApi.privateEach, undefined,
    'and the private members are NOT on the public handle');
  assert.strictEqual(publicApi.privateOn, undefined);
  assert.strictEqual(publicApi._leafletEventHandlers, undefined);
}
{
  // The event bus reaches the internal API under its three private names only.
  const events = { privateOn: () => 'ON', privateOff: () => 'OFF', privateFire: () => 'FIRE' };
  const { internal } = build({ events });
  assert.strictEqual(internal.api.privateOn, events.privateOn);
  assert.strictEqual(internal.api.privateOff, events.privateOff);
  assert.strictEqual(internal.api.privateFire, events.privateFire);
}
{
  // The legacy bus is spread in WHOLE, so its own members are internally reachable even though only
  // bind/unbind are published.
  const legacyEvents = { bind: () => 'B', unbind: () => 'U', legacyOnly: () => 'L' };
  const { public: publicApi, internal } = build({
    publicMethods: { bind: legacyEvents.bind, unbind: legacyEvents.unbind },
    legacyEvents,
  });
  assert.strictEqual(internal.api.legacyOnly(), 'L');
  assert.strictEqual(publicApi.legacyOnly, undefined, 'but not published');
}

{
  // THE EVENT BUS IS PICKED OVER, NOT SPREAD. Only the three `private*` members are taken, so the modern
  // bus's own public surface -- `on`, `off`, `fire` -- does NOT leak into the internal API under those
  // names. It reaches callers through `publicMethods` instead, which is where the documented API lives.
  // A `...events` spread would put all of it here and the difference would be invisible against a bus
  // double carrying only the three members the module reads.
  const events = {
    privateOn: () => 'ON', privateOff: () => 'OFF', privateFire: () => 'FIRE',
    on: () => 'PUBLIC_ON', off: () => 'PUBLIC_OFF', fire: () => 'PUBLIC_FIRE',
    privateRemoveAll: () => 'EXTRA',
  };
  const { internal } = build({ events, publicMethods: {} });
  assert.strictEqual(internal.api.privateOn(), 'ON');
  assert.strictEqual(internal.api.on, undefined, "the bus's public surface is not spread in");
  assert.strictEqual(internal.api.off, undefined);
  assert.strictEqual(internal.api.fire, undefined);
  assert.strictEqual(internal.api.privateRemoveAll, undefined,
    'nor is anything else it happens to carry');
  // Exactly three members come from the bus.
  const fromBus = Object.keys(internal.api).filter(name => name.startsWith('private'));
  assert.deepStrictEqual(fromBus.sort(),
    ['privateEach', 'privateFire', 'privateIsLayingOut', 'privateOff', 'privateOn'],
    'the three bus members, the default private method, and the privateIsLayingOut placeholder');
}
{
  // THE THREE BUS MEMBERS ARE DECLARED AFTER `...privateMethods`, so the bus wins over a private member of
  // the same name. Without a fixture that collides, their position in the literal is unobservable.
  const events = { privateOn: () => 'BUS', privateOff: () => 'OFF', privateFire: () => 'FIRE' };
  const { internal } = build({
    events,
    privateMethods: { privateOn: () => 'PRIVATE_METHODS', privateEach: () => 'EACH' },
  });
  assert.strictEqual(internal.api.privateOn(), 'BUS',
    'the bus is wired after the private members, so it replaces a collision');
  assert.strictEqual(internal.api.privateEach(), 'EACH', 'and the rest of them survive');
  // ...while a PUBLIC member of the same name still wins over the bus, since the public spread is later.
  const { internal: withPublic } = build({
    events,
    publicMethods: { privateOn: () => 'PUBLIC' },
  });
  assert.strictEqual(withPublic.api.privateOn(), 'PUBLIC');
}

// --- RULE 3: spread order decides who wins -------------------------------------------------------
{
  // A public member of the same name replaces the no-op draw hook.
  const realRedraw = () => 'REDRAW';
  const { internal } = build({ publicMethods: { redraw: realRedraw } });
  assert.strictEqual(internal.api.redraw, realRedraw, 'the public spread comes after the no-ops');
}
{
  // A legacy bus member wins over a public one of the same name, because it is spread last.
  const { internal } = build({
    publicMethods: { bind: () => 'PUBLIC_BIND' },
    legacyEvents: { bind: () => 'LEGACY_BIND' },
  });
  assert.strictEqual(internal.api.bind(), 'LEGACY_BIND', 'legacyEvents is the last spread');
}
{
  // A PRIVATE member of the same name loses to the no-op, since the no-ops come after it. This is the
  // one direction that surprises, and it is what the artifact's ordering says.
  const { internal } = build({ privateMethods: { update: () => 'PRIVATE_UPDATE' } });
  assert.strictEqual(internal.api.update, chartApiNoop,
    'the draw hooks are declared after the private members, so they override them');
}
{
  // And a private member loses to a public one of the same name.
  const { internal } = build({
    privateMethods: { merge: () => 'PRIVATE_MERGE' },
    publicMethods: { merge: () => 'PUBLIC_MERGE' },
  });
  assert.strictEqual(internal.api.merge(), 'PUBLIC_MERGE');
}

// --- the placeholders ----------------------------------------------------------------------------
{
  const { internal } = build();
  for (const name of ['allowDraw', 'redraw', 'update', 'privateIsLayingOut']) {
    assert.strictEqual(internal.api[name], chartApiNoop, `${name} is the shared no-op`);
    assert.strictEqual(internal.api[name](1, 2, 3), undefined,
      `${name} accepts a call before the renderer installs the real one`);
  }
  assert.strictEqual(internal.api._leafletEventHandlers, null,
    'declared so the map component can assign to an existing property');
  assert.ok('_leafletEventHandlers' in internal.api);
}

console.log('MODULE: all assertions passed');
