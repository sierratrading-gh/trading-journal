/**
 * Execution-quality ranking for one session's closed trades — the ordering
 * behind the close wizard's best/worst trade pickers, so the two lists open with the
 * trades most worth looking at rather than in clock order.
 *
 * Three dimensions, in the order they matter: how profitable the trade was, how much of
 * the favourable move it actually captured (MFE efficiency), and how much adverse heat it
 * sat through (MAE, least is best). P/L is min-maxed within the session and MAE inverted,
 * because both are only meaningful RELATIVE to the day's other trades — the same $200 of
 * heat is routine on one size and alarming on another. MFE efficiency is already an
 * absolute 0..1 capture fraction, so it is used as-is and stays comparable across days.
 *
 * Excursion data needs market data, which is often missing (unfetched bars, a fresh
 * import). A trade without it is scored on the dimensions it HAS rather than being
 * docked for the gap — the same "style rule" the execution score follows for missing
 * stops. {@link TradeQualityScore.hasExcursion} says which trades were fully ranked, so
 * the UI can be honest about it.
 *
 * Pure and I/O-free, like the tilt engine and execution score: the caller gathers the
 * rows, and nothing is persisted.
 */

/** One closed trade as the ranker sees it — a thin projection of the feed row. */
export interface TradeQualityInput {
  id: string;
  /** Realized P/L in the account currency (net when priced, else gross). */
  pnl: number;
  /** Fraction of the favourable excursion captured, 0..1. Null ⇒ no market data. */
  mfeEfficiency: number | null;
  /** Peak adverse excursion in currency, POSITIVE (>= 0). Null ⇒ no market data. */
  maeUsd: number | null;
}

/** One ranked trade. Scores are only comparable within the session they were computed for. */
export interface TradeQualityScore {
  id: string;
  /** Composite 0..100 — higher is a better-executed trade. */
  score: number;
  /** Whether excursion data was available, i.e. whether all three dimensions applied. */
  hasExcursion: boolean;
}

/**
 * Relative weight per dimension. P/L leads (it is what the trader asks first), efficiency
 * follows (did the trade take what the move offered), and heat sat through breaks ties.
 */
const WEIGHT_PNL = 2;
const WEIGHT_EFFICIENCY = 1.5;
const WEIGHT_MAE = 1;

/**
 * Position `value` in [0, 1] within [min, max]. A collapsed range (every trade equal, or a
 * single trade) can't discriminate, so it returns the neutral midpoint rather than
 * arbitrarily crowning one row.
 */
function normalize(value: number, min: number, max: number): number {
  if (!(max > min)) return 0.5;
  return (value - min) / (max - min);
}

/**
 * Rank a session's closed trades BEST first. The worst-first list is this list reversed —
 * exactly the same ordering read backwards, so the two pickers can never disagree about
 * which trade was the day's standout.
 *
 * Ties break on P/L and then id, keeping the order stable across re-renders (the Cockpit
 * feed re-fetches on every trade event).
 */
export function rankTradeQuality(trades: readonly TradeQualityInput[]): TradeQualityScore[] {
  if (trades.length === 0) return [];

  const pnls = trades.map((t) => t.pnl);
  const pnlMin = Math.min(...pnls);
  const pnlMax = Math.max(...pnls);
  // MAE is normalized only over the trades that HAVE it: folding absent values in as 0
  // would read as "took no heat" and flatter exactly the trades we know least about.
  const maes = trades.map((t) => t.maeUsd).filter((m): m is number => m != null);
  const maeMin = maes.length > 0 ? Math.min(...maes) : 0;
  const maeMax = maes.length > 0 ? Math.max(...maes) : 0;

  const scored = trades.map((t) => {
    let weighted = normalize(t.pnl, pnlMin, pnlMax) * WEIGHT_PNL;
    let weightSum = WEIGHT_PNL;

    if (t.mfeEfficiency != null) {
      weighted += Math.max(0, Math.min(1, t.mfeEfficiency)) * WEIGHT_EFFICIENCY;
      weightSum += WEIGHT_EFFICIENCY;
    }
    if (t.maeUsd != null) {
      // Inverted: the least heat scores highest.
      weighted += (1 - normalize(t.maeUsd, maeMin, maeMax)) * WEIGHT_MAE;
      weightSum += WEIGHT_MAE;
    }

    return {
      id: t.id,
      score: Math.round((weighted / weightSum) * 100),
      hasExcursion: t.mfeEfficiency != null || t.maeUsd != null,
      pnl: t.pnl,
    };
  });

  scored.sort((a, b) => b.score - a.score || b.pnl - a.pnl || a.id.localeCompare(b.id));
  return scored.map(({ id, score, hasExcursion }) => ({ id, score, hasExcursion }));
}
