/**
 * One-off generator: lifts the bidi/shaping data tables out of the minified
 * bundle and emits src/data/bidiTables.js with readable names and numeric
 * class codes. Run with `node extract-tables.mjs`.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const DECLARATION_LINE = 896; // the single line holding vo/Ao/wo/Mo/Io/Eo
const source = readFileSync('test.js', 'utf8').split('\n')[DECLARATION_LINE - 1].trim();

// Bidi class symbol -> numeric code, per the bundle's `Jn` enum.
const BIDI_SYMBOLS = {
  _n: 0, qn: 1, $n: 2, to: 3, eo: 4, no: 5, oo: 6, io: 7, ro: 8,
  so: 9, ao: 10, lo: 11, co: 12, uo: 13, fo: 14, ho: 15, go: 16,
  po: 17, mo: 18,
};

const evaluate = new Function(
  ...Object.keys(BIDI_SYMBOLS),
  'yo',
  `${source} return { vo, Ao, wo, Mo, Io, Eo, ko };`
);

const tables = evaluate(...Object.values(BIDI_SYMBOLS), { D: 2, C: 3, U: 4, T: 5 });

const classNames = Object.fromEntries(
  Object.entries({
    L: 0, R: 1, EN: 2, AN: 3, ON: 4, B: 5, S: 6, AL: 7, WS: 8,
    CS: 9, ES: 10, ET: 11, NSM: 12, LRE: 13, RLE: 14, PDF: 15,
    LRO: 16, RLO: 17, BN: 18,
  }).map(([name, code]) => [code, name])
);

/** `[limit, class, ...]` -> one `limit, BidiClass.NAME,` pair per line. */
function formatClassRanges(flat) {
  const lines = [];
  for (let i = 0; i < flat.length; i += 2) {
    lines.push(`  ${flat[i]}, BidiClass.${classNames[flat[i + 1]]},`);
  }
  return lines.join('\n');
}

function formatJoiningTable(table) {
  const typeNames = { 1: 'RightJoining', 2: 'DualJoining', 3: 'JoinCausing', 4: 'NonJoining', 5: 'Transparent' };
  return Object.entries(table)
    .map(([codePoint, entry]) => {
      const fields = [`joiningType: JoiningType.${typeNames[entry.t]}`];
      for (const form of ['isolated', 'initial', 'median', 'final']) {
        if (entry[form] !== undefined) fields.push(`${form}: ${entry[form]}`);
      }
      return `  ${codePoint}: { ${fields.join(', ')} },`;
    })
    .join('\n');
}

const output = `/**
 * GENERATED FILE - do not edit by hand.
 * Produced by extract-tables.mjs from the minified bundle's tables
 * vo, Ao, wo, Mo, Io and Eo.
 */

import { BidiClass, JoiningType } from '../bidiTypes.js';

/**
 * Bidi class lookup as an upper-bound table: entries are
 * \`[exclusiveLimit, class]\` pairs in ascending order, so a code point takes
 * the class of the first entry whose limit exceeds it.
 */
export const BIDI_CLASS_RANGES = [
${formatClassRanges(tables.vo)}
];

/** Arabic joining behaviour and presentation forms, keyed by code point. */
export const ARABIC_JOINING = {
${formatJoiningTable(tables.Ao)}
};

/** Arabic diacritics (harakat) that attach to the preceding base letter. */
export const ARABIC_DIACRITICS = new Set([${Object.keys(tables.wo).join(', ')}]);

/** Hebrew points (niqqud) that attach to the preceding base letter. */
export const HEBREW_POINTS = new Set([${Object.keys(tables.Mo).join(', ')}]);

/** Nested trie of Arabic ligatures: follow one character at a time to a string. */
export const ARABIC_LIGATURES = ${JSON.stringify(tables.Io, null, 2).replace(/\n/g, '\n')};

/** Characters swapped for their mirror image inside a right-to-left run. */
export const MIRRORED_CHARACTERS = ${JSON.stringify(tables.Eo, null, 2)};

/** Maximum embedding depth permitted by the algorithm. */
export const MAX_EMBEDDING_DEPTH = ${tables.ko};
`;

mkdirSync('src/data', { recursive: true });
writeFileSync('src/data/bidiTables.js', output);
console.log(
  `wrote src/data/bidiTables.js: ${tables.vo.length / 2} class ranges, ` +
    `${Object.keys(tables.Ao).length} joining entries`
);
