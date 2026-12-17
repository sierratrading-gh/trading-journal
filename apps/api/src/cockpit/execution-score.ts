import {
  EXECUTION_COMPONENT_KEYS,
  type CockpitAlertType,
  type ExecutionComponentKey,
  type ExecutionScoreDto,
  type SessionGrade,
} from '@trading-journal/shared';

/**
 * The deterministic execution-score engine: a pure function over one
 * session's CLOSED trades + tilt alerts + plan that returns an objective process score,
 * split from P/L outcome. No I/O — the caller gathers the rows and persists nothing
 * (the score is computed on read). Kept pure so it's unit-testable and instant, mirroring
 * {@link ./tilt-engine.evaluateTiltRules}.
 *
 * Every dimension is scored ONLY when it applies; an inapplicable dimension is omitted
 * from the result, never scored as a demerit. In particular `stopRespected` is measured
 * only across trades that actually had a stop — trading on mental stops is a normal style
 * here and must never lower the score (style-neutral rule).
 */

/** One closed session trade as the scorer sees it (a thin projection of the Trade row). */
export interface ExecutionScoreTrade {
  id: string;
  direction: 'long' | 'short';
  /** An effective initial stop existed (auto-detected or manual). Gates `stopRespected`. */
  hasStop: boolean;
  /** The stop was moved further from entry while the trade was open. */
  stopWidened: boolean;
  /** The entry was opened AFTER the account crossed its daily stop (a rule violation). */
  violation: boolean;
}

/** A tilt alert as the scorer sees it — only the type + which trade it flagged. */
export interface ExecutionScoreAlert {
  type: CockpitAlertType;
  tradeId: string | null;
}

/** What is in effect for this session — decides which dimensions apply. */
export interface ExecutionScoreConfig {
  /** The day plan's bias, but ONLY when directional (long/short); null ⇒ skip the dimension. */
  bias: 'long' | 'short' | null;
  /** The self-imposed trade cap; null ⇒ skip the dimension. */
  maxTrades: number | null;
  /** The post-trade cooldown is active (cooldownSec > 0) — enables cooldownRespect. */
  cooldownActive: boolean;
  /** The revenge tilt rule is enabled — enables revengeFree. */
  revengeEnabled: boolean;
  /** The size-escalation tilt rule is enabled — enables sizeDiscipline. */
  sizeEscalationEnabled: boolean;
  /** A daily stop is in force somewhere (so lockout — and thus a violation — was possible). */
  dailyStopActive: boolean;
}

export interface ExecutionScoreInput {
  /** The session's CLOSED trades. An empty list ⇒ nothing to score (returns null). */
  trades: ExecutionScoreTrade[];
  alerts: ExecutionScoreAlert[];
  config: ExecutionScoreConfig;
}

/** Relative weight of each dimension in the overall mean — the loud tilt signals count more. */
const WEIGHTS: Record<ExecutionComponentKey, number> = {
  biasAdherence: 1,
  maxTrades: 1,
  cooldownRespect: 1,
  revengeFree: 1.5,
  sizeDiscipline: 1.5,
  stopRespected: 1,
  noViolations: 2,
};

/** A–F from a 0–100 score (standard 90/80/70/60 bands; no E, matching SESSION_GRADES). */
function gradeFromScore(score: number): SessionGrade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

/** 0..1 fraction → 0..100 percentage, clamped (guards a stray over-count). */
function pct(fraction: number): number {
  return Math.max(0, Math.min(1, fraction)) * 100;
}

/** Distinct trades (within this session's set) flagged by an alert of `type`. */
function offendingTrades(alerts: ExecutionScoreAlert[], type: CockpitAlertType, ids: Set<string>): number {
  const flagged = new Set<string>();
  for (const a of alerts) {
    if (a.type === type && a.tradeId && ids.has(a.tradeId)) flagged.add(a.tradeId);
  }
  return flagged.size;
}

/**
 * Score one session. Returns null when there is nothing to judge — no closed trades, or
 * no dimension applied (e.g. a bare session with every tilt rule off and no stops/plan).
 * `components` carries only the dimensions that applied, in canonical order.
 */
export function computeExecutionScore(input: ExecutionScoreInput): ExecutionScoreDto | null {
  const { trades, alerts, config } = input;
  const total = trades.length;
  if (total === 0) return null;
  const ids = new Set(trades.map((t) => t.id));

  // Raw 0..100 score per dimension, keyed — only applicable dimensions are set.
  const raw = new Map<ExecutionComponentKey, number>();

  if (config.bias) {
    const matched = trades.filter((t) => t.direction === config.bias).length;
    raw.set('biasAdherence', pct(matched / total));
  }
  if (config.maxTrades != null && config.maxTrades > 0) {
    // Within the cap ⇒ 100; over it ⇒ cap/count (a continuous penalty, not binary).
    raw.set('maxTrades', pct(config.maxTrades / total));
  }
  if (config.cooldownActive) {
    raw.set('cooldownRespect', pct(1 - offendingTrades(alerts, 'cooldown_violation', ids) / total));
  }
  if (config.revengeEnabled) {
    raw.set('revengeFree', pct(1 - offendingTrades(alerts, 'revenge', ids) / total));
  }
  if (config.sizeEscalationEnabled) {
    raw.set('sizeDiscipline', pct(1 - offendingTrades(alerts, 'size_escalation', ids) / total));
  }
  // Stops are a style — score adherence ONLY over trades that had one; skip entirely otherwise.
  const withStop = trades.filter((t) => t.hasStop);
  if (withStop.length > 0) {
    const widened = withStop.filter((t) => t.stopWidened).length;
    raw.set('stopRespected', pct(1 - widened / withStop.length));
  }
  if (config.dailyStopActive) {
    const violations = trades.filter((t) => t.violation).length;
    raw.set('noViolations', pct(1 - violations / total));
  }

  if (raw.size === 0) return null;

  let weightSum = 0;
  let weighted = 0;
  const components = EXECUTION_COMPONENT_KEYS.filter((k) => raw.has(k)).map((key) => {
    const value = raw.get(key)!;
    const weight = WEIGHTS[key];
    weightSum += weight;
    weighted += weight * value;
    return { key, score: Math.round(value), weight };
  });

  const overall = Math.round(weighted / weightSum);
  return { score: overall, grade: gradeFromScore(overall), components };
}
