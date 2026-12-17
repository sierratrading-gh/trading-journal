import type { AutoCheckKey, CockpitAlertType, RuleCheckStatus } from '@trading-journal/shared';

/**
 * The per-trade signals an auto-verified playbook rule is derived from —
 * all already persisted, so the trader never re-enters what the data can prove:
 *   - `hasStop`/`stopWidened` come straight off the Trade row (the risk-attribution pass);
 *   - `alertTypes` is the set of CockpitAlert types that flagged THIS trade.
 * Kept pure + I/O-free so it's unit-testable and instant, mirroring the tilt/execution-score
 * engines. The caller gathers the rows.
 */
export interface AutoCheckSignals {
  /** An effective initial stop existed (auto-detected or manual). Gates `stop_respected`. */
  hasStop: boolean;
  /** The stop was moved further from entry while the trade was open. */
  stopWidened: boolean;
  /** Persisted CockpitAlert types flagging this trade. */
  alertTypes: Set<CockpitAlertType>;
}

/**
 * Derive one auto-checkable rule's follow/break status from a trade's signals.
 *
 * `stop_respected` is scored ONLY when a stop existed — trading on mental stops is a normal
 * style here and must never read as a break, so it returns `na` (excluded from the analytic,
 * never a demerit — style-neutral rule). The alert-based keys read a break iff the
 * matching tilt alert fired on this trade. `within_session` is reserved (no session-window
 * config in v1) and returns `na` until one exists.
 */
export function deriveAutoCheck(key: AutoCheckKey, s: AutoCheckSignals): RuleCheckStatus {
  switch (key) {
    case 'stop_respected':
      return !s.hasStop ? 'na' : s.stopWidened ? 'broken' : 'followed';
    case 'no_revenge':
      return s.alertTypes.has('revenge') ? 'broken' : 'followed';
    case 'cooldown_respected':
      return s.alertTypes.has('cooldown_violation') ? 'broken' : 'followed';
    case 'no_size_escalation':
      return s.alertTypes.has('size_escalation') ? 'broken' : 'followed';
    case 'no_violation':
      return s.alertTypes.has('daily_stop') ? 'broken' : 'followed';
    case 'within_session':
      return 'na';
  }
}
