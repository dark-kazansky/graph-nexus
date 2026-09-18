/**
 * UTC date arithmetic and pattern formatting, plus the time-bar's default palette.
 *
 * This is the whole date layer the time bar sits on. Everything here works in **UTC** and
 * nothing here consults the host time zone, which is the point: a chart's time axis has to be
 * reproducible across viewers, so a timestamp is decomposed with `getUTC*` and recomposed with
 * `setUTC*` throughout. The one deliberate exception is `utcFieldsToLocalDate`, which exists
 * precisely to hand a UTC-decomposed instant to APIs that read local fields, and
 * `toUtcTimestamp`, which does the mirror image on the way in.
 *
 * The three palette constants at the end are the time bar's colour defaults rather than date
 * code. They are kept here because `darkenPalette` is declared between `toUtcTimestamp` and
 * the time-bar builder (`BE`, 24387) in the artifact and has no other home yet; when the time
 * bar itself is ported they can move.
 *
 * Artifact provenance:
 *   `dE` -> `DEFAULT_DATE_LOCALE`  (24175)
 *   `fE` -> `DAYS_IN_MONTH`  (24175)
 *   `hE` -> `TIME_UNIT`  (24175)
 *   `gE` -> `floorToMultiple`  (24273)
 *   `pE` -> `assertUnitInRange`  (24276)
 *   `mE` -> `daysInMonth`  (24279)
 *   `xE` -> `utcFieldsToLocalDate`  (24282)
 *   `vE` -> `truncateUtcTime`  (24286)
 *   `AE` -> `addUtcInterval`  (24324)
 *   `wE` -> `padToTwoDigits`  (24358)
 *   `ME` -> `DATE_TOKEN_PATTERN`  (24363)
 *   `IE` -> `DATE_TOKEN_FORMATTERS`  (24363)
 *   `EE` -> `formatUtcDate`  (24373)
 *   `kE` -> `toUtcTimestamp`  (24377)
 *   `CE` -> `CATEGORY_PALETTE`  (24382)
 *   `SE` -> `DEFAULT_SLIDER_COLOUR`  (24382)
 *   `LE` -> `darkenPalette`  (24383)
 *
 * `dE`, `fE` and `hE` share one `const` statement at artifact line 24175, immediately after
 * `uE`; that is why they carry the same line number.
 */
import { scaleLightness } from './color.js';

/**
 * Month and day names, meridiem markers and the quarter/half prefixes used by
 * `formatUtcDate` when the caller supplies no locale of its own.
 *
 * `ampm` is read at index 0 and 1 by the `t`/`tt` tokens and at index 2 and 3 by `ttt`, which
 * falls back to 0/1 when the extended pair is absent — as it is here. So a locale can offer a
 * long form ("in the morning") without breaking the short ones.
 */
export const DEFAULT_DATE_LOCALE = {
  longMonths: [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ],
  shortMonths: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  longDays: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  shortDays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ampm: ['AM', 'PM'],
  quarter: 'Q',
  half: 'H',
};

/** Length of each month in a common year, indexed by UTC month (0 = January). */
export const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * The unit ladder, ordered coarsest-last. The numeric order is load-bearing: `truncateUtcTime`
 * and `addUtcInterval` both compare against these values with `>` and `>=` to decide how many
 * fields to clear or how many factors to multiply through, so the values are an ordering, not
 * just an enum.
 */
export const TIME_UNIT = {
  milli: 0,
  sec: 1,
  min: 2,
  hour: 3,
  day: 4,
  week: 5,
  month: 6,
  year: 7,
};

/**
 * Rounds `value` down to a multiple of `multiple`.
 *
 * Note the falsy guard: a `multiple` of 0 — or `undefined`, which is what every caller passes
 * when it has no step — yields **0**, not `value`. That is what makes `truncateUtcTime` clear a
 * field when no step is given, so it is behaviour the callers rely on rather than a defensive
 * check.
 *
 * @param {number} value
 * @param {number} [multiple]
 * @returns {number}
 */
export function floorToMultiple(value, multiple) {
  return multiple ? value - value % multiple : 0;
}

/**
 * Rejects a unit outside the `TIME_UNIT` ladder. Called first by both `truncateUtcTime` and
 * `addUtcInterval`, whose `switch` statements would otherwise fall through silently and return
 * the input unchanged.
 *
 * @param {number} unit
 */
export function assertUnitInRange(unit) {
  if (unit < TIME_UNIT.milli || TIME_UNIT.year < unit) throw new Error('bad unit range');
}

/**
 * Length of `monthIndex` in `year`, accounting for February in a leap year.
 *
 * The leap test constructs a **local** `Date(year, 1, 29)` and asks whether it is still in
 * February; in a common year it rolls into March. Transcribed as-written: the constructor is
 * local, but since the date carries no time-of-day the month cannot shift by zone offset alone,
 * so the answer matches a UTC test for every year.
 *
 * @param {number} monthIndex 0-based month, as `getUTCMonth` returns.
 * @param {number} year
 * @returns {number}
 */
export function daysInMonth(monthIndex, year) {
  return 1 === monthIndex && 1 === new Date(year, 1, 29).getMonth() ? 29 : DAYS_IN_MONTH[monthIndex];
}

/**
 * Re-reads a timestamp's **UTC** fields as **local** ones.
 *
 * The result is a different instant to the input by exactly the host's offset. That is the
 * intent: it hands a UTC-decomposed calendar reading to anything that formats with local
 * accessors, so a chart labelled in UTC keeps its labels when the page moves time zone.
 *
 * @param {number|Date} timestamp
 * @returns {Date}
 */
export function utcFieldsToLocalDate(timestamp) {
  const utcDate = new Date(timestamp);
  return new Date(
    utcDate.getUTCFullYear(),
    utcDate.getUTCMonth(),
    utcDate.getUTCDate(),
    utcDate.getUTCHours(),
    utcDate.getUTCMinutes(),
    utcDate.getUTCSeconds(),
    utcDate.getUTCMilliseconds(),
  );
}

/**
 * Snaps `timestamp` down to the start of the enclosing `unit`, optionally to a multiple of
 * `step` within that unit (every 5 minutes, every 3 months, every decade).
 *
 * Two things worth reading carefully, both transcribed as-written:
 *
 * - The cascade of `>` comparisons clears every field *finer* than `unit` before the `switch`
 *   touches the unit's own field. `day` therefore clears the time of day and then does nothing
 *   else — its `case` is deliberately empty, because the date field is already correct and
 *   `step` has no meaning for it.
 * - The date field is only reset for `month` and coarser (`>=`), so `week` keeps the day of
 *   month and then moves it explicitly: `getUTCDay()` is remapped so **Monday** is the start of
 *   the week (Sunday, day 0, counts as 6 days into the previous week) and the difference is
 *   subtracted as whole days of milliseconds.
 *
 * **Omitting `step` is not the same as passing 1.** The unit's own field is floored through
 * `floorToMultiple`, which returns 0 for a falsy step, so `truncateUtcTime(t, TIME_UNIT.hour)`
 * gives the start of the *day*, and `TIME_UNIT.month` with no step gives 1 January. Carried one
 * rung further, `TIME_UNIT.year` with no step floors the year field itself and returns
 * **`0000-01-01T00:00:00.000Z`** — almost certainly not what a caller that forgot the step wanted.
 * Every caller in the time bar supplies the step it is bucketing by, so these are documented edges
 * rather than paths the renderer takes; they are pinned by test either way.
 *
 * @param {number|Date} timestamp
 * @param {number} unit One of `TIME_UNIT`.
 * @param {number} [step] Granularity within the unit. See the note above: absent means the
 *   unit's field is floored to 0, not left alone.
 * @returns {number} Milliseconds since the epoch.
 */
export function truncateUtcTime(timestamp, unit, step) {
  assertUnitInRange(unit);
  const truncated = new Date(timestamp);
  unit > TIME_UNIT.milli && truncated.setUTCMilliseconds(0);
  unit > TIME_UNIT.sec && truncated.setUTCSeconds(0);
  unit > TIME_UNIT.min && truncated.setUTCMinutes(0);
  unit > TIME_UNIT.hour && truncated.setUTCHours(0);
  unit >= TIME_UNIT.month && truncated.setUTCDate(1);
  unit >= TIME_UNIT.year && truncated.setUTCMonth(0);
  switch (unit) {
    case TIME_UNIT.milli:
      truncated.setUTCMilliseconds(floorToMultiple(truncated.getUTCMilliseconds(), step));
      break;
    case TIME_UNIT.sec:
      truncated.setUTCSeconds(floorToMultiple(truncated.getUTCSeconds(), step));
      break;
    case TIME_UNIT.min:
      truncated.setUTCMinutes(floorToMultiple(truncated.getUTCMinutes(), step));
      break;
    case TIME_UNIT.hour:
      truncated.setUTCHours(floorToMultiple(truncated.getUTCHours(), step));
      break;
    case TIME_UNIT.day:
      break;
    case TIME_UNIT.week: {
      const dayOfWeek = truncated.getUTCDay();
      const daysSinceMonday = dayOfWeek >= 1 ? dayOfWeek - 1 : 6;
      truncated.setTime(truncated.getTime() - 24 * daysSinceMonday * 60 * 60 * 1e3);
      break;
    }
    case TIME_UNIT.month:
      truncated.setUTCMonth(floorToMultiple(truncated.getUTCMonth(), step));
      break;
    case TIME_UNIT.year:
      truncated.setUTCFullYear(floorToMultiple(truncated.getUTCFullYear(), step));
  }
  return truncated.getTime();
}

/**
 * Advances `timestamp` by `amount` units. `amount` may be negative.
 *
 * Units up to and including `week` are exact multiples of a millisecond, so they are handled by
 * accumulating a scale factor down the ladder and adding it — no `Date` involved, and no
 * daylight-saving irregularity to worry about since everything is UTC.
 *
 * **DEFECT, transcribed as-written** (the artifact returns `t + o` at line 24324): that fast path
 * adds to `timestamp` directly, so passing a `Date` rather than a number produces **string
 * concatenation**, not arithmetic — `addUtcInterval(new Date(...), TIME_UNIT.day, 2)` returns
 * something like `"Wed Mar 17 2021 …172800000"`. The `month`/`year` path is unaffected because it
 * goes through `new Date(timestamp)` first. Every call site in the ported tree passes a number, so
 * only the two documented input types disagree. Not fixed: coercing the argument would change the
 * accepted signature. Pinned by `tests/core-date-format.mjs`.
 *
 * `month` and `year` are calendar arithmetic and cannot be:
 *
 * - For months, the target month is reduced mod 12 with the overflow carried into a whole-year
 *   step, and the day of month is **clamped** to the target month's length first, so 31 January
 *   plus one month is 28 (or 29) February rather than rolling into March. The clamp has to
 *   happen before `setUTCMonth`, which is why the date is written back first.
 *
 *   **DEFECT, transcribed as-written** (artifact line 24324 has the identical statement order):
 *   the clamp is computed against the *target* year — `daysInMonth(targetMonth, year + yearCarry)`
 *   — but `setUTCMonth` runs while the date is still in the *source* year, and the year carry is
 *   applied only afterwards. So when the carry moves into a leap year, the clamp keeps day 29 and
 *   `setUTCMonth(1)` tries to write 29 February into a common year, which overflows to 1 March;
 *   the carry then shifts that March date. 31 December 2019 plus two months gives **1 March 2020**
 *   instead of 29 February 2020.
 *
 *   The failure has exactly one shape: target month February, a non-zero year carry, a leap target
 *   year, a common source year, and a day of 29 or more. Sweeping days 28–31 of every month from
 *   2018 to 2025 against offsets in [-30, 30] gives 238 wrong results out of 20,130, all of that
 *   shape and all landing on 1 March. The reverse carry is safe, since the clamp then picks 28 and
 *   every February can hold 28. Not fixed: reordering to `setUTCMonth` before the carry, or
 *   applying the carry first, changes results the time bar's tick placement is calibrated against.
 *   Pinned by `tests/core-date-format.mjs`.
 * - For years, 29 February is the only date with no counterpart in a common year. The artifact
 *   steps **back one day** to 28 February in that case, before `setUTCFullYear` would otherwise
 *   roll it forward to 1 March.
 *
 * @param {number|Date} timestamp
 * @param {number} unit One of `TIME_UNIT`.
 * @param {number} amount
 * @returns {number} Milliseconds since the epoch.
 */
export function addUtcInterval(timestamp, unit, amount) {
  assertUnitInRange(unit);
  if (unit <= TIME_UNIT.week) {
    let milliseconds = amount;
    unit > TIME_UNIT.milli && (milliseconds *= 1e3);
    unit > TIME_UNIT.sec && (milliseconds *= 60);
    unit > TIME_UNIT.min && (milliseconds *= 60);
    unit > TIME_UNIT.hour && (milliseconds *= 24);
    unit > TIME_UNIT.day && (milliseconds *= 7);
    return timestamp + milliseconds;
  }
  const shifted = new Date(timestamp);
  switch (unit) {
    case TIME_UNIT.month: {
      const absoluteMonth = shifted.getUTCMonth() + amount;
      let targetMonth = absoluteMonth % 12;
      const yearCarry = Math.floor(absoluteMonth / 12);
      targetMonth < 0 && (targetMonth += 12);
      let dayOfMonth = shifted.getUTCDate();
      dayOfMonth = Math.min(dayOfMonth, daysInMonth(targetMonth, shifted.getUTCFullYear() + yearCarry));
      shifted.setUTCDate(dayOfMonth);
      shifted.setUTCMonth(targetMonth);
      0 !== yearCarry && shifted.setTime(addUtcInterval(shifted.getTime(), TIME_UNIT.year, yearCarry));
      break;
    }
    case TIME_UNIT.year:
      if (1 === shifted.getUTCMonth() && 29 === shifted.getUTCDate()) {
        1 === new Date(shifted.getUTCFullYear() + amount, 1, 29).getMonth()
          || shifted.setTime(addUtcInterval(shifted.getTime(), TIME_UNIT.day, -1));
      }
      shifted.setUTCFullYear(shifted.getUTCFullYear() + amount);
  }
  return shifted.getTime();
}

/**
 * Left-pads a value with zeros to at least two characters. Values of three digits or more pass
 * through unchanged, which is why the loop tests length rather than magnitude.
 *
 * @param {number|string} value
 * @returns {string}
 */
export function padToTwoDigits(value) {
  let padded = `${value}`;
  for (; padded.length < 2;) padded = `0${padded}`;
  return padded;
}

/**
 * The token scanner for `formatUtcDate`.
 *
 * Each alternative is written as a greedy chain of optional characters (`d?d?d?d`) so the
 * longest run wins: `dddd` matches as one token rather than two `dd`s. Alternatives are tried left
 * to right, but since each group matches a distinct character, their **relative order carries no
 * meaning** — swapping the `(f?f?f)` and `(s?s)` groups is behaviourally inert, verified by mutation.
 * The one place order is load-bearing is the trailing `yyyy|yy` pair: those are the only tokens with
 * no optional-chain form, and `yy` first would shadow `yyyy`. An earlier version of this comment
 * implied the sub-second group had to lead; it does not.
 *
 * Anything not matched is copied through verbatim, so punctuation and whitespace separators need no
 * escaping. **But there is no escape syntax at all**, so this does not extend to literal text: every
 * one of `f s m h H t d M Q y` is a token wherever it appears, and `'literal'` formats as `'liPeral'`
 * — the `t` becomes a meridiem marker. Letters outside that set (`week`, `T`, `Z`) are safe. Pinned by
 * `tests/core-date-format.mjs`; an earlier version of this comment claimed anything unmatched passes
 * through, which is only true of non-token characters.
 */
export const DATE_TOKEN_PATTERN = new RegExp(
  '(f?f?f)|(s?s)|(m?m)|(h?h)|(H?H)|(t?t?t)|(d?d?d?d)|(M?M?M?M?M)|(Q?Q)|yyyy|yy',
  'gm',
);

/**
 * One formatter per token, each taking the date and the locale.
 *
 * `h`/`hh` use `getUTCHours() % 12 || 12` so midnight and noon read as 12 rather than 0. `Q`
 * and `QQ` share a shape but not a divisor: quarters are months/3, halves are months/6, and
 * each is prefixed by its own locale letter.
 *
 * **Defect in the original, transcribed as-written:** `fff` asks for three digits of
 * milliseconds but pads with `padToTwoDigits`, so 42ms formats as `42` rather than `042` and a
 * `ss.fff` reading is silently a character short for any sub-100ms value. `ff` is correct
 * (two digits of a two-digit quantity) and `f` needs no padding, which is how the slip
 * survived: only the widest form is wrong, and only below 100ms. Not fixed here — the time bar's
 * tick labels are laid out against measured text, so changing a label's width is a rendering
 * change, not just a formatting one. Pinned by test.
 */
export const DATE_TOKEN_FORMATTERS = {
  f: date => Math.floor(date.getUTCMilliseconds() / 100),
  ff: date => padToTwoDigits(Math.floor(date.getUTCMilliseconds() / 10)),
  fff: date => padToTwoDigits(Math.floor(date.getUTCMilliseconds())),
  s: date => date.getUTCSeconds(),
  ss: date => padToTwoDigits(date.getUTCSeconds()),
  m: date => date.getUTCMinutes(),
  mm: date => padToTwoDigits(date.getUTCMinutes()),
  h: date => date.getUTCHours() % 12 || 12,
  hh: date => padToTwoDigits(date.getUTCHours() % 12 || 12),
  H: date => date.getUTCHours(),
  HH: date => padToTwoDigits(date.getUTCHours()),
  t: (date, locale) => locale.ampm[Math.floor(date.getUTCHours() / 12)].charAt(0),
  tt: (date, locale) => locale.ampm[Math.floor(date.getUTCHours() / 12)],
  ttt(date, locale) {
    const meridiemIndex = Math.floor(date.getUTCHours() / 12);
    return locale.ampm[meridiemIndex + 2] || locale.ampm[meridiemIndex];
  },
  d: date => date.getUTCDate(),
  dd: date => padToTwoDigits(date.getUTCDate()),
  ddd: (date, locale) => locale.shortDays[date.getUTCDay()],
  dddd: (date, locale) => locale.longDays[date.getUTCDay()],
  M: date => date.getUTCMonth() + 1,
  MM: date => padToTwoDigits(date.getUTCMonth() + 1),
  MMM: (date, locale) => locale.shortMonths[date.getUTCMonth()],
  MMMM: (date, locale) => locale.longMonths[date.getUTCMonth()],
  MMMMM: (date, locale) => locale.shortMonths[date.getUTCMonth()].substr(0, 1),
  Q(date, locale) {
    const monthIndex = date.getUTCMonth();
    const quarter = Math.floor(monthIndex / 3) + 1;
    return locale.quarter + quarter;
  },
  QQ(date, locale) {
    const monthIndex = date.getUTCMonth();
    const half = Math.floor(monthIndex / 6) + 1;
    return locale.half + half;
  },
  yyyy: date => date.getUTCFullYear(),
  yy: date => padToTwoDigits(date.getUTCFullYear() % 100),
};

/**
 * Formats an instant against a token pattern.
 *
 * @param {number|Date} dateOrTimestamp
 * @param {string} pattern Tokens as described on `DATE_TOKEN_PATTERN`.
 * @param {object} [locale] Defaults to `DEFAULT_DATE_LOCALE`.
 * @returns {string}
 */
export function formatUtcDate(dateOrTimestamp, pattern, locale) {
  const date = 'number' == typeof dateOrTimestamp ? new Date(dateOrTimestamp) : dateOrTimestamp;
  return pattern.replace(DATE_TOKEN_PATTERN, token => DATE_TOKEN_FORMATTERS[token](date, locale || DEFAULT_DATE_LOCALE));
}

/**
 * Normalises a caller-supplied date to a UTC timestamp.
 *
 * A `Date` is read through its **local** accessors and rebuilt with `Date.UTC`, which is the
 * inverse of `utcFieldsToLocalDate`: a user who constructs `new Date(2020, 0, 1)` in any zone
 * gets midnight on 1 January 2020 UTC. A number is rounded to whole milliseconds. Anything else
 * yields `undefined` — the artifact assigns nothing on that path, and callers test for it.
 *
 * @param {Date|number} dateOrTimestamp
 * @returns {number|undefined}
 */
export function toUtcTimestamp(dateOrTimestamp) {
  let timestamp;
  dateOrTimestamp instanceof Date
    ? timestamp = Date.UTC(
      dateOrTimestamp.getFullYear(),
      dateOrTimestamp.getMonth(),
      dateOrTimestamp.getDate(),
      dateOrTimestamp.getHours(),
      dateOrTimestamp.getMinutes(),
      dateOrTimestamp.getSeconds(),
      dateOrTimestamp.getMilliseconds(),
    )
    : 'number' == typeof dateOrTimestamp && (timestamp = Math.round(dateOrTimestamp));
  return timestamp;
}

/** The twelve-colour qualitative palette the time bar assigns to series in order. */
export const CATEGORY_PALETTE = [
  '#a6cee3', '#1f78b4', '#b2df8a', '#33a02c', '#fb9a99', '#e31a1c',
  '#fdbf6f', '#ff7f00', '#cab2d6', '#6a3d9a', '#ffff99', '#b15928',
];

/** Default fill for the time bar's selection slider. */
export const DEFAULT_SLIDER_COLOUR = 'rgba(32, 32, 200, 0.67)';

/**
 * Returns a copy of a palette at 80% lightness, used for the secondary rendering of the same
 * series alongside the full-strength colours. `scaleLightness` scales the L channel of HSL, so a
 * factor below 1 darkens; the artifact's own name for the operation is not recorded.
 *
 * @param {string[]} palette
 * @returns {string[]}
 */
export function darkenPalette(palette) {
  const scaled = [];
  for (let index = 0; index < palette.length; index++) scaled[index] = scaleLightness(palette[index], 0.8);
  return scaled;
}
