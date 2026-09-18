/**
 * Per-icon alignment tweaks.
 *
 * Icon fonts and image sets are rarely consistent: individual glyphs sit off
 * centre, or at a different optical size from their neighbours. This holds a small
 * correction per icon — a scale and a pixel nudge — that the renderer applies when
 * drawing it.
 *
 * Entries are keyed either by name/URL or by numeric character code. Numeric keys
 * are converted to the character itself, so a table written as
 * `{ 61440: {dx: 1} }` and one written as `{ '\uf000': {dx: 1} }` behave alike.
 *
 * Refactored from the minified bundle: `Md` -> createIconAlignmentStore,
 * `Ad` -> NUDGE_LIMITS. Internal: `o` -> normaliseRecord, `i` ->
 * updateAlignmentRecords.
 */

import { isFiniteNumber } from '../chart/coreUtils.js';

/**
 * Bounds on the pixel nudge.
 *
 * A correction is meant to fix a glyph that is slightly off, so ±50px is far more
 * than any legitimate value. Clamping stops a bad table from flinging an icon off
 * screen, which is hard to diagnose from the rendered result.
 */
export const NUDGE_LIMITS = { MIN: -50, MAX: 50 };

/** True for values that can carry per-key records; Dates and arrays cannot. */
function isRecordLike(value) {
  return (
    typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value)
  );
}

export function createIconAlignmentStore() {
  const alignmentByKey = new Map();

  function clear() {
    alignmentByKey.clear();
  }

  /**
   * Coerces one entry to `{e, dx, dy}`, discarding anything unusable.
   *
   * A missing or invalid scale becomes 1 and a missing nudge becomes 0, so every
   * stored record is complete and the renderer never has to check.
   *
   * A non-positive scale is rejected rather than clamped: it would collapse or
   * mirror the icon, which is never what a correction table means.
   */
  function normaliseRecord(entry) {
    let scale = 1;
    let dx = 0;
    let dy = 0;

    if ('e' in entry && isFiniteNumber(entry.e) && entry.e > 0) scale = entry.e;
    if ('dx' in entry && isFiniteNumber(entry.dx)) {
      dx = Math.max(NUDGE_LIMITS.MIN, Math.min(NUDGE_LIMITS.MAX, entry.dx));
    }
    if ('dy' in entry && isFiniteNumber(entry.dy)) {
      dy = Math.max(NUDGE_LIMITS.MIN, Math.min(NUDGE_LIMITS.MAX, entry.dy));
    }

    return { e: scale, dx, dy };
  }

  /**
   * The correction for one icon.
   *
   * RECONSTRUCTED (GAPS.md §1). The artifact returned `getImage: n` with no local
   * `n` declared anywhere in the factory, so the exported method was whatever
   * unrelated binding `n` resolved to in the enclosing scope. Every call site
   * treats the result as a stored record and guards for its absence — for example
   * `const scale = record ? record.e : 1` — which is exactly a Map lookup.
   *
   * My own audit missed this one: its rules look at call positions, not bare
   * identifiers used as object-literal values. Noted in GAPS.md §1.
   *
   * @returns {{e: number, dx: number, dy: number}|undefined}
   */
  function getImage(key) {
    return alignmentByKey.get(key);
  }

  /**
   * Merges a table of corrections into the store.
   *
   * Each accepted entry is also written back into `records` in its normalised
   * form, so the caller's own options object ends up reflecting exactly what was
   * stored rather than what was passed.
   *
   * @param {object} records key -> `{e, dx, dy}`
   */
  function updateAlignmentRecords(records) {
    if (!isRecordLike(records)) return;

    Object.keys(records).forEach(key => {
      const entry = records[key];
      if (!isRecordLike(entry)) return;

      const normalised = normaliseRecord(entry);
      const charCode = parseInt(key, 10);

      // A numeric key names a character code; anything else is a name or URL.
      if (isFiniteNumber(charCode)) alignmentByKey.set(String.fromCharCode(charCode), normalised);
      else alignmentByKey.set(key, normalised);

      records[key] = normalised;
    });
  }

  return { clear, getImage, updateAlignmentRecords };
}
