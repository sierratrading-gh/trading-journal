import type { CockpitAlertType } from '@trading-journal/shared';

/**
 * The deterministic exception detector (solution-focused journaling): a pure
 * function that spots when a HISTORICALLY-FREQUENT tilt pattern DIDN'T fire today despite the
 * conditions for it. On such a day the trader did something right — the close wizard asks
 * what they did instead, building a personal best-practices checklist (the evidence-backed
 * inverse of mistake-dwelling). No I/O — the caller supplies today's tallies + the history.
 */

export interface ExceptionToday {
  /** Losing closed trades today (a loss < 0). */
  lossCount: number;
  /** Closed trades today. */
  tradeCount: number;
  /** The self-imposed trade cap, if set. */
  maxTrades: number | null;
  /** Tilt types that DID fire an alert today. */
  firedTypes: Set<CockpitAlertType>;
}

export interface ExceptionInput {
  today: ExceptionToday;
  /** Distinct recent trading days each tilt type fired (trailing window). */
  firedDaysByType: Map<CockpitAlertType, number>;
  /** A type is "historically frequent" at/above this many distinct firing days. */
  minFiredDays: number;
}

/**
 * The "condition was present today" test per pattern — i.e. the setup that USUALLY triggers
 * this tilt was there, so NOT firing it is a genuine exception worth celebrating. Ordered by
 * how valuable the best-practice is to capture; the first frequent-and-avoided one wins.
 */
const CHECKS: ReadonlyArray<{ type: CockpitAlertType; condition: (t: ExceptionToday) => boolean }> = [
  // Took a loss and kept trading, but never chased.
  { type: 'revenge', condition: (t) => t.lossCount >= 1 && t.tradeCount >= 2 },
  // Multiple losses but didn't spiral into the streak.
  { type: 'consecutive_losses', condition: (t) => t.lossCount >= 2 },
  // Took a loss and traded on, but didn't size up to win it back.
  { type: 'size_escalation', condition: (t) => t.lossCount >= 1 && t.tradeCount >= 2 },
  // Traded actively but spaced the entries — respected the cooldown.
  { type: 'cooldown_violation', condition: (t) => t.tradeCount >= 3 },
  // Approached the self-imposed cap but held the line.
  {
    type: 'overtrading',
    condition: (t) =>
      t.maxTrades != null &&
      t.maxTrades > 0 &&
      t.tradeCount >= Math.ceil(0.8 * t.maxTrades) &&
      t.tradeCount <= t.maxTrades,
  },
];

/**
 * The one pattern the trader notably AVOIDED today, or null when there's nothing to ask.
 * A pattern qualifies when it is historically frequent (fired on ≥ `minFiredDays` recent
 * days), its usual condition was present today, and yet it did NOT fire.
 */
export function detectException(input: ExceptionInput): CockpitAlertType | null {
  const { today, firedDaysByType, minFiredDays } = input;
  if (today.tradeCount === 0) return null;
  for (const check of CHECKS) {
    if ((firedDaysByType.get(check.type) ?? 0) < minFiredDays) continue; // not a frequent leak
    if (today.firedTypes.has(check.type)) continue; // it DID fire today — no exception
    if (check.condition(today)) return check.type;
  }
  return null;
}
