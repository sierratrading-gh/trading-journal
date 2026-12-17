import type { CockpitAlertType, LeakStatus } from '@trading-journal/shared';

/**
 * The deterministic leak-register logic: pure functions over a leak's tilt
 * alerts and lifecycle state. No I/O — the service fetches rows, calls these, and persists.
 * Kept pure so the cost aggregation and the lifecycle transitions are unit-testable.
 */

/** A tilt alert as the leak compute sees it — its type, which trade it flagged, and when. */
export interface LeakAlertRow {
  type: CockpitAlertType;
  tradeId: string | null;
  createdAtMs: number;
}

export interface LeakCost {
  /** Summed realized P/L of the DISTINCT offending trades (a cost ⇒ negative). Rounded to cents. */
  costUsd: number;
  /** Number of alerts in the window (fires), including session-level ones with no trade. */
  occurrences: number;
  lastOccurrenceMs: number | null;
}

/**
 * Cost + occurrence stats for one leak over a set of already-filtered alerts (its type, in
 * the window). `pnlByTrade` maps a trade id to its realized net P/L. Each offending trade is
 * counted once even if it fired several alerts; session-level alerts (no trade) still count
 * as occurrences but contribute no dollar cost (they can't be attributed to a single trade).
 */
export function computeLeakCost(alerts: LeakAlertRow[], pnlByTrade: Map<string, number>): LeakCost {
  const trades = new Set<string>();
  let lastOccurrenceMs: number | null = null;
  for (const a of alerts) {
    if (lastOccurrenceMs === null || a.createdAtMs > lastOccurrenceMs) lastOccurrenceMs = a.createdAtMs;
    if (a.tradeId) trades.add(a.tradeId);
  }
  let cost = 0;
  for (const id of trades) cost += pnlByTrade.get(id) ?? 0;
  return { costUsd: Math.round(cost * 100) / 100, occurrences: alerts.length, lastOccurrenceMs };
}

/** A lifecycle transition the leak register should apply automatically, or null for none. */
export type LeakTransition = 'reopen' | 'verify' | null;

export interface LeakTransitionInput {
  status: LeakStatus;
  /** null ⇒ a manual leak; automatic transitions never apply to it. */
  type: CockpitAlertType | null;
  correction: string | null;
  correctionAtMs: number | null;
  verifiedFixedAtMs: number | null;
  cleanWeeksRequired: number;
  /** Whether an alert of this type fired AFTER verifiedFixedAt (⇒ the pattern recurred). */
  hasAlertAfterVerified: boolean;
  /** Whether an alert of this type fired since the correction was defined. */
  hasAlertSinceCorrection: boolean;
  nowMs: number;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The automatic lifecycle transition for a leak, or null to leave it as-is:
 *  - a FIXED leak that fired again after being verified ⇒ 'reopen';
 *  - a CORRECTING leak whose fix has stood for `cleanWeeksRequired` clean weeks (no alerts
 *    since the correction was defined) ⇒ 'verify' (mark it fixed).
 * Manual leaks (no type) are driven only by the trader — never auto-transitioned.
 */
export function deriveLeakTransition(input: LeakTransitionInput): LeakTransition {
  if (input.type === null) return null;
  if (input.status === 'fixed' && input.verifiedFixedAtMs !== null && input.hasAlertAfterVerified) {
    return 'reopen';
  }
  if (input.status === 'correcting' && input.correction && input.correctionAtMs !== null) {
    const elapsed = input.nowMs - input.correctionAtMs;
    if (elapsed >= input.cleanWeeksRequired * WEEK_MS && !input.hasAlertSinceCorrection) {
      return 'verify';
    }
  }
  return null;
}
