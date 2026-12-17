import type { Bar } from './domain';
import type { TradeDirection } from './enums';

/**
 * Pure hesitation-cost scorer for a skipped trade. Given 1s bars, the
 * moment the setup triggered, and the intended direction, it prices the BEST favorable
 * move the trade would have offered over a window — the opportunity the hesitation forfeit
 * (a regret ceiling, always ≥ 0). No I/O: the caller loads the bars + point value.
 *
 * Entry is taken at the open of the first bar at/after `occurredAtMs` (the price available
 * the instant the trader could have acted). Returns null when no bar covers the window —
 * missing market data yields null, never a fabricated zero (style-neutral rule).
 */
export const MISSED_TRADE_WINDOW_SEC = 15 * 60;

export interface MissedTradeScore {
  /** Price the entry would have filled at (first bar open at/after the trigger). */
  entryPrice: number;
  /** Best favorable move over the window, in points (>= 0). */
  hesitationPoints: number;
  /** That move in account currency (points × pointValue). */
  hesitationUsd: number;
}

export function scoreMissedTrade(
  bars: readonly Bar[],
  occurredAtMs: number,
  direction: TradeDirection,
  pointValue: number,
  windowSec: number = MISSED_TRADE_WINDOW_SEC,
): MissedTradeScore | null {
  const toMs = occurredAtMs + windowSec * 1000;
  const window = bars.filter((b) => b.timeUtcMs >= occurredAtMs && b.timeUtcMs < toMs);
  if (window.length === 0) return null;

  const entryPrice = window[0]!.open;
  let hesitationPoints = 0;
  for (const b of window) {
    const move = direction === 'long' ? b.high - entryPrice : entryPrice - b.low;
    if (move > hesitationPoints) hesitationPoints = move;
  }
  const hesitationUsd = Math.round((hesitationPoints * pointValue + Number.EPSILON) * 100) / 100;
  return { entryPrice, hesitationPoints, hesitationUsd };
}
