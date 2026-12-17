/**
 * Pure reference-risk estimator — the fourth rung of the attribution ladder, for the
 * trades the first three can't reach. DB-free and deterministic like its sibling
 * `risk-attribution.ts`; the service loads rows, maps Decimals and writes the result.
 *
 * Why it exists: mental stops are this journal's normal style, so most
 * trades carry no resting stop and get no R. Those trades are instead measured against
 * the risk the trader demonstrably takes on that symbol:
 *
 *     riskUsd = referenceRiskPoints × qtyTotal × pointValue
 *     R       = (netPnl ?? grossPnl) / riskUsd
 *
 * so an estimated R reads "P/L in multiples of what I normally risk per contract here".
 *
 * ## Why the denominator ignores the trade
 *
 * The denominator depends only on the symbol and the size taken — never on how the trade
 * turned out. That is deliberate, and it is the second attempt at this.
 *
 * The first modelled the implicit stop from the trade's own MAE (`worst heat + buffer`,
 * capped at the reference). The cap stopped losers pinning at ≈−1R, but MAE is correlated
 * with the outcome in the other direction too: a winner that goes your way immediately has
 * almost no heat, so its denominator collapsed to the buffer and its R ballooned. On this
 * journal's history that inflated the average winner 2.3x (+1.364R vs +0.588R) while
 * leaving losers ≈unchanged, because the cap already bound on them. A −$1,060 day reported
 * +60R. Any outcome-derived denominator has some version of this bug; the fix is to not
 * derive it from the outcome.
 *
 * The cost is real: R no longer distinguishes a clean entry from one that sat through
 * heat. That signal belongs in `mfeEfficiency` / `avgHeatRatio`, which measure it directly
 * rather than smuggling it into the R denominator.
 */

/** A closed trade's inputs for the estimate. All plain numbers, account currency / points. */
export interface RiskEstimateInput {
  status: 'open' | 'closed';
  /** Realized P/L driving R: netPnl ?? grossPnl; null while open. */
  pnl: number | null;
  /** Peak size — the risk dollars are measured at it, so R stays per-contract. */
  qtyTotal: number;
  pointValue: number;
}

export interface RiskEstimateConfig {
  /**
   * This symbol's reference risk, in POINTS PER CONTRACT: the risk this trader
   * demonstrably takes here (explicit per-instrument setting, else the median of their
   * stop-attributed trades). Null ⇒ no estimate can be made.
   */
  referenceRiskPoints: number | null;
}

export interface RiskEstimate {
  /** The reference risk per contract — matches the attributed field's units. */
  initialRiskPoints: number;
  /** riskPoints × qtyTotal × pointValue — the R denominator. */
  initialRiskUsd: number;
  /** (netPnl ?? grossPnl) / initialRiskUsd; null while open. */
  rMultiple: number | null;
}

/**
 * Estimate one trade's risk, or null when it can't be estimated: still open, no reference
 * for its symbol, or zero/absent size. Unlike the attributed path this needs no market
 * data, so coverage is limited only by whether the symbol has a reference.
 */
export function estimateRisk(trade: RiskEstimateInput, config: RiskEstimateConfig): RiskEstimate | null {
  if (trade.status !== 'closed') return null;
  if (trade.qtyTotal <= 0 || trade.pointValue <= 0) return null;

  const points = config.referenceRiskPoints;
  if (points === null || !(points > 0)) return null;

  const initialRiskUsd = round2(points * trade.qtyTotal * trade.pointValue);
  if (initialRiskUsd <= 0) return null;

  return {
    initialRiskPoints: points,
    initialRiskUsd,
    // Same rounding as the attributed path, so the two R's are directly comparable.
    rMultiple: trade.pnl === null ? null : Math.round((trade.pnl / initialRiskUsd) * 10_000) / 10_000,
  };
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
