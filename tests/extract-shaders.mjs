/**
 * Extracts the eight GLSL shader sources from the artifact into
 * `src/data/shaderSources.js`.
 *
 * The artifact stores them base64-encoded in one enormous `const` statement at line 24150 — eight
 * strings totalling ~36KB, which is why they are generated into a data module rather than pasted
 * into a hand-written one. `nE` decodes them with `atob` at compile time.
 *
 * They are kept **encoded** in the generated file rather than decoded to readable GLSL. Three
 * reasons, and the third is the deciding one:
 *
 *  - it is what the artifact holds, so the file stays byte-comparable against it;
 *  - the decode is one `atob` call in the shader compiler, so nothing is saved by pre-decoding;
 *  - the GLSL is itself minified — single-letter identifiers, no newlines — so decoding it would
 *    produce something no more readable, while losing the property that it can be diffed against
 *    the bundle. Anyone who wants to read a shader can decode one entry.
 *
 * Usage: npm run gen:shaders
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const ARTIFACT = 'test.js';
const OUT = 'src/data/shaderSources.js';

/** Where the artifact declares the encoded sources, and where it maps names onto them. */
const BLOB_LINE = 24150;
const REGISTRY_FIRST = 24151;
const REGISTRY_LAST = 24158;

const lines = readFileSync(ARTIFACT, 'utf8').split('\n');

/** `NAME = "<base64>"` pairs from the single declaration line. */
const blobs = Object.fromEntries(
  [...lines[BLOB_LINE - 1].matchAll(/([A-Za-z_$][\w$]*) = "([A-Za-z0-9+/=]+)"/g)]
    .map(match => [match[1], match[2]]),
);

/** `JI["name"] = NAME;` assignments, which are the lookup `compileShader` uses. */
const registry = {};
for (let line = REGISTRY_FIRST; line <= REGISTRY_LAST; line++) {
  const match = /^\s*JI\["([^"]+)"\] = ([A-Za-z_$][\w$]*);/.exec(lines[line - 1]);
  if (match) registry[match[1]] = match[2];
}

const sources = {};
for (const [name, binding] of Object.entries(registry)) {
  if (!blobs[binding]) throw new Error(`no encoded source for ${name} (${binding})`);
  // Decode as a check only: a truncated blob would otherwise ship and fail at shader compile time.
  const glsl = Buffer.from(blobs[binding], 'base64').toString('utf8');
  if (!/precision|#ifdef/.test(glsl)) throw new Error(`${name} does not decode to GLSL`);
  sources[name] = { binding, encoded: blobs[binding], bytes: glsl.length };
}

const entries = Object.entries(sources)
  .map(([name, { binding, encoded, bytes }]) => `  // artifact \`${binding}\`, ${bytes} bytes of GLSL\n`
    + `  '${name}': '${encoded}',`)
  .join('\n');

const file = `/**
 * GENERATED FILE - do not edit by hand.
 * Produced by extract-shaders.mjs from the artifact's shader blobs at line ${BLOB_LINE}
 * and its \`JI\` registry at ${REGISTRY_FIRST}-${REGISTRY_LAST}.
 *
 * The eight GLSL sources, base64-encoded exactly as the artifact holds them. Kept encoded so the
 * file stays diffable against the bundle; \`compileShader\` decodes with \`atob\`. The GLSL inside is
 * minified to single-letter identifiers, so decoding would not make it readable.
 *
 * Artifact provenance: \`JI\` -> \`SHADER_SOURCES\`.
 */
export const SHADER_SOURCES = Object.freeze({
${entries}
});
`;

mkdirSync('src/data', { recursive: true });
writeFileSync(OUT, file);
console.log(`wrote ${OUT}`);
for (const [name, { binding, bytes }] of Object.entries(sources)) {
  console.log(`  ${name.padEnd(26)} ${binding.padEnd(3)} ${String(bytes).padStart(5)} bytes GLSL`);
}
