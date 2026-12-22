/**
 * DST-safe timezone helpers, dependency-free (built on `Intl`).
 *
 * Discipline: timestamps are stored UTC everywhere; conversion to a
 * display/exchange timezone happens only when needed. These helpers power two
 * backend needs: deriving the (contract, trading-day) set from executions, and
 * computing RTH session bounds to scope Databento fetches. Both must be correct
 * across DST transitions — the classic source of off-by-an-hour bugs.
 */

/**
 * Default display timezone when the user hasn't chosen one (the settings fallback,
 * not an env var). Distinct from exchange-session math (RTH bounds below), which
 * happens to share the same zone today. IANA name; DST-safe via `Intl`.
 */
export const DEFAULT_DISPLAY_TIMEZONE = 'America/New_York';

const PART_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = PART_FORMATTER_CACHE.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    PART_FORMATTER_CACHE.set(timeZone, f);
  }
  return f;
}

interface WallClock {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClockInTz(utcMs: number, timeZone: string): WallClock {
  const parts = partsFormatter(timeZone).formatToParts(new Date(utcMs));
  const get = (type: string): number => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * Offset (localWallClock − utc) in milliseconds at a given instant in a zone.
 * Positive for zones ahead of UTC, negative behind (ET is negative).
 */
export function timeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const wc = wallClockInTz(utcMs, timeZone);
  const asUtc = Date.UTC(wc.year, wc.month - 1, wc.day, wc.hour, wc.minute, wc.second);
  return asUtc - utcMs;
}

/** The calendar date ("YYYY-MM-DD") that a UTC instant falls on, in a given zone. */
export function tradingDateInTz(utcMs: number, timeZone: string): string {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  // en-CA yields ISO-style YYYY-MM-DD.
  return f.format(new Date(utcMs));
}

export interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number; // 0-23
  minute: number;
  /** Day of week in the target zone, 0=Sunday … 6=Saturday. */
  weekday: number;
  /** Local calendar date as "YYYY-MM-DD". */
  ymd: string;
}

/**
 * Local calendar parts of a UTC instant in a zone, for bucketing report dimensions
 * (hour-of-day, day-of-week, month, week). DST-safe via `Intl`: derive
 * these from here, never from a UTC `Date`'s getters, or trades near a DST boundary
 * land in the wrong hour/day bucket.
 */
export function localPartsInTz(utcMs: number, timeZone: string): LocalParts {
  const wc = wallClockInTz(utcMs, timeZone);
  // Weekday from the local calendar date — UTC midnight is DST-free, so this is a
  // pure label computation (not an instant), matching `monthGridDates`.
  const weekday = new Date(Date.UTC(wc.year, wc.month - 1, wc.day)).getUTCDay();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    year: wc.year,
    month: wc.month,
    day: wc.day,
    hour: wc.hour,
    minute: wc.minute,
    weekday,
    ymd: `${wc.year}-${pad(wc.month)}-${pad(wc.day)}`,
  };
}

/** Exchange-local hour the Globex futures session opens (18:00 ET → next session day). */
const GLOBEX_OPEN_HOUR = 18;

/**
 * The Globex *session* trading date ("YYYY-MM-DD") for a UTC instant. The CME
 * futures session runs ~18:00 (previous calendar day) → 17:00 exchange-local, so a
 * fill at/after 18:00 belongs to the *next* calendar day's session. Used to bucket
 * market-data fetches/reads, so both an overnight fill (e.g. 02:00, no roll) and an
 * evening fill (e.g. 23:50, rolled to the next day) map to the file whose full
 * session window contains them. DST-safe (offset resolved via `Intl`).
 *
 * Note: only affects market-data file bucketing — trade open/close timestamps and
 * the trades list use plain calendar dates, unchanged.
 */
export function globexSessionDate(utcMs: number, timeZone: string): string {
  const wc = wallClockInTz(utcMs, timeZone);
  let { year, month, day } = wc;
  if (wc.hour >= GLOBEX_OPEN_HOUR) {
    // Roll to the next calendar day; UTC date math handles month/year rollover.
    const rolled = new Date(Date.UTC(year, month - 1, day + 1));
    year = rolled.getUTCFullYear();
    month = rolled.getUTCMonth() + 1;
    day = rolled.getUTCDate();
  }
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Convert a wall-clock time in a zone to a UTC epoch (ms), DST-safe. Uses the
 * standard offset-correction technique: guess, measure the offset at the guess,
 * correct, then re-measure once to handle the rare DST-edge case.
 */
export function zonedWallClockToUtcMs(
  year: number,
  month: number, // 1-12
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = timeZoneOffsetMs(guess, timeZone);
  let utc = guess - offset1;
  const offset2 = timeZoneOffsetMs(utc, timeZone);
  if (offset2 !== offset1) {
    utc = guess - offset2;
  }
  return utc;
}

export interface SessionBounds {
  fromMs: number;
  toMs: number;
}

/** A Cockpit session day: its label plus the half-open [from, to) UTC window. */
export interface CockpitSessionWindow {
  /** "YYYY-MM-DD" — the calendar date the session STARTED on (display tz). */
  tradingDate: string;
  fromMs: number;
  toMs: number;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Build the [resetHour, next-day resetHour) window for a given start date (DST-safe). */
function sessionWindowForDate(
  year: number,
  month: number,
  day: number,
  timeZone: string,
  resetHour: number,
): CockpitSessionWindow {
  const fromMs = zonedWallClockToUtcMs(year, month, day, resetHour, 0, 0, timeZone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const toMs = zonedWallClockToUtcMs(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    resetHour,
    0,
    0,
    timeZone,
  );
  return { tradingDate: `${year}-${pad2(month)}-${pad2(day)}`, fromMs, toMs };
}

/**
 * The Cockpit "session" that contains `nowMs`, in the display zone. A session runs
 * [resetHour:00, next-day resetHour:00) and is labelled by its START calendar date.
 * `resetHour` 0 ⇒ the plain calendar day (matching the Calendar view). DST-safe.
 */
export function cockpitSessionBounds(
  nowMs: number,
  timeZone: string,
  resetHour: number,
): CockpitSessionWindow {
  const lp = localPartsInTz(nowMs, timeZone);
  let { year, month, day } = lp;
  // Before the reset hour we're still in the session that began the previous day.
  if (lp.hour < resetHour) {
    const prev = new Date(Date.UTC(year, month - 1, day - 1));
    year = prev.getUTCFullYear();
    month = prev.getUTCMonth() + 1;
    day = prev.getUTCDate();
  }
  return sessionWindowForDate(year, month, day, timeZone, resetHour);
}

/** The session window for an explicit start date ("YYYY-MM-DD") — for past sessions. */
export function cockpitSessionBoundsForDate(
  tradingDate: string,
  timeZone: string,
  resetHour: number,
): CockpitSessionWindow {
  const [y, m, d] = tradingDate.split('-').map(Number) as [number, number, number];
  return sessionWindowForDate(y, m, d, timeZone, resetHour);
}

/**
 * Add `n` calendar days to a "YYYY-MM-DD" date label (n may be negative). Pure label
 * math on UTC midnight (DST-free), matching how trading-date labels advance by calendar
 * day regardless of the session reset hour. Used to enumerate a week's session days.
 */
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/**
 * The week-start (Sunday) date label for a "YYYY-MM-DD" date — the week bucket key.
 * Sunday-start matches the analytics 'week' breakdown (a Globex week opens Sunday
 * evening). Pure label math on UTC midnight (DST-free).
 */
export function startOfWeekYmd(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return addDaysYmd(ymd, -weekday);
}

/** Regular Trading Hours for the CME equity session, in exchange-local (ET) wall time. */
export const RTH_OPEN = { hour: 9, minute: 30 } as const;
export const RTH_CLOSE = { hour: 16, minute: 0 } as const;

/** Full Globex session bounds: 18:00 prior calendar day → 17:00 trading date (exchange-local). */
export const GLOBEX_FULL_OPEN = { hour: 18, minute: 0 } as const;
export const GLOBEX_FULL_CLOSE = { hour: 17, minute: 0 } as const;

/**
 * UTC bounds of the RTH cash session (09:30–16:00 ET) for a trading date, with an
 * optional symmetric buffer in minutes. DST-safe, so the same call is correct in
 * March and July. `timeZone` defaults to America/New_York (the exchange zone).
 */
export function rthSessionBoundsUtc(
  tradingDate: string, // "YYYY-MM-DD"
  timeZone = 'America/New_York',
  bufferMinutes = 5,
): SessionBounds {
  const [y, m, d] = tradingDate.split('-').map(Number) as [number, number, number];
  const openMs = zonedWallClockToUtcMs(y, m, d, RTH_OPEN.hour, RTH_OPEN.minute, 0, timeZone);
  const closeMs = zonedWallClockToUtcMs(y, m, d, RTH_CLOSE.hour, RTH_CLOSE.minute, 0, timeZone);
  return {
    fromMs: openMs - bufferMinutes * 60_000,
    toMs: closeMs + bufferMinutes * 60_000,
  };
}

/**
 * UTC bounds of the full ~23h CME Globex session (18:00 previous calendar day → 17:00
 * tradingDate in `timeZone`) with symmetric `bufferMinutes` padding. DST-safe on both
 * endpoints independently so spring-forward and fall-back transition sessions produce
 * exact UTC timestamps.
 */
export function fullGlobexSessionBoundsUtc(
  tradingDate: string, // "YYYY-MM-DD"
  timeZone = 'America/New_York',
  bufferMinutes = 5,
): SessionBounds {
  const prevDate = addDaysYmd(tradingDate, -1);
  const [py, pm, pd] = prevDate.split('-').map(Number) as [number, number, number];
  const [y, m, d] = tradingDate.split('-').map(Number) as [number, number, number];
  const openMs = zonedWallClockToUtcMs(py, pm, pd, GLOBEX_FULL_OPEN.hour, GLOBEX_FULL_OPEN.minute, 0, timeZone);
  const closeMs = zonedWallClockToUtcMs(y, m, d, GLOBEX_FULL_CLOSE.hour, GLOBEX_FULL_CLOSE.minute, 0, timeZone);
  return {
    fromMs: openMs - bufferMinutes * 60_000,
    toMs: closeMs + bufferMinutes * 60_000,
  };
}

/**
 * Resolve the UTC epoch-ms cutoff until which post-exit MFE/MAE should be measured
 * for a closed trade.
 *
 * - Trades closed inside RTH [09:30, 16:00) exchange-tz use `rules.rth`.
 * - Trades closed outside RTH (overnight/premarket/post-RTH) use `rules.globex`.
 * - Default for both is `rth_close` (16:00 ET of that Globex session's tradingDate).
 * - If a trade closed at or after the resolved cutoff (e.g. a 16:15 ET post-RTH exit
 *   when cutoff is `rth_close`), it falls back to the Globex session close (17:00 ET)
 *   so post-RTH trades still receive post-exit tracking through end of session.
 */
export function resolvePostExitCutoffUtc(
  closedAtUtcMs: number,
  rules: {
    rth: { mode: 'rth_close' | 'globex_close' | 'custom'; customTime?: string };
    globex: { mode: 'rth_close' | 'globex_close' | 'custom'; customTime?: string };
  },
  timeZone = 'America/New_York',
  /** Optional UTC epoch ms of the next trade's open on the same account & instrument — caps the window. */
  nextTradeOpenedAtMs?: number | null,
): number {
  const tradingDate = globexSessionDate(closedAtUtcMs, timeZone);
  const [y, m, d] = tradingDate.split('-').map(Number) as [number, number, number];
  const rthOpenMs = zonedWallClockToUtcMs(y, m, d, RTH_OPEN.hour, RTH_OPEN.minute, 0, timeZone);
  const rthCloseMs = zonedWallClockToUtcMs(y, m, d, RTH_CLOSE.hour, RTH_CLOSE.minute, 0, timeZone);
  const globexCloseMs = zonedWallClockToUtcMs(y, m, d, GLOBEX_FULL_CLOSE.hour, GLOBEX_FULL_CLOSE.minute, 0, timeZone);

  const isRth = closedAtUtcMs >= rthOpenMs && closedAtUtcMs < rthCloseMs;
  const rule = isRth ? rules.rth : rules.globex;

  let cutoffMs: number;
  if (rule.mode === 'globex_close') {
    cutoffMs = globexCloseMs;
  } else if (rule.mode === 'custom' && rule.customTime && /^([01]\d|2[0-3]):[0-5]\d$/.test(rule.customTime)) {
    const [ch, cm] = rule.customTime.split(':').map(Number) as [number, number];
    // Hours >= 18 belong to the previous calendar day of this Globex session.
    const targetDate = ch >= GLOBEX_OPEN_HOUR ? addDaysYmd(tradingDate, -1) : tradingDate;
    const [ty, tm, td] = targetDate.split('-').map(Number) as [number, number, number];
    cutoffMs = Math.min(globexCloseMs, zonedWallClockToUtcMs(ty, tm, td, ch, cm, 0, timeZone));
  } else {
    cutoffMs = rthCloseMs;
  }

  // If the trade closed at or after the configured cutoff (e.g. post-RTH 16:15 ET),
  // fall back to Globex close (17:00 ET).
  if (closedAtUtcMs >= cutoffMs && closedAtUtcMs < globexCloseMs) {
    cutoffMs = globexCloseMs;
  }

  // Never extend past the next trade's entry on the same account & instrument.
  if (nextTradeOpenedAtMs !== undefined && nextTradeOpenedAtMs !== null && Number.isFinite(nextTradeOpenedAtMs)) {
    cutoffMs = Math.min(cutoffMs, nextTradeOpenedAtMs);
  }
  return cutoffMs;
}
