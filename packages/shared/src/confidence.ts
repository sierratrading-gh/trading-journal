import type { GroupStat, StatBlock } from './analytics';
import { CONFIDENCE_LEVELS, type TradeConfidence } from './enums';

/**
 * Confidence-at-entry helpers shared by the API and web: the calibration read for the
 * Reports card, and the timing of the "rate your entry" reminder. Pure — no I/O.
 */

/** Breakdown group key for trades without a rating (the analytics UNTAGGED bucket). */
export const CONFIDENCE_UNRATED_KEY = '__untagged__';

/** A level needs at least this many trades before its stats count toward the verdict. */
export const CALIBRATION_MIN_SAMPLE = 10;

/** Rank-correlation magnitude at which confidence is read as tracking (or inverting) results. */
export const CALIBRATION_RHO_THRESHOLD = 0.5;

/** Seconds after the entry fill before an unrated trade triggers the reminder. */
export const CONFIDENCE_REMINDER_DELAY_MS = 10_000;

export type CalibrationVerdict = 'calibrated' | 'inverted' | 'flat' | 'insufficient';

export interface CalibrationRow {
  /** 1–5, or null for the not-rated bucket. */
  level: TradeConfidence | null;
  stats: StatBlock;
  /** Below {@link CALIBRATION_MIN_SAMPLE}: shown, but excluded from the verdict. */
  lowSample: boolean;
}

export interface ConfidenceCalibration {
  /** Rated levels 5 → 1 (only those with trades), then the not-rated bucket if present. */
  rows: CalibrationRow[];
  verdict: CalibrationVerdict;
  /** Spearman rank correlation of level vs expectancy over the sampled levels; null if insufficient. */
  rho: number | null;
  /** Rated trades / all trades in the window; null when there are no trades. */
  ratedShare: number | null;
  ratedCount: number;
  totalCount: number;
}

/** Average ranks (1-based), ties sharing the mean of their positions. */
function ranks(values: number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length);
  for (let start = 0; start < order.length; ) {
    let end = start;
    while (end + 1 < order.length && order[end + 1]!.v === order[start]!.v) end++;
    const avg = (start + end) / 2 + 1;
    for (let k = start; k <= end; k++) out[order[k]!.i] = avg;
    start = end + 1;
  }
  return out;
}

/** Spearman's rho via Pearson correlation of the ranks (tie-safe). Null when undefined. */
export function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 2) return null;
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = xs.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const a = rx[i]! - mx;
    const b = ry[i]! - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  if (dx === 0 || dy === 0) return null; // all-equal expectancy ⇒ no ordering to correlate
  return num / Math.sqrt(dx * dy);
}

/**
 * Read a `confidence` breakdown as a calibration check: does higher conviction at entry
 * actually come with higher expectancy? Only levels with enough trades vote; the
 * not-rated bucket is shown but never part of the correlation (unrated ≠ low conviction).
 */
export function confidenceCalibration(groups: GroupStat[]): ConfidenceCalibration {
  const byLevel = new Map<TradeConfidence, StatBlock>();
  let unrated: StatBlock | null = null;
  for (const g of groups) {
    if (g.key === CONFIDENCE_UNRATED_KEY) {
      unrated = g.stats;
      continue;
    }
    const n = Number(g.key);
    if ((CONFIDENCE_LEVELS as readonly number[]).includes(n)) byLevel.set(n as TradeConfidence, g.stats);
  }

  const rows: CalibrationRow[] = [];
  for (const level of [...CONFIDENCE_LEVELS].reverse()) {
    const stats = byLevel.get(level);
    if (stats && stats.tradeCount > 0) {
      rows.push({ level, stats, lowSample: stats.tradeCount < CALIBRATION_MIN_SAMPLE });
    }
  }
  const ratedCount = rows.reduce((s, r) => s + r.stats.tradeCount, 0);
  const unratedCount = unrated?.tradeCount ?? 0;
  if (unrated && unratedCount > 0) {
    rows.push({ level: null, stats: unrated, lowSample: unratedCount < CALIBRATION_MIN_SAMPLE });
  }
  const totalCount = ratedCount + unratedCount;

  const voting = rows.filter((r): r is CalibrationRow & { level: TradeConfidence } => r.level !== null && !r.lowSample);
  let rho: number | null = null;
  let verdict: CalibrationVerdict = 'insufficient';
  if (voting.length >= 3) {
    rho = spearman(
      voting.map((r) => r.level),
      voting.map((r) => r.stats.expectancy),
    );
    verdict =
      rho === null
        ? 'flat'
        : rho >= CALIBRATION_RHO_THRESHOLD
          ? 'calibrated'
          : rho <= -CALIBRATION_RHO_THRESHOLD
            ? 'inverted'
            : 'flat';
  }

  return {
    rows,
    verdict,
    rho,
    ratedShare: totalCount > 0 ? ratedCount / totalCount : null,
    ratedCount,
    totalCount,
  };
}

/**
 * Milliseconds to wait before checking whether a just-opened trade was rated: measured
 * from the entry fill (`triggeredAt`), not from when the event reached the browser, and
 * never negative. A missing/unparseable fill time falls back to the full delay.
 */
export function confidenceReminderDelayMs(
  triggeredAt: string | undefined,
  nowMs: number,
  delayMs = CONFIDENCE_REMINDER_DELAY_MS,
): number {
  const t = triggeredAt ? Date.parse(triggeredAt) : NaN;
  if (!Number.isFinite(t)) return delayMs;
  return Math.max(0, t + delayMs - nowMs);
}
