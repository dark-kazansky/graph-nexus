/**
 * Searches for an input that separates a mutant from the original.
 *
 * When a mutant survives, the question is always "is there a fixture that distinguishes it, or is it
 * equivalent?" -- and for anything with real arithmetic in it, reasoning that out on paper is slow and
 * error-prone. This does it mechanically: write the mutant to a COPY of the module, import both, and throw
 * random inputs at them until they disagree.
 *
 * A disagreement is a separating fixture, printed so it can be pasted into the suite. Silence after enough
 * trials is evidence -- not proof -- of equivalence, and narrows where to look for a hand-built case.
 *
 * Usage:
 *   node find-separator.mjs <mutantsJson> [trials]
 *
 * `mutantsJson` is `[[label, find, replace], ...]`, the same shape `mutate.mjs` takes.
 *
 * The copy is written beside the original so its own relative imports still resolve, and is deleted
 * afterwards. The original is never written to.
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const [mutantsJson, trialsArg] = process.argv.slice(2);
const TRIALS = Number(trialsArg || 4000);
const TARGET = 'src/enclosingCircle.js';
const COPY = 'src/__mutant_enclosingCircle.js';

const original = readFileSync(TARGET, 'utf8');
const reference = await import(`../${TARGET}`);

/** Deterministic PRNG, so a printed fixture is reproducible. */
const makeRandom = seed => {
  let state = seed;
  return () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
};

/** Input generators, each returning `{ label, circles }`. */
const generators = [
  // Small integer coordinates: produces collinear, co-circular and duplicate cases naturally.
  (random, count) => Array.from({ length: count }, () => ({
    x: Math.round(random() * 10 - 5),
    y: Math.round(random() * 10 - 5),
    r: Math.floor(random() * 3),
  })),
  // Equal radii, integer centres.
  (random, count) => {
    const r = Math.floor(random() * 4);
    return Array.from({ length: count }, () => ({
      x: Math.round(random() * 20 - 10), y: Math.round(random() * 20 - 10), r,
    }));
  },
  // Points exactly on a circle, which drives the support set as large as it will go.
  (random, count) => Array.from({ length: count }, (unused, index) => {
    const angle = (index / count) * 2 * Math.PI + random() * 0.01;
    return { x: Math.cos(angle) * 100, y: Math.sin(angle) * 100, r: 0 };
  }),
  // Wildly mixed radii, which is where the Apollonius branches vary.
  (random, count) => Array.from({ length: count }, () => ({
    x: random() * 100 - 50, y: random() * 100 - 50, r: random() * 30,
  })),
  // Nearly-equal radii and nearly-collinear centres: the degenerate corners.
  (random, count) => Array.from({ length: count }, () => ({
    x: random() * 100 - 50, y: (random() - 0.5) * 0.01, r: 10 + (random() - 0.5) * 1e-3,
  })),
  // Radii that differ by around the containment tolerance.
  (random, count) => Array.from({ length: count }, () => ({
    x: 0, y: 0, r: 100 + (random() - 0.5) * 1e-3,
  })),
];

const describe = circles => JSON.stringify(circles.map(c => [
  Number(c.x.toFixed(6)), Number(c.y.toFixed(6)), Number(c.r.toFixed(6)),
]));

let anyFound = false;
for (const [label, find, replace] of JSON.parse(mutantsJson)) {
  const occurrences = original.split(find).length - 1;
  if (occurrences !== 1) {
    console.log(`SKIP  ${label}  (${occurrences} occurrences)`);
    continue;
  }
  writeFileSync(COPY, original.replace(find, replace));
  let mutant;
  try {
    // Cache-bust so repeated runs in one process pick up the new text.
    mutant = await import(`../${COPY}?v=${Date.now()}${Math.random()}`);
  } catch (error) {
    console.log(`LOADFAIL ${label}: ${error.message}`);
    unlinkSync(COPY);
    continue;
  }

  let found = null;
  const random = makeRandom(987654321);
  for (let trial = 0; trial < TRIALS && found === null; trial++) {
    const generator = generators[trial % generators.length];
    const count = 1 + Math.floor(random() * 7);
    const circles = generator(random, count);

    let a;
    let b;
    try { a = reference.radialExtents(circles.map(c => ({ ...c }))); } catch (error) { a = `throw:${error.constructor.name}`; }
    try { b = mutant.radialExtents(circles.map(c => ({ ...c }))); } catch (error) { b = `throw:${error.constructor.name}`; }

    const summarise = value => (typeof value === 'string' ? value
      : value === null ? 'null'
        : `${Number(value.x.toFixed(6))},${Number(value.y.toFixed(6))},${Number(value.r.toFixed(6))}`);
    const left = summarise(a);
    const right = summarise(b);
    if (left !== right) found = { circles, left, right };
  }

  unlinkSync(COPY);
  if (found) {
    anyFound = true;
    console.log(`SEPARATED ${label}`);
    console.log(`  input:    ${describe(found.circles)}`);
    console.log(`  original: ${found.left}`);
    console.log(`  mutant:   ${found.right}`);
  } else {
    console.log(`NO SEPARATOR FOUND in ${TRIALS} trials: ${label}`);
  }
}
if (!anyFound) console.log('(nothing separated)');
