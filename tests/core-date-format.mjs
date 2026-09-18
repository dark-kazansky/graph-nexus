/**
 * Persisted suite for `src/dateFormat.js` (4 importers, 416 lines).
 *
 * The whole date layer under the time bar. Everything is UTC on purpose -- a chart's time axis has to read the
 * same for every viewer -- so timestamps are decomposed with `getUTC*` and recomposed with `setUTC*`. Two
 * functions deliberately break that rule (`utcFieldsToLocalDate`, `toUtcTimestamp`) and they are the only
 * zone-sensitive things here, so this suite asserts them **relationally** rather than against fixed instants.
 * It therefore passes in any host time zone; it was developed under `Asia/Saigon` (UTC+7), which is exactly the
 * kind of non-zero, non-DST offset that would expose an accidental local read elsewhere in the module.
 *
 * Five behaviours are load-bearing and each looks like a bug until you see the caller:
 *
 *  1. **`floorToMultiple` returns 0 for a falsy multiple**, not `value`. That is not a defensive check -- it is
 *     the mechanism by which `truncateUtcTime` clears a field when given no step. Which means **omitting
 *     `step` is not the same as passing 1**, and at `year` it produces **year 0**.
 *  2. **The `TIME_UNIT` values are an ordering, not an enum.** `truncateUtcTime` and `addUtcInterval` compare
 *     against them with `>` and `>=` to decide how many fields to clear and how many factors to multiply.
 *     Renumbering the ladder silently changes both.
 *  3. **Weeks start on Monday**, with Sunday counted as 6 days into the previous week. Pinned across all
 *     seven weekdays, since a single fixture cannot distinguish the remap from an off-by-one.
 *  4. **Month arithmetic clamps the day before shifting the month**, so 31 January + 1 month is 28 February,
 *     not 3 March. Year arithmetic special-cases 29 February by stepping back a day.
 *  5. **The token scanner is greedy per alternative and has no escape syntax.** See the two defect sections.
 *
 * Two genuine defects are pinned rather than fixed, and one doc-comment claim is corrected. See the sections
 * headed DEFECT and DOC DEFECT.
 *
 * Every expectation is transcribed from probed behaviour of this port, never arithmetic done in-head.
 *
 * Run: node core-date-format.mjs   (also run by `npm test`)
 */
import assert from 'node:assert';
import {
  DEFAULT_DATE_LOCALE, DAYS_IN_MONTH, TIME_UNIT, floorToMultiple, assertUnitInRange, daysInMonth,
  utcFieldsToLocalDate, truncateUtcTime, addUtcInterval, padToTwoDigits, DATE_TOKEN_PATTERN,
  DATE_TOKEN_FORMATTERS, formatUtcDate, toUtcTimestamp, CATEGORY_PALETTE, DEFAULT_SLIDER_COLOUR,
  darkenPalette,
} from '../src/core/dateFormat.js';

const iso = timestamp => new Date(timestamp).toISOString();
/** Wed 17 Mar 2021 14:37:52.483 UTC. Every field is distinct and non-round, so nothing cancels. */
const WEDNESDAY_AFTERNOON = Date.UTC(2021, 2, 17, 14, 37, 52, 483);

// --- The unit ladder -------------------------------------------------------------------------------
{
  // The VALUES matter, not just the names: both consumers compare them numerically.
  assert.deepStrictEqual(TIME_UNIT, {
    milli: 0, sec: 1, min: 2, hour: 3, day: 4, week: 5, month: 6, year: 7,
  });
  assert.deepStrictEqual(DAYS_IN_MONTH, [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], 'common year');
  assert.strictEqual(DAYS_IN_MONTH.reduce((a, b) => a + b), 365);
}
{
  // Guards the ends of the ladder, half-open on neither side -- both endpoints are legal.
  assert.doesNotThrow(() => assertUnitInRange(TIME_UNIT.milli), 'milli is the floor');
  assert.doesNotThrow(() => assertUnitInRange(TIME_UNIT.year), 'year is the ceiling');
  assert.throws(() => assertUnitInRange(-1), /bad unit range/);
  assert.throws(() => assertUnitInRange(8), /bad unit range/);
  // Both public entry points call it FIRST, otherwise their `switch` would fall through and silently
  // return the input unchanged.
  assert.throws(() => truncateUtcTime(WEDNESDAY_AFTERNOON, 8), /bad unit range/);
  assert.throws(() => addUtcInterval(WEDNESDAY_AFTERNOON, 8, 1), /bad unit range/);
  assert.throws(() => truncateUtcTime(WEDNESDAY_AFTERNOON, -1), /bad unit range/);
  assert.throws(() => addUtcInterval(WEDNESDAY_AFTERNOON, -1, 1), /bad unit range/);
}

// --- `floorToMultiple`: the falsy guard is a feature -----------------------------------------------
{
  assert.strictEqual(floorToMultiple(17, 5), 15);
  assert.strictEqual(floorToMultiple(17, 1), 17, 'a multiple of 1 is the identity');
  assert.strictEqual(floorToMultiple(0, 5), 0);
  // Truncation is toward zero, not toward negative infinity -- it is `%`, not `Math.floor`.
  assert.strictEqual(floorToMultiple(-7, 5), -5, 'NOT -10');
  // The load-bearing case. Every caller with no step lands here.
  assert.strictEqual(floorToMultiple(17, undefined), 0, 'no multiple => 0, NOT 17');
  assert.strictEqual(floorToMultiple(17, 0), 0);
}

// --- `daysInMonth` ---------------------------------------------------------------------------------
{
  assert.strictEqual(daysInMonth(1, 2020), 29, 'leap');
  assert.strictEqual(daysInMonth(1, 2021), 28, 'common');
  assert.strictEqual(daysInMonth(1, 2000), 29, 'divisible by 400');
  assert.strictEqual(daysInMonth(1, 1900), 28, 'divisible by 100 but not 400');
  // Non-February never consults the leap test at all.
  assert.strictEqual(daysInMonth(0, 2020), 31);
  assert.strictEqual(daysInMonth(3, 2020), 30);
  assert.strictEqual(daysInMonth(11, 2021), 31);
  for (let month = 0; month < 12; month++) {
    if (month === 1) continue;
    assert.strictEqual(daysInMonth(month, 2020), DAYS_IN_MONTH[month], `month ${month} passes through`);
  }
}

// --- `truncateUtcTime` -----------------------------------------------------------------------------
{
  // With a step, each unit floors its own field and clears everything finer.
  const cases = [
    [TIME_UNIT.milli, 10, '2021-03-17T14:37:52.480Z'],
    [TIME_UNIT.sec, 15, '2021-03-17T14:37:45.000Z'],
    [TIME_UNIT.min, 5, '2021-03-17T14:35:00.000Z'],
    [TIME_UNIT.hour, 6, '2021-03-17T12:00:00.000Z'],
    [TIME_UNIT.year, 10, '2020-01-01T00:00:00.000Z'],
  ];
  for (const [unit, step, expected] of cases) {
    assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, unit, step)), expected, `unit ${unit}`);
  }
  // `month` with step 3 floors the month index: March is index 2, and 2 - 2 % 3 is 0.
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.month, 3)), '2021-01-01T00:00:00.000Z');
}
{
  // Omitting the step floors the unit's own field to ZERO, via `floorToMultiple`'s falsy guard.
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.milli)), '2021-03-17T14:37:52.000Z');
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.sec)), '2021-03-17T14:37:00.000Z');
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.min)), '2021-03-17T14:00:00.000Z');
  // So `hour` with no step is the start of the DAY, not the start of the hour.
  assert.strictEqual(
    iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.hour)), '2021-03-17T00:00:00.000Z',
    'hour with no step => start of day',
  );
  // And `month` with no step is 1 January, not the 1st of March.
  assert.strictEqual(
    iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.month)), '2021-01-01T00:00:00.000Z',
    'month with no step => 1 January',
  );
  // Carried to its conclusion at `year`: the year field itself is floored to 0, giving YEAR ZERO. The doc
  // comment stops at the month case; this is the same mechanism one rung further up, and it is why every
  // caller in the time bar passes the step it is bucketing by.
  assert.strictEqual(
    iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.year)), '0000-01-01T00:00:00.000Z',
    'year with no step => year 0',
  );
}
{
  // `day`'s case is deliberately EMPTY: the cascade already cleared the time of day, the date field is
  // already right, and `step` has no meaning. So a step is accepted and ignored.
  const startOfDay = '2021-03-17T00:00:00.000Z';
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.day)), startOfDay);
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.day, 3)), startOfDay, 'step ignored');
  assert.strictEqual(iso(truncateUtcTime(WEDNESDAY_AFTERNOON, TIME_UNIT.day, 1)), startOfDay);
}
{
  // Weeks start on MONDAY. All seven weekdays are needed: a single fixture cannot tell the Sunday remap
  // apart from an off-by-one, and Sunday is the case the `>= 1 ? day - 1 : 6` branch exists for.
  // 14 Mar 2021 is a Sunday, so it belongs to the week beginning Monday 8 March.
  const expected = {
    14: '2021-03-08', 15: '2021-03-15', 16: '2021-03-15', 17: '2021-03-15',
    18: '2021-03-15', 19: '2021-03-15', 20: '2021-03-15',
  };
  for (const [dayOfMonth, weekStart] of Object.entries(expected)) {
    const instant = Date.UTC(2021, 2, Number(dayOfMonth), 9, 30, 15, 250);
    const truncated = truncateUtcTime(instant, TIME_UNIT.week);
    assert.strictEqual(iso(truncated).slice(0, 10), weekStart, `${dayOfMonth} March`);
    assert.strictEqual(new Date(truncated).getUTCDay(), 1, 'always lands on a Monday');
    assert.strictEqual(iso(truncated).slice(10), 'T00:00:00.000Z', 'and at midnight');
  }
  // Sunday is 6 days in, not 0 and not 1 -- the largest offset the remap produces.
  const sunday = Date.UTC(2021, 2, 14);
  assert.strictEqual((sunday - truncateUtcTime(sunday, TIME_UNIT.week)) / 86400000, 6);
}
{
  // Week truncation crosses a month boundary by subtracting whole days of milliseconds, so it is not
  // confined to the current month. 1 Mar 2021 was a Monday; 3 Jan 2021 was a Sunday.
  assert.strictEqual(iso(truncateUtcTime(Date.UTC(2021, 2, 1, 5), TIME_UNIT.week)), '2021-03-01T00:00:00.000Z');
  assert.strictEqual(
    iso(truncateUtcTime(Date.UTC(2021, 0, 3, 5), TIME_UNIT.week)), '2020-12-28T00:00:00.000Z',
    'and across a year boundary',
  );
}
{
  // Truncation does not mutate a `Date` argument -- it copies via `new Date(x)`.
  const supplied = new Date(WEDNESDAY_AFTERNOON);
  truncateUtcTime(supplied, TIME_UNIT.year, 10);
  assert.strictEqual(supplied.getTime(), WEDNESDAY_AFTERNOON, 'caller\'s Date untouched');
}

// --- `addUtcInterval`: the exact-millisecond ladder ------------------------------------------------
{
  // Units up to and including `week` accumulate a scale factor down the ladder. No `Date` is constructed,
  // which is the point: no calendar irregularity can intrude.
  const cases = [
    [TIME_UNIT.milli, 500, '2021-03-17T14:37:52.983Z'],
    [TIME_UNIT.sec, 30, '2021-03-17T14:38:22.483Z'],
    [TIME_UNIT.min, 90, '2021-03-17T16:07:52.483Z'],
    [TIME_UNIT.hour, 5, '2021-03-17T19:37:52.483Z'],
    [TIME_UNIT.day, 2, '2021-03-19T14:37:52.483Z'],
    [TIME_UNIT.week, 1, '2021-03-24T14:37:52.483Z'],
    [TIME_UNIT.week, -1, '2021-03-10T14:37:52.483Z'],
  ];
  for (const [unit, amount, expected] of cases) {
    assert.strictEqual(iso(addUtcInterval(WEDNESDAY_AFTERNOON, unit, amount)), expected, `unit ${unit}`);
  }
  // The factors are cumulative, so each rung must be exactly one step above the last. Asserting the raw
  // deltas pins the ladder itself rather than one arithmetic result.
  const delta = (unit, amount) => addUtcInterval(0, unit, amount);
  assert.strictEqual(delta(TIME_UNIT.milli, 1), 1);
  assert.strictEqual(delta(TIME_UNIT.sec, 1), 1000);
  assert.strictEqual(delta(TIME_UNIT.min, 1), 60000);
  assert.strictEqual(delta(TIME_UNIT.hour, 1), 3600000);
  assert.strictEqual(delta(TIME_UNIT.day, 1), 86400000);
  assert.strictEqual(delta(TIME_UNIT.week, 1), 604800000);
  assert.strictEqual(delta(TIME_UNIT.week, 0), 0, 'zero is a no-op, not a unit');
}

// --- `addUtcInterval`: calendar arithmetic --------------------------------------------------------
{
  // The day is clamped to the TARGET month's length BEFORE the month is shifted, so an overlong day
  // saturates instead of rolling forward.
  const cases = [
    [[2021, 0, 31], 1, '2021-02-28T00:00:00.000Z', '31 Jan + 1mo clamps to 28 Feb, not 3 Mar'],
    [[2020, 0, 31], 1, '2020-02-29T00:00:00.000Z', 'and to 29 Feb in a leap year'],
    [[2021, 4, 31], 1, '2021-06-30T00:00:00.000Z', '31 May + 1mo clamps to 30 Jun'],
    [[2021, 11, 31], 1, '2022-01-31T00:00:00.000Z', 'Dec + 1mo carries the year, no clamp needed'],
    [[2021, 0, 31], 13, '2022-02-28T00:00:00.000Z', 'clamp and year carry together'],
    [[2021, 0, 15], -1, '2020-12-15T00:00:00.000Z', 'negative crosses the year backwards'],
    [[2021, 0, 31], -2, '2020-11-30T00:00:00.000Z', 'negative also clamps'],
    [[2021, 0, 1], -13, '2019-12-01T00:00:00.000Z', 'negative carry beyond a year'],
  ];
  for (const [fields, amount, expected, why] of cases) {
    assert.strictEqual(iso(addUtcInterval(Date.UTC(...fields), TIME_UNIT.month, amount)), expected, why);
  }
  assert.strictEqual(iso(addUtcInterval(WEDNESDAY_AFTERNOON, TIME_UNIT.month, 0)), iso(WEDNESDAY_AFTERNOON),
    'zero months is a no-op and preserves the time of day');
  // Time of day survives calendar arithmetic.
  assert.strictEqual(iso(addUtcInterval(WEDNESDAY_AFTERNOON, TIME_UNIT.month, 1)), '2021-04-17T14:37:52.483Z');
}
{
  // 29 February is the only date with no counterpart in a common year, and the artifact steps BACK a day
  // rather than letting `setUTCFullYear` roll forward to 1 March.
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2020, 1, 29), TIME_UNIT.year, 1)), '2021-02-28T00:00:00.000Z',
    '29 Feb + 1y => 28 Feb, NOT 1 Mar',
  );
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2020, 1, 29), TIME_UNIT.year, -1)), '2019-02-28T00:00:00.000Z',
    'backwards too',
  );
  // Landing on another leap year needs no adjustment, which is what makes the guard conditional.
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2020, 1, 29), TIME_UNIT.year, 4)), '2024-02-29T00:00:00.000Z',
    'leap to leap keeps the 29th',
  );
  // Neighbouring dates must NOT be touched -- the guard is `month === 1 && date === 29`.
  assert.strictEqual(iso(addUtcInterval(Date.UTC(2020, 1, 28), TIME_UNIT.year, 1)), '2021-02-28T00:00:00.000Z');
  assert.strictEqual(iso(addUtcInterval(Date.UTC(2020, 2, 29), TIME_UNIT.year, 1)), '2021-03-29T00:00:00.000Z',
    '29 March is not 29 February');
  assert.strictEqual(iso(addUtcInterval(WEDNESDAY_AFTERNOON, TIME_UNIT.year, 1)), '2022-03-17T14:37:52.483Z');
  assert.strictEqual(iso(addUtcInterval(WEDNESDAY_AFTERNOON, TIME_UNIT.year, 0)), iso(WEDNESDAY_AFTERNOON));
}

// --- DEFECT: the month clamp is computed in the target year but applied in the source year --------
// Found by this suite, and verified against the artifact at line 24324, which has the identical statement
// order -- so this is transcribed, not a porting slip.
//
// `addUtcInterval` clamps the day using `daysInMonth(targetMonth, sourceYear + yearCarry)`, which is the
// right year. But it then calls `setUTCMonth(targetMonth)` while the date is still in the SOURCE year, and
// only applies the year carry afterwards. When the carry moves INTO a leap year, the clamp picks 29 and
// `setUTCMonth` tries to put 29 February into a common year, which overflows to 1 March. The subsequent year
// carry then just shifts that March date.
//
// 31 Dec 2019 + 2 months walks through it: clamp reads February 2020 (29 days) and keeps day 29; then
// `setUTCMonth(1)` on a 2019 date gives 29 February 2019, which does not exist, so it rolls to 1 March 2019;
// the carry makes that 1 March 2020.
{
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2019, 11, 31), TIME_UNIT.month, 2)), '2020-03-01T00:00:00.000Z',
    'DEFECT: should be 2020-02-29',
  );
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2018, 0, 31), TIME_UNIT.month, 25)), '2020-03-01T00:00:00.000Z',
    'DEFECT: should be 2020-02-29',
  );
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2018, 0, 29), TIME_UNIT.month, -23)), '2016-03-01T00:00:00.000Z',
    'DEFECT: backwards too -- should be 2016-02-29',
  );

  // The defect has exactly one shape, established by sweeping every day 28-31 of every month from 2018 to
  // 2025 against every offset in [-30, 30] -- 20,130 combinations, of which 238 are wrong, and ALL of them
  // satisfy: target month is February, there is a non-zero year carry, and the target year is leap while the
  // source year is not. Asserting the shape rather than a list means a future fix cannot half-work.
  let wrong = 0;
  let checked = 0;
  for (let year = 2018; year <= 2025; year++) {
    for (let month = 0; month < 12; month++) {
      for (let day = 28; day <= 31; day++) {
        const instant = Date.UTC(year, month, day);
        if (new Date(instant).getUTCDate() !== day) continue;   // skip dates that do not exist
        for (let amount = -30; amount <= 30; amount++) {
          checked++;
          const absoluteMonth = month + amount;
          const targetMonth = ((absoluteMonth % 12) + 12) % 12;
          const yearCarry = Math.floor(absoluteMonth / 12);
          const targetYear = year + yearCarry;
          const intended = Date.UTC(targetYear, targetMonth, Math.min(day, daysInMonth(targetMonth, targetYear)));
          const actual = addUtcInterval(instant, TIME_UNIT.month, amount);
          if (actual === intended) continue;
          wrong++;
          assert.strictEqual(targetMonth, 1, 'only February is affected');
          assert.notStrictEqual(yearCarry, 0, 'only with a year carry');
          assert.strictEqual(daysInMonth(1, year), 28, 'source year is common');
          assert.strictEqual(daysInMonth(1, targetYear), 29, 'target year is leap');
          assert.ok(day >= 29, 'only a day the source February cannot hold');
          assert.strictEqual(iso(actual).slice(4), '-03-01T00:00:00.000Z', 'and it always lands on 1 March');
        }
      }
    }
  }
  assert.strictEqual(checked, 20130, 'sweep size is pinned so a narrower sweep is visible');
  assert.strictEqual(wrong, 238, 'defect footprint is pinned; a fix should bring this to 0');

  // Carrying OUT of a leap year is safe, because the clamp picks 28 and every February can hold 28.
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2020, 11, 31), TIME_UNIT.month, 2)), '2021-02-28T00:00:00.000Z',
    'leap source, common target: correct',
  );
  // And without a year carry February is fine, because source and target years are the same.
  assert.strictEqual(
    iso(addUtcInterval(Date.UTC(2020, 0, 31), TIME_UNIT.month, 1)), '2020-02-29T00:00:00.000Z',
    'no carry: correct',
  );
}

// --- DEFECT: a `Date` argument breaks the exact-unit path ------------------------------------------
// `addUtcInterval` returns `timestamp + milliseconds` for `week` and finer. With a number that is addition;
// with a `Date` it is STRING CONCATENATION, because `+` on a Date takes the default hint and stringifies.
// The calendar path is unaffected -- it goes through `new Date(timestamp)` first.
//
// Transcribed, not fixed: every call site in the ported tree passes a number, and the fix (coercing the
// argument) is a signature change the artifact does not justify. Pinned so the asymmetry is visible.
{
  const supplied = new Date(WEDNESDAY_AFTERNOON);
  const viaFastPath = addUtcInterval(supplied, TIME_UNIT.day, 2);
  assert.strictEqual(typeof viaFastPath, 'string', 'DEFECT: Date + number concatenates');
  assert.ok(viaFastPath.endsWith('172800000'), 'the millisecond delta is appended as text');
  // Whereas the calendar path handles a Date correctly.
  const viaCalendarPath = addUtcInterval(supplied, TIME_UNIT.month, 1);
  assert.strictEqual(typeof viaCalendarPath, 'number');
  assert.strictEqual(iso(viaCalendarPath), '2021-04-17T14:37:52.483Z');
  assert.strictEqual(supplied.getTime(), WEDNESDAY_AFTERNOON, 'and does not mutate the argument');
  // A numeric timestamp is correct on both paths, which is why this has never bitten.
  assert.strictEqual(typeof addUtcInterval(WEDNESDAY_AFTERNOON, TIME_UNIT.day, 2), 'number');
}

// --- `padToTwoDigits` ------------------------------------------------------------------------------
{
  assert.strictEqual(padToTwoDigits(0), '00');
  assert.strictEqual(padToTwoDigits(5), '05');
  assert.strictEqual(padToTwoDigits(42), '42', 'already wide enough');
  // The loop tests LENGTH, not magnitude, so wider values pass through rather than being truncated.
  assert.strictEqual(padToTwoDigits(123), '123');
  assert.strictEqual(padToTwoDigits(1234), '1234');
  assert.strictEqual(padToTwoDigits('7'), '07', 'strings are accepted');
  assert.strictEqual(padToTwoDigits(''), '00', 'and an empty string pads to two zeros');
}

// --- The token scanner -----------------------------------------------------------------------------
{
  // Global and multiline, so `replace` walks every token.
  assert.ok(DATE_TOKEN_PATTERN.global);
  assert.ok(DATE_TOKEN_PATTERN.multiline);
  // Every alternative in the pattern must have a formatter, and every formatter must be reachable.
  const tokens = Object.keys(DATE_TOKEN_FORMATTERS);
  for (const token of tokens) {
    assert.strictEqual(
      token.match(new RegExp(DATE_TOKEN_PATTERN.source))?.[0], token,
      `${token} is matched whole by the pattern`,
    );
  }
  assert.strictEqual(tokens.length, 27, 'formatter count is pinned so a lost token shows up here');
  // Where alternative order MATTERS: `yyyy` and `yy` are the only tokens without an optional-chain form, so
  // they rely on longest-first placement. Order between groups matching different characters is inert --
  // swapping `(f?f?f)` and `(s?s)` is an equivalent mutant, recorded as such rather than asserted.
  assert.ok(
    DATE_TOKEN_PATTERN.source.endsWith('yyyy|yy'),
    'yyyy precedes yy, or yy would shadow it',
  );
  assert.strictEqual(formatUtcDate(Date.UTC(1999, 0, 1), 'yyyy'), '1999', 'and yyyy still wins the run');
}
{
  // Greedy per alternative: the longest run wins, so `dddd` is one token and not two `dd`s.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'dddd'), 'Wednesday');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'ddd'), 'Wed');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'dd'), '17');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'd'), '17');
  // A run LONGER than the widest token splits, longest-first, rather than failing.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'ffff'), '4834', 'fff then f');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'sss'), '5252', 'ss then s');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'HHH'), '1414');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'ttttt'), 'PMPM', 'ttt then tt');
  // The realistic pattern the time bar uses.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'yyyy-MM-dd HH:mm:ss.fff'), '2021-03-17 14:37:52.483');
}

// --- DOC DEFECT: unmatched text is NOT safe, only non-token characters are ------------------------
// The comment on `DATE_TOKEN_PATTERN` says "Anything not matched is copied through verbatim, so separators
// need no escaping". The separator half is true, but the implication that literal TEXT is safe is not: any
// of `f s m h H t d M Q y` inside a literal is a token and gets formatted. There is no escape syntax.
//
// Code unchanged -- adding escaping would change every existing pattern's meaning. The comment in the source
// has been corrected to say non-token characters rather than "anything".
{
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'literal'), 'liPeral', 'the t became a meridiem');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'the'), 'P2e', 't and h both consumed');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'Month'), '3onP2');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'day'), '17ay');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'Sales'), 'Sale52');
  // Quoting does not help -- there is no escape mechanism at all.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, "'d'"), "'17'");
  // What IS safe: punctuation, whitespace, and letters outside the token set.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, '-- : / . , ( )'), '-- : / . , ( )');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'week 3'), 'week 3', 'w, e, k are not tokens');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'T'), 'T', 'uppercase T is not a token; lowercase t is');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'Z'), 'Z');
}

// --- DEFECT: `fff` pads to two digits, not three -------------------------------------------------
// `fff` asks for three digits of milliseconds but pads with `padToTwoDigits`, so any sub-100ms value is a
// character short. `ff` is correct (two digits of a two-digit quantity) and `f` needs no padding, which is
// how the slip survived -- only the widest form, and only below 100ms.
//
// Not fixed: the time bar lays its tick labels out against measured text, so changing a label's width is a
// rendering change, not just a formatting one.
{
  const at483 = Date.UTC(2021, 2, 17, 14, 37, 52, 483);
  const at42 = Date.UTC(2021, 0, 5, 9, 5, 3, 42);
  const at7 = Date.UTC(2021, 6, 4, 0, 30, 0, 7);
  assert.strictEqual(formatUtcDate(at483, 'fff'), '483', 'correct at or above 100ms');
  assert.strictEqual(formatUtcDate(at42, 'fff'), '42', 'DEFECT: should be 042');
  assert.strictEqual(formatUtcDate(at7, 'fff'), '07', 'DEFECT: should be 007');
  assert.strictEqual(formatUtcDate(at483, 'ss.fff'), '52.483');
  assert.strictEqual(formatUtcDate(at42, 'ss.fff'), '03.42', 'a character short');
  // The narrower forms are right, including their truncation.
  assert.strictEqual(formatUtcDate(at483, 'f'), '4', 'tenths, floored');
  assert.strictEqual(formatUtcDate(at483, 'ff'), '48', 'hundredths, floored');
  assert.strictEqual(formatUtcDate(at42, 'f'), '0');
  assert.strictEqual(formatUtcDate(at42, 'ff'), '04', 'padded correctly');
  assert.strictEqual(formatUtcDate(at7, 'ff'), '00');
}

// --- Individual token formatters -----------------------------------------------------------------
{
  // Afternoon, single-digit fields, midnight and noon. Midnight and noon are the cases the `% 12 || 12`
  // idiom exists for, and a 12-hour clock that reads 0 is the classic failure.
  const expectations = [
    [Date.UTC(2021, 2, 17, 14, 37, 52, 483), {
      s: '52', ss: '52', m: '37', mm: '37', h: '2', hh: '02', H: '14', HH: '14',
      t: 'P', tt: 'PM', ttt: 'PM', d: '17', dd: '17', ddd: 'Wed', dddd: 'Wednesday',
      M: '3', MM: '03', MMM: 'Mar', MMMM: 'March', MMMMM: 'M', Q: 'Q1', QQ: 'H1',
      yyyy: '2021', yy: '21',
    }],
    [Date.UTC(2021, 0, 5, 9, 5, 3, 42), {
      s: '3', ss: '03', m: '5', mm: '05', h: '9', hh: '09', H: '9', HH: '09',
      t: 'A', tt: 'AM', d: '5', dd: '05', ddd: 'Tue', dddd: 'Tuesday',
      M: '1', MM: '01', MMM: 'Jan', MMMM: 'January', MMMMM: 'J', Q: 'Q1', QQ: 'H1',
    }],
    [Date.UTC(2021, 6, 4, 0, 30, 0, 7), {
      h: '12', hh: '12', H: '0', HH: '00', t: 'A', tt: 'AM',
      ddd: 'Sun', dddd: 'Sunday', Q: 'Q3', QQ: 'H2',
    }],
    [Date.UTC(2021, 6, 4, 12, 0, 0, 0), {
      h: '12', hh: '12', H: '12', HH: '12', t: 'P', tt: 'PM', m: '0', mm: '00',
    }],
  ];
  for (const [instant, tokens] of expectations) {
    for (const [token, expected] of Object.entries(tokens)) {
      assert.strictEqual(formatUtcDate(instant, token), expected, `${iso(instant)} ${token}`);
    }
  }
  // Midnight and noon both read 12 on the 12-hour clock but differ in meridiem -- that pairing is the
  // whole point, so assert it as a pair.
  assert.strictEqual(formatUtcDate(Date.UTC(2021, 6, 4, 0), 'hh tt'), '12 AM');
  assert.strictEqual(formatUtcDate(Date.UTC(2021, 6, 4, 12), 'hh tt'), '12 PM');
}
{
  // `Q` and `QQ` share a shape but not a divisor: quarters are months/3, halves months/6, each with its own
  // locale letter. Asserted across all twelve months, since a wrong divisor agrees for part of the year.
  const quarters = ['Q1', 'Q1', 'Q1', 'Q2', 'Q2', 'Q2', 'Q3', 'Q3', 'Q3', 'Q4', 'Q4', 'Q4'];
  const halves = ['H1', 'H1', 'H1', 'H1', 'H1', 'H1', 'H2', 'H2', 'H2', 'H2', 'H2', 'H2'];
  for (let month = 0; month < 12; month++) {
    const instant = Date.UTC(2021, month, 1);
    assert.strictEqual(formatUtcDate(instant, 'Q'), quarters[month], `month ${month} quarter`);
    assert.strictEqual(formatUtcDate(instant, 'QQ'), halves[month], `month ${month} half`);
  }
}
{
  // `yy` runs the two-digit year through `padToTwoDigits`, so a year ending 00-09 keeps its leading zero.
  assert.strictEqual(formatUtcDate(Date.UTC(2005, 0, 1), 'yy'), '05');
  assert.strictEqual(formatUtcDate(Date.UTC(2000, 0, 1), 'yy'), '00');
  assert.strictEqual(formatUtcDate(Date.UTC(1999, 0, 1), 'yy'), '99');
  assert.strictEqual(formatUtcDate(Date.UTC(1900, 0, 1), 'yy'), '00', 'indistinguishable from 2000');
  assert.strictEqual(formatUtcDate(Date.UTC(1999, 0, 1), 'yyyy'), '1999');
}
{
  // `MMMMM` is the initial of the SHORT month name, not the long one. Same letter for both here, but the
  // source it reads from is what a mutant would swap.
  assert.strictEqual(DATE_TOKEN_FORMATTERS.MMMMM(new Date(Date.UTC(2021, 8, 1)), DEFAULT_DATE_LOCALE), 'S');
  const locale = { ...DEFAULT_DATE_LOCALE, shortMonths: [...DEFAULT_DATE_LOCALE.shortMonths] };
  locale.shortMonths[8] = 'Sept';
  locale.longMonths = [...DEFAULT_DATE_LOCALE.longMonths];
  locale.longMonths[8] = 'Xeptember';
  assert.strictEqual(formatUtcDate(Date.UTC(2021, 8, 1), 'MMMMM', locale), 'S', 'from shortMonths');
  assert.strictEqual(formatUtcDate(Date.UTC(2021, 8, 1), 'MMMM', locale), 'Xeptember');
}

// --- Locale substitution ---------------------------------------------------------------------------
{
  assert.deepStrictEqual(DEFAULT_DATE_LOCALE.ampm, ['AM', 'PM'], 'no extended pair by default');
  assert.strictEqual(DEFAULT_DATE_LOCALE.longDays[0], 'Sunday', 'day arrays are indexed by getUTCDay, 0 = Sun');
  assert.strictEqual(DEFAULT_DATE_LOCALE.longMonths.length, 12);
  assert.strictEqual(DEFAULT_DATE_LOCALE.shortMonths.length, 12);
  assert.strictEqual(DEFAULT_DATE_LOCALE.longDays.length, 7);
  assert.strictEqual(DEFAULT_DATE_LOCALE.shortDays.length, 7);
  assert.strictEqual(DEFAULT_DATE_LOCALE.quarter, 'Q');
  assert.strictEqual(DEFAULT_DATE_LOCALE.half, 'H');
}
{
  // `ttt` reads index 2/3 and falls back to 0/1 when the extended pair is absent. So a locale can add a long
  // form without disturbing `t` and `tt`, which is the reason for the fallback rather than a third array.
  const morning = Date.UTC(2021, 6, 4, 0, 30);
  const afternoon = Date.UTC(2021, 6, 4, 12, 0);
  assert.strictEqual(formatUtcDate(morning, 'ttt'), 'AM', 'falls back to index 0');
  assert.strictEqual(formatUtcDate(afternoon, 'ttt'), 'PM', 'falls back to index 1');
  const extended = { ...DEFAULT_DATE_LOCALE, ampm: ['AM', 'PM', 'in the morning', 'in the afternoon'] };
  assert.strictEqual(formatUtcDate(morning, 'ttt', extended), 'in the morning');
  assert.strictEqual(formatUtcDate(afternoon, 'ttt', extended), 'in the afternoon');
  assert.strictEqual(formatUtcDate(afternoon, 't', extended), 'P', 't still reads index 0/1');
  assert.strictEqual(formatUtcDate(afternoon, 'tt', extended), 'PM');
}
{
  // A caller-supplied locale replaces the default wholesale, and the default is used when none is given.
  const french = {
    ...DEFAULT_DATE_LOCALE,
    longDays: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
    longMonths: ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin',
      'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'],
    quarter: 'T', half: 'S',
  };
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'dddd', french), 'mercredi');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'MMMM', french), 'mars');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'Q QQ', french), 'T1 S1');
  // Falsy locales fall back to the default rather than throwing -- the guard is `locale || DEFAULT`.
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'dddd', undefined), 'Wednesday');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'dddd', null), 'Wednesday');
}
{
  // `formatUtcDate` accepts a Date as well as a number, and does not mutate it.
  const supplied = new Date(WEDNESDAY_AFTERNOON);
  assert.strictEqual(formatUtcDate(supplied, 'yyyy-MM-dd'), '2021-03-17');
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, 'yyyy-MM-dd'), '2021-03-17', 'same for a number');
  assert.strictEqual(supplied.getTime(), WEDNESDAY_AFTERNOON);
  assert.strictEqual(formatUtcDate(WEDNESDAY_AFTERNOON, ''), '', 'an empty pattern yields an empty string');
  // The input is unwrapped by a `typeof === 'number'` ternary, NOT by `new Date(x)`, so only the two
  // documented types work. An ISO string reaches the formatters unconverted and fails on the first accessor.
  // Pinned because `new Date(x)` would accept it and quietly change the accepted signature.
  assert.throws(() => formatUtcDate('2021-03-17', 'yyyy'), TypeError, 'a string is not accepted');
  assert.throws(() => formatUtcDate('2021-03-17T14:37:52Z', 'yyyy'), TypeError);
}

// --- The zone-crossing pair ----------------------------------------------------------------------
// These are the only two functions that touch local time, and they are inverses. Asserted relationally so
// the suite is valid in any host zone.
{
  const local = utcFieldsToLocalDate(WEDNESDAY_AFTERNOON);
  // The LOCAL reading of the result equals the UTC reading of the input. That is the whole contract.
  assert.deepStrictEqual(
    [local.getFullYear(), local.getMonth(), local.getDate(),
      local.getHours(), local.getMinutes(), local.getSeconds(), local.getMilliseconds()],
    [2021, 2, 17, 14, 37, 52, 483],
    'UTC fields re-read as local ones',
  );
  // It is a DIFFERENT instant wherever the host is not at UTC -- that is intended, not a bug.
  const offsetMinutes = local.getTimezoneOffset();
  assert.strictEqual(local.getTime() - WEDNESDAY_AFTERNOON, offsetMinutes * 60000,
    'shifted by exactly the host offset');
  assert.ok(local instanceof Date);
}
{
  // Every field must come from a `getUTC*` accessor. A mid-March fixture cannot show that for the YEAR,
  // because the local and UTC years only diverge within a host-offset's distance of 1 January. These two
  // instants straddle the boundary in both directions, so on any host east of UTC the first one has a
  // differing local year and on any host west of it the second does. (On a host exactly at UTC neither
  // diverges and the year accessor is genuinely unobservable -- which is a true statement about that host,
  // not a gap here.)
  const straddling = [
    [Date.UTC(2020, 11, 31, 23, 0, 0, 0), [2020, 11, 31, 23, 0, 0, 0]],
    [Date.UTC(2021, 0, 1, 1, 0, 0, 0), [2021, 0, 1, 1, 0, 0, 0]],
    [Date.UTC(2021, 0, 1, 0, 0, 0, 0), [2021, 0, 1, 0, 0, 0, 0]],
    [Date.UTC(2020, 11, 31, 23, 59, 59, 999), [2020, 11, 31, 23, 59, 59, 999]],
  ];
  for (const [instant, utcFields] of straddling) {
    const reread = utcFieldsToLocalDate(instant);
    assert.deepStrictEqual(
      [reread.getFullYear(), reread.getMonth(), reread.getDate(),
        reread.getHours(), reread.getMinutes(), reread.getSeconds(), reread.getMilliseconds()],
      utcFields,
      `${iso(instant)} re-read across the year boundary`,
    );
  }
}
{
  // `toUtcTimestamp` is the mirror image: local fields read out, rebuilt with Date.UTC. So a user who writes
  // `new Date(2020, 0, 1)` in any zone gets midnight 1 January 2020 UTC.
  assert.strictEqual(toUtcTimestamp(new Date(2020, 0, 1)), Date.UTC(2020, 0, 1));
  assert.strictEqual(toUtcTimestamp(new Date(2021, 2, 17, 14, 37, 52, 483)),
    Date.UTC(2021, 2, 17, 14, 37, 52, 483), 'all seven fields carried across');
  // And it round-trips with `utcFieldsToLocalDate` in either direction.
  assert.strictEqual(toUtcTimestamp(utcFieldsToLocalDate(WEDNESDAY_AFTERNOON)), WEDNESDAY_AFTERNOON);
}
{
  // A number is rounded to whole milliseconds.
  assert.strictEqual(toUtcTimestamp(1234.6), 1235);
  assert.strictEqual(toUtcTimestamp(1234.4), 1234);
  assert.strictEqual(toUtcTimestamp(0), 0);
  assert.strictEqual(toUtcTimestamp(-1000), -1000);
  assert.ok(Number.isNaN(toUtcTimestamp(NaN)), 'NaN is a number, so it survives as NaN');
  // Anything else yields `undefined` -- the artifact assigns nothing on that path, and callers test for it.
  for (const rejected of ['2020-01-01', null, undefined, {}, [], true, false]) {
    assert.strictEqual(toUtcTimestamp(rejected), undefined, `${JSON.stringify(rejected)} => undefined`);
  }
}

// --- The time-bar palette ------------------------------------------------------------------------
{
  assert.strictEqual(CATEGORY_PALETTE.length, 12, 'twelve qualitative colours, assigned to series in order');
  assert.ok(CATEGORY_PALETTE.every(colour => /^#[0-9a-f]{6}$/.test(colour)), 'all six-digit hex');
  assert.strictEqual(CATEGORY_PALETTE[0], '#a6cee3');
  assert.strictEqual(CATEGORY_PALETTE[11], '#b15928');
  assert.strictEqual(DEFAULT_SLIDER_COLOUR, 'rgba(32, 32, 200, 0.67)');
}
{
  // 80% lightness, and a NEW array -- the caller keeps the full-strength palette alongside it.
  const darkened = darkenPalette(CATEGORY_PALETTE);
  assert.notStrictEqual(darkened, CATEGORY_PALETTE, 'a copy, not the same array');
  assert.deepStrictEqual(CATEGORY_PALETTE.slice(0, 2), ['#a6cee3', '#1f78b4'], 'input untouched');
  assert.strictEqual(darkened.length, 12);
  assert.deepStrictEqual(
    darkened.slice(0, 3), ['rgb(106,173,208)', 'rgb(25,96,144)', 'rgb(141,207,81)'],
    'scaleLightness returns rgb() form, so the output is not hex',
  );
  assert.deepStrictEqual(darkenPalette([]), [], 'empty in, empty out');
  // Every entry is darker than its source, which is what a factor below 1 means on the HSL L channel.
  const luminance = colour => {
    const [r, g, b] = colour.startsWith('#')
      ? [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16))
      : colour.match(/\d+/g).map(Number);
    return r + g + b;
  };
  for (let index = 0; index < CATEGORY_PALETTE.length; index++) {
    assert.ok(
      luminance(darkened[index]) < luminance(CATEGORY_PALETTE[index]),
      `entry ${index} is darker than its source`,
    );
  }
}

console.log('MODULE: all assertions passed');
