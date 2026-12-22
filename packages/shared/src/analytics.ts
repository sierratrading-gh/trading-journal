import type { BreakdownDimension } from './enums';

/**
 * Pure, dependency-free analytics engine. The reporting layer is "one StatBlock
 * sliced by a key": every report is `groupBy` + `summarize` over a set of CLOSED
 * trades. Kept DB- and `Intl`-free so it is exhaustively unit-testable
 * — the API service resolves timezone-dependent group keys (hour/day-of-week/…)
 * before calling in, and `calendar.ts` reuses `round2`/`runUpRunDown` from here.
 *
 * P/L conventions match the calendar: each trade contributes its
 * realized `pnl` (the service applies `netPnl ?? grossPnl`); a win is `pnl > 0`, a
 * loss `pnl < 0`, and `pnl === 0` is a scratch (counted, but neither win nor loss).
 */

import type { RiskSource, RuleCheckStatus } from './enums';

/** Round a money value to whole cents, killing float-summation noise. */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Round an R-multiple to 2 decimals (R is a small ratio; cents-style noise-kill). */
function roundR(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Max run-up (the highest the cumulative curve reaches, >= 0) and max run-down (the
 * largest peak-to-trough drawdown of that curve, >= 0), over P/L already ordered by
 * close time. Shared with `computeCalendarDay` so both report the identical figure.
 */
export function runUpRunDown(orderedPnls: readonly number[]): { maxRunUp: number; maxRunDown: number } {
  let cum = 0;
  let peak = 0;
  let maxRunUp = 0;
  let maxRunDown = 0;
  for (const pnl of orderedPnls) {
    cum += pnl;
    if (cum > peak) peak = cum;
    if (cum > maxRunUp) maxRunUp = cum;
    const drawdown = peak - cum;
    if (drawdown > maxRunDown) maxRunDown = drawdown;
  }
  return { maxRunUp, maxRunDown };
}

/** One closed trade's contribution to an aggregation, resolved to plain numbers. */
export interface AnalyticsTradeInput {
  /** Realized P/L driving win/loss + every sum: `netPnl ?? grossPnl` (service applies). */
  pnl: number;
  grossPnl: number;
  qty: number;
  commission: number;
  fees: number;
  /** Open→close seconds; null when somehow missing (excluded from the duration mean). */
  durationSec: number | null;
  /** Trade close time, UTC epoch seconds (ordering + equity-curve x-axis). */
  closedAtSec: number;
  /** Excursion in account currency; null when market data was unavailable. */
  mfeUsd: number | null;
  maeUsd: number | null;
  /** Captured fraction of the favorable move [0..1]; null when no market data. */
  mfeEfficiency: number | null;
  /**
   * Planned initial risk in account currency (R denominator), from the R-multiple
   * layer. Null when no stop was attributable — a NORMAL outcome (mental-stop
   * style): such trades are silently excluded from R-denominated stats and only
   * surface via the informational coverage figure. R is computed here as
   * `pnl / initialRiskUsd` so it follows the caller's net/gross basis.
   */
  initialRiskUsd: number | null;
  /**
   * Where that risk came from. `estimated` means there was no resting stop and the
   * denominator is a modelled implicit stop (MAE + buffer, capped at the symbol's
   * reference risk) rather than evidence — it still counts toward R, but the coverage
   * figure reports it separately so a mostly-modelled R sample can never read as a
   * mostly-measured one.
   */
  riskSource: RiskSource | null;
  /**
   * Risk-constrained best-exit P/L in account currency (gross basis, like mfeUsd), from
   * the excursion pass. Null when no market data or no cap to trail by;
   * compared against grossPnl it prices the give-back vs the disciplined ideal exit.
   */
  bestExitUsd: number | null;
  /** Post-exit continuation MFE/MAE in account currency (or report denom); null when unavailable. */
  postExitMfeUsd?: number | null;
  postExitMaeUsd?: number | null;
}

/** The headline metric block — the same shape powers the scorecard and every group. */
export interface StatBlock {
  netPnl: number;
  grossPnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
  /** Trades with exactly zero P/L (neither win nor loss). */
  scratches: number;
  /** wins / (wins + losses) — excludes scratches; 0 when nothing is decided. */
  winRate: number;
  grossProfit: number;
  /** Sum of losing trades' P/L as a positive number. */
  grossLoss: number;
  /** grossProfit / grossLoss; null when there were no losing trades. */
  profitFactor: number | null;
  largestWin: number;
  /** Most negative trade P/L (<= 0). */
  largestLoss: number;
  avgWin: number;
  /** Mean losing-trade P/L (<= 0). */
  avgLoss: number;
  /** avgWin / |avgLoss| (reward-to-risk); null when there were no losing trades. */
  payoffRatio: number | null;
  /** Mean P/L per trade (scratches included in the denominator). */
  expectancy: number;
  maxRunUp: number;
  maxRunDown: number;
  totalVolume: number;
  totalCommission: number;
  totalFees: number;
  /** Mean hold time over trades with a known duration; null when none do. */
  avgDurationSec: number | null;
  /** Means over trades with market data only (null-aware); null when none have it. */
  avgMfeUsd: number | null;
  avgMaeUsd: number | null;
  avgMfeEfficiency: number | null;
  // --- Exit-quality stats — over trades with market data ONLY.
  // Quietly partial, like the excursion means above: no market data ⇒ excluded, not zero.
  /** Mean profit left on the table, MFE − realized (>= 0), in currency; null when none. */
  avgGiveBackUsd: number | null;
  /** Mean adverse-heat-to-opportunity ratio, MAE / MFE (>= 0); null when none. */
  avgHeatRatio: number | null;
  /** Total currency the risk-constrained ideal exit would add over realized (signed);
   *  null when no trade had a best-exit. The dollar cost of exit timing. */
  bestExitUpliftUsd: number | null;
  // --- Post-exit continuation stats — over trades with post-exit excursion data ONLY.
  /** Trades carrying post-exit MFE/MAE data. */
  postExitCount: number;
  /** Mean post-exit MFE in currency (or report denom); null when none. */
  avgPostExitMfeUsd: number | null;
  /** Median post-exit MFE in currency (or report denom); null when none. */
  medianPostExitMfeUsd: number | null;
  /** Mean post-exit MAE in currency (or report denom); null when none. */
  avgPostExitMaeUsd: number | null;
  // --- R-multiple stats — over trades that have a risk denominator ONLY.
  // Quietly partial by design: absence of a stop is a style, never a violation.
  /** Trades carrying a usable initial risk, attributed or estimated (the R sample size). */
  rCount: number;
  /** rCount / tradeCount — the informational coverage figure; null when no trades. */
  rCoverage: number | null;
  /**
   * How that sample splits. `rAttributedCount` had a real stop to measure against;
   * `rEstimatedCount` had its denominator modelled from MAE (capped at the symbol's
   * reference risk). They sum to `rCount`. Reported separately because a sample that is
   * mostly modelled deserves to be read as such — the R itself is directionally right,
   * but it rests on a counterfactual, not on an order the trader actually placed.
   */
  rAttributedCount: number;
  rEstimatedCount: number;
  /** Mean R over the R sample (expectancy in R); null when the sample is empty. */
  avgR: number | null;
  /** Mean winning-trade R (> 0) / mean losing-trade R (< 0); null when none. */
  avgWinR: number | null;
  avgLossR: number | null;
  /** Longest run of consecutive wins / losses, in close-time order (scratches reset both). */
  maxWinStreak: number;
  maxLossStreak: number;
  // --- Disposition metric — hold time split by outcome. Medians (robust
  // to the odd runner/quick scratch) over trades with a known duration on each side.
  /** Median winning-trade hold in seconds; null when no winner has a known duration. */
  winnerHoldMedianSec: number | null;
  /** Median losing-trade hold in seconds; null when no loser has a known duration. */
  loserHoldMedianSec: number | null;
  /**
   * loserHoldMedian / winnerHoldMedian. Above 1 means losers are held longer than
   * winners — the disposition effect (Locke & Mann: the least successful futures traders
   * hold losers longest). Null when either side is empty or the winner median is 0.
   */
  dispositionRatio: number | null;
}

/** One point on the cumulative realized-P/L curve, with its underwater drawdown. */
export interface EquityPoint {
  time: number; // UTC epoch seconds
  cumulativePnl: number;
  /** Peak-to-here drawdown (peak − cumulative), >= 0. */
  drawdown: number;
}

/** A breakdown group: its key, a display label, and the same stat block. */
export interface GroupStat {
  key: string;
  label: string;
  stats: StatBlock;
  /** Optional nested secondary-dimension breakdown when `secondaryDimension` is requested. */
  subgroups?: GroupStat[];
}

/** One bar of the P/L-per-trade distribution. */
export interface HistogramBucket {
  lower: number;
  upper: number;
  count: number;
  netPnl: number;
}

/** One trade's contribution to the Sweeney MAE / stop analysis. */
export interface MaeSampleInput {
  /** Realized P/L on the report's basis — classifies winner (> 0) vs loser (< 0). */
  pnl: number;
  /** Per-contract MAE in ticks; null when market data was unavailable (excluded). */
  maeTicks: number | null;
}

/** Distribution quantiles of per-contract MAE, in ticks. */
export interface MaeQuantiles {
  p50: number;
  p75: number;
  p90: number;
}

/**
 * Sweeney MAE stop analysis. Contrasts the per-contract MAE (adverse
 * heat, in ticks) of winning vs losing trades and derives a stop distance from the
 * winners' distribution — the classic "where do my winners actually dip to before
 * working?" question. No stop capture is required; it reads only excursion data.
 *
 * The stop is set at the winners' `coverage` quantile: placing it there would have kept
 * ~`coverage` of the winners intact (they never dipped past it) while catching the
 * fraction of losers whose heat reached it. Widely-separated winner/loser distributions
 * mean a stop discriminates well; overlapping ones mean a tighter stop mostly just cuts
 * winners — the analysis surfaces both so the trader can judge, rather than prescribing.
 */
export interface MaeStopAnalysis {
  /** Winning / losing trades that carried MAE data — the analysis denominators. */
  winnerCount: number;
  loserCount: number;
  /** Per-contract MAE tick quantiles for each side; null when below the min sample. */
  winner: MaeQuantiles | null;
  loser: MaeQuantiles | null;
  /**
   * Data-derived stop distance in per-contract ticks: the winners' MAE at `coverage`.
   * Null when there aren't enough winners with MAE to derive it.
   */
  suggestedStopTicks: number | null;
  /** Fraction of winners with MAE ≤ the suggested stop (≈ coverage on the sample). */
  winnersKept: number | null;
  /** Fraction of losers with MAE ≥ the suggested stop — the losers it would have caught. */
  losersCaught: number | null;
  /** Winner-retention target used to derive the stop (e.g. 0.9). */
  coverage: number;
}

/** One trade's contribution to the sequence what-if. */
export interface SequenceEntry {
  /** Local trading-day key (YYYY-MM-DD in the display tz) — the sequence resets per day. */
  dayKey: string;
  /** Close time (UTC epoch seconds) — orders trades within a day. */
  closedAtSec: number;
  /** Realized P/L on the report's basis. */
  pnl: number;
}

/** The dollar impact of applying one stopping rule historically. */
export interface SequenceRuleResult {
  rule: 'consecutiveLossStop' | 'dailyTradeCap';
  /** N losses in a row (consecutiveLossStop) or the daily trade cap (dailyTradeCap). */
  threshold: number;
  /** Trades the rule would have cut across the sample. */
  tradesRemoved: number;
  /** Days on which the rule fired (cut ≥ 1 trade). */
  daysAffected: number;
  /** P/L improvement vs actual = −Σ(removed pnl). > 0 means the rule would have helped. */
  deltaUsd: number;
}

/** Expectancy at one within-day trade position (the "breakeven trade number" curve). */
export interface DayOrdinalStat {
  /** 1-based position within its trading day; the last bucket pools this ordinal and up. */
  ordinal: number;
  /** True for the capped catch-all bucket (ordinal and beyond). */
  overflow: boolean;
  count: number;
  totalPnl: number;
  meanPnl: number;
}

/**
 * Sequence-rule what-if: replays each trading day under hypothetical
 * stopping rules and prices the P/L difference in dollars — the analytics→enforcement
 * loop. Also reports expectancy by within-day trade ordinal so the trader's own
 * "breakeven trade number" (where the marginal trade turns unprofitable) is data-derived
 * rather than guessed. Null below the minimum sample.
 */
export interface SequenceAnalysis {
  /** Total realized P/L over the sample (the baseline the rules improve on). */
  actualPnl: number;
  tradeCount: number;
  dayCount: number;
  /** Priced rules that cut ≥ 1 trade, largest improvement first; [] when none would fire. */
  rules: SequenceRuleResult[];
  /** Expectancy by within-day trade ordinal (1..cap, last bucket pooled). */
  ordinals: DayOrdinalStat[];
  /** First ordinal whose mean P/L is negative on a sufficient sample; null when none. */
  breakevenOrdinal: number | null;
}

/**
 * Decision-level Monte Carlo. Bootstrap-resamples the period's
 * decision-level P/L (with replacement, N draws = the actual decision count) to answer
 * two questions the raw curve can't: what range of outcomes / drawdowns is *normal* for
 * this edge, and whether the worst streak/drawdown actually experienced is within that
 * normal variance or a genuine outlier. MUST be fed decision-level P/L (not raw
 * account-trades): a copy mirrored across N accounts is one draw, and pooling the copies
 * would collapse the resampling variance by ~√N (denominator rule).
 */
export interface MonteCarloResult {
  iterations: number;
  /** Decisions resampled per iteration (the horizon). */
  sampleSize: number;
  // Terminal P/L distribution across resampled runs.
  terminalP5: number;
  terminalP25: number;
  terminalP50: number;
  terminalP75: number;
  terminalP95: number;
  /** Fraction of resampled runs that ended profitable. */
  probProfit: number;
  // Max-drawdown distribution ($, positive magnitude) vs the actual ordered curve.
  actualMaxDrawdown: number;
  drawdownP50: number;
  drawdownP95: number;
  /** P(resampled drawdown ≥ actual). Low (< 0.05) ⇒ the real drawdown was unusually deep. */
  drawdownExceedanceProb: number;
  // Longest-losing-streak distribution vs the actual ordered sequence.
  actualMaxLossStreak: number;
  maxLossStreakP50: number;
  maxLossStreakP95: number;
  /** P(resampled streak ≥ actual). ≥ 0.05 ⇒ the streak is within normal variance. */
  streakExceedanceProb: number;
}

/**
 * Aggregate closed trades into a StatBlock. Order-independent except where order
 * matters (run-up/run-down and streaks), which are computed in close-time order.
 * `summarize([])` returns a clean zero block with null ratios.
 */
export function summarize(trades: readonly AnalyticsTradeInput[]): StatBlock {
  const ordered = [...trades].sort((a, b) => a.closedAtSec - b.closedAtSec);

  let netPnl = 0;
  let grossPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let scratches = 0;
  let totalVolume = 0;
  let totalCommission = 0;
  let totalFees = 0;
  let largestWin = 0;
  let largestLoss = 0;
  let durationSum = 0;
  let durationCount = 0;
  let mfeSum = 0;
  let mfeCount = 0;
  let maeSum = 0;
  let maeCount = 0;
  let effSum = 0;
  let effCount = 0;
  let giveBackSum = 0;
  let giveBackCount = 0;
  let heatSum = 0;
  let heatCount = 0;
  let bestExitUpliftSum = 0;
  let bestExitCount = 0;
  let postExitMfeSum = 0;
  let postExitMaeSum = 0;
  let postExitMaeCount = 0;
  const postExitMfeValues: number[] = [];
  let rSum = 0;
  let rCount = 0;
  let rAttributedCount = 0;
  let rEstimatedCount = 0;
  let rWinSum = 0;
  let rWinCount = 0;
  let rLossSum = 0;
  let rLossCount = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let curWinStreak = 0;
  let curLossStreak = 0;
  const winnerDurations: number[] = [];
  const loserDurations: number[] = [];

  for (const t of ordered) {
    netPnl += t.pnl;
    grossPnl += t.grossPnl;
    totalVolume += t.qty;
    totalCommission += t.commission;
    totalFees += t.fees;

    if (t.pnl > 0) {
      wins += 1;
      grossProfit += t.pnl;
      if (t.pnl > largestWin) largestWin = t.pnl;
      curWinStreak += 1;
      curLossStreak = 0;
      if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
    } else if (t.pnl < 0) {
      losses += 1;
      grossLoss += -t.pnl;
      if (t.pnl < largestLoss) largestLoss = t.pnl;
      curLossStreak += 1;
      curWinStreak = 0;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    } else {
      scratches += 1;
      curWinStreak = 0;
      curLossStreak = 0;
    }

    if (t.durationSec !== null) {
      durationSum += t.durationSec;
      durationCount += 1;
      // Split hold time by outcome for the disposition metric (scratches excluded).
      if (t.pnl > 0) winnerDurations.push(t.durationSec);
      else if (t.pnl < 0) loserDurations.push(t.durationSec);
    }
    if (t.mfeUsd !== null) {
      mfeSum += t.mfeUsd;
      mfeCount += 1;
    }
    if (t.maeUsd !== null) {
      maeSum += t.maeUsd;
      maeCount += 1;
    }
    if (t.mfeEfficiency !== null) {
      effSum += t.mfeEfficiency;
      effCount += 1;
    }
    // Give-back = MFE not captured; heat = adverse-to-favorable ratio. Both need MFE data;
    // heat needs a real favorable move (mfeUsd > 0) to divide by.
    if (t.mfeUsd !== null) {
      giveBackSum += Math.max(0, t.mfeUsd - t.grossPnl);
      giveBackCount += 1;
      if (t.mfeUsd > 0 && t.maeUsd !== null) {
        heatSum += t.maeUsd / t.mfeUsd;
        heatCount += 1;
      }
    }
    // Best-exit uplift priced against the gross realized (best-exit is a gross figure).
    if (t.bestExitUsd !== null) {
      bestExitUpliftSum += t.bestExitUsd - t.grossPnl;
      bestExitCount += 1;
    }
    if (t.postExitMfeUsd !== undefined && t.postExitMfeUsd !== null) {
      postExitMfeSum += t.postExitMfeUsd;
      postExitMfeValues.push(t.postExitMfeUsd);
    }
    if (t.postExitMaeUsd !== undefined && t.postExitMaeUsd !== null) {
      postExitMaeSum += t.postExitMaeUsd;
      postExitMaeCount += 1;
    }
    if (t.initialRiskUsd !== null && t.initialRiskUsd > 0) {
      const r = t.pnl / t.initialRiskUsd;
      rSum += r;
      rCount += 1;
      if (t.riskSource === 'estimated') rEstimatedCount += 1;
      else rAttributedCount += 1;
      if (r > 0) {
        rWinSum += r;
        rWinCount += 1;
      } else if (r < 0) {
        rLossSum += r;
        rLossCount += 1;
      }
    }
  }

  const tradeCount = ordered.length;
  const decided = wins + losses;
  const avgWinVal = wins ? grossProfit / wins : 0;
  const avgLossMag = losses ? grossLoss / losses : 0; // positive magnitude
  const { maxRunUp, maxRunDown } = runUpRunDown(ordered.map((t) => t.pnl));

  const winnerHoldMedianSec = winnerDurations.length
    ? Math.round(quantile(winnerDurations.sort((a, b) => a - b), 0.5))
    : null;
  const loserHoldMedianSec = loserDurations.length
    ? Math.round(quantile(loserDurations.sort((a, b) => a - b), 0.5))
    : null;
  const dispositionRatio =
    winnerHoldMedianSec !== null && winnerHoldMedianSec > 0 && loserHoldMedianSec !== null
      ? round2(loserHoldMedianSec / winnerHoldMedianSec)
      : null;

  return {
    netPnl: round2(netPnl),
    grossPnl: round2(grossPnl),
    tradeCount,
    wins,
    losses,
    scratches,
    winRate: decided ? wins / decided : 0,
    grossProfit: round2(grossProfit),
    grossLoss: round2(grossLoss),
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    largestWin: round2(largestWin),
    largestLoss: round2(largestLoss),
    avgWin: round2(avgWinVal),
    avgLoss: round2(-avgLossMag),
    payoffRatio: avgLossMag > 0 ? avgWinVal / avgLossMag : null,
    expectancy: tradeCount ? round2(netPnl / tradeCount) : 0,
    maxRunUp: round2(maxRunUp),
    maxRunDown: round2(maxRunDown),
    totalVolume,
    totalCommission: round2(totalCommission),
    totalFees: round2(totalFees),
    avgDurationSec: durationCount ? Math.round(durationSum / durationCount) : null,
    avgMfeUsd: mfeCount ? round2(mfeSum / mfeCount) : null,
    avgMaeUsd: maeCount ? round2(maeSum / maeCount) : null,
    avgMfeEfficiency: effCount ? effSum / effCount : null,
    avgGiveBackUsd: giveBackCount ? round2(giveBackSum / giveBackCount) : null,
    avgHeatRatio: heatCount ? heatSum / heatCount : null,
    bestExitUpliftUsd: bestExitCount ? round2(bestExitUpliftSum) : null,
    postExitCount: postExitMfeValues.length,
    avgPostExitMfeUsd: postExitMfeValues.length ? round2(postExitMfeSum / postExitMfeValues.length) : null,
    medianPostExitMfeUsd: postExitMfeValues.length
      ? round2(quantile(postExitMfeValues.sort((a, b) => a - b), 0.5))
      : null,
    avgPostExitMaeUsd: postExitMaeCount ? round2(postExitMaeSum / postExitMaeCount) : null,
    rCount,
    rCoverage: tradeCount ? rCount / tradeCount : null,
    rAttributedCount,
    rEstimatedCount,
    avgR: rCount ? roundR(rSum / rCount) : null,
    avgWinR: rWinCount ? roundR(rWinSum / rWinCount) : null,
    avgLossR: rLossCount ? roundR(rLossSum / rLossCount) : null,
    maxWinStreak,
    maxLossStreak,
    winnerHoldMedianSec,
    loserHoldMedianSec,
    dispositionRatio,
  };
}

/**
 * Cumulative realized-P/L curve with an underwater drawdown series, ordered by
 * close time. Trades sharing the same second are folded into one point (Lightweight
 * Charts requires strictly-increasing, unique times — cross-account aggregation
 * makes same-second closes common). Empty input → `[]`.
 */
export function equityCurve(trades: readonly AnalyticsTradeInput[]): EquityPoint[] {
  const ordered = [...trades].sort((a, b) => a.closedAtSec - b.closedAtSec);
  const points: EquityPoint[] = [];
  let cum = 0;
  let peak = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    cum += ordered[i]!.pnl;
    const time = ordered[i]!.closedAtSec;
    // Fold into the next trade if it closes in the same second.
    if (i + 1 < ordered.length && ordered[i + 1]!.closedAtSec === time) continue;
    if (cum > peak) peak = cum;
    points.push({ time, cumulativePnl: round2(cum), drawdown: round2(peak - cum) });
  }
  return points;
}

/**
 * Partition trades by a key selector and summarize each group. `keyOf` may return
 * an array (list-valued dimensions like tags: a multi-tagged trade is counted in
 * every matching group, so per-tag sums intentionally do not add up to the total).
 * Groups are returned in first-seen order; the caller sorts for display.
 */
export function groupBy(
  trades: readonly AnalyticsTradeInput[],
  keyOf: (t: AnalyticsTradeInput) => string | readonly string[],
  labelOf: (key: string) => string = (k) => k,
): GroupStat[] {
  const groups = new Map<string, AnalyticsTradeInput[]>();
  for (const t of trades) {
    const k = keyOf(t);
    const keys = typeof k === 'string' ? [k] : k;
    for (const key of keys) {
      const bucket = groups.get(key);
      if (bucket) bucket.push(t);
      else groups.set(key, [t]);
    }
  }
  return [...groups.entries()].map(([key, ts]) => ({ key, label: labelOf(key), stats: summarize(ts) }));
}

/**
 * P/L-per-trade distribution. The bin width is taken from the actual spread so the
 * edge buckets always hold the worst loss and best win — never a tail of empty bars.
 * When the trades straddle break-even, a bucket edge is pinned to zero (and the
 * negative/positive extents sized independently from min/max) so no bar mixes winners
 * and losers; an all-one-sided set bins tightly over [min, max]. A degenerate
 * all-equal set collapses to one bucket; empty input → `[]`.
 */
export function pnlHistogram(
  trades: readonly AnalyticsTradeInput[],
  opts: { bucketCount?: number } = {},
): HistogramBucket[] {
  return valueHistogram(trades.map((t) => t.pnl), opts);
}

/**
 * R-multiple distribution over the trades with attributed risk (the rest are
 * silently excluded — quietly-partial R). Same binning as the P/L
 * histogram; `netPnl` on each bucket carries the summed R of its trades.
 */
export function rHistogram(
  trades: readonly AnalyticsTradeInput[],
  opts: { bucketCount?: number } = {},
): HistogramBucket[] {
  const rs = trades
    .filter((t) => t.initialRiskUsd !== null && t.initialRiskUsd > 0)
    .map((t) => t.pnl / t.initialRiskUsd!);
  return valueHistogram(rs, opts);
}

/** Minimum trades on a side before its MAE quantiles / a derived stop are reported. */
export const MAE_MIN_SAMPLE = 8;
/** Default winner-retention target for the derived stop distance. */
export const MAE_DEFAULT_COVERAGE = 0.9;

/** Linear-interpolated quantile of an ascending-sorted array (empty → NaN). */
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function maeQuantiles(sorted: readonly number[]): MaeQuantiles {
  return {
    p50: round2(quantile(sorted, 0.5)),
    p75: round2(quantile(sorted, 0.75)),
    p90: round2(quantile(sorted, 0.9)),
  };
}

/**
 * Sweeney MAE / stop analysis. See `MaeStopAnalysis` for the method.
 * Returns null when neither side reaches `MAE_MIN_SAMPLE` (nothing honest to say).
 * Scratches (pnl === 0) are excluded from both sides. Operates on whatever unit the
 * caller passes — pass decision-level samples for an honest distribution when copying.
 */
export function maeStopAnalysis(
  samples: readonly MaeSampleInput[],
  opts: { coverage?: number } = {},
): MaeStopAnalysis | null {
  const coverage = opts.coverage ?? MAE_DEFAULT_COVERAGE;
  const winners: number[] = [];
  const losers: number[] = [];
  for (const s of samples) {
    if (s.maeTicks === null) continue;
    if (s.pnl > 0) winners.push(s.maeTicks);
    else if (s.pnl < 0) losers.push(s.maeTicks);
  }
  if (winners.length < MAE_MIN_SAMPLE && losers.length < MAE_MIN_SAMPLE) return null;

  winners.sort((a, b) => a - b);
  losers.sort((a, b) => a - b);
  const enoughWinners = winners.length >= MAE_MIN_SAMPLE;
  const enoughLosers = losers.length >= MAE_MIN_SAMPLE;

  let suggestedStopTicks: number | null = null;
  let winnersKept: number | null = null;
  let losersCaught: number | null = null;
  if (enoughWinners) {
    suggestedStopTicks = round2(quantile(winners, coverage));
    winnersKept = winners.filter((m) => m <= suggestedStopTicks!).length / winners.length;
    // Only price the stop against the losers when there are enough to be honest.
    if (enoughLosers) {
      losersCaught = losers.filter((m) => m >= suggestedStopTicks!).length / losers.length;
    }
  }

  return {
    winnerCount: winners.length,
    loserCount: losers.length,
    winner: enoughWinners ? maeQuantiles(winners) : null,
    loser: enoughLosers ? maeQuantiles(losers) : null,
    suggestedStopTicks,
    winnersKept,
    losersCaught,
    coverage,
  };
}

/** Minimum closed trades before the sequence what-if is worth modelling. */
export const SEQUENCE_MIN_TRADES = 20;
/** Consecutive-loss stop thresholds priced (N losses in a row ⇒ stop for the day). */
export const SEQUENCE_LOSS_THRESHOLDS = [2, 3, 4] as const;
/** Daily trade-cap thresholds priced (stop after N trades that day). */
export const SEQUENCE_CAP_THRESHOLDS = [3, 5, 8] as const;
/** Ordinals 1..CAP-1 are individual; CAP pools that position and beyond. */
export const SEQUENCE_ORDINAL_CAP = 8;
/** Min trades at an ordinal before its mean is trusted to flag the breakeven position. */
export const SEQUENCE_ORDINAL_MIN_COUNT = 5;

/**
 * Sequence-rule what-if. See `SequenceAnalysis` for the method. Groups
 * entries into trading days by `dayKey`, orders each day by close time, and prices two
 * families of stopping rule plus the expectancy-by-ordinal curve. Returns null below
 * `SEQUENCE_MIN_TRADES`. Pass decision-level entries for an honest sequence when copying
 * (36 simultaneous copies are one decision, not 36 sequence steps).
 */
export function sequenceWhatIf(
  entries: readonly SequenceEntry[],
  opts: { minTrades?: number } = {},
): SequenceAnalysis | null {
  if (entries.length < (opts.minTrades ?? SEQUENCE_MIN_TRADES)) return null;

  const byDay = new Map<string, SequenceEntry[]>();
  for (const e of entries) {
    const list = byDay.get(e.dayKey);
    if (list) list.push(e);
    else byDay.set(e.dayKey, [e]);
  }
  const days = [...byDay.values()].map((d) => [...d].sort((a, b) => a.closedAtSec - b.closedAtSec));
  const actualPnl = entries.reduce((s, e) => s + e.pnl, 0);

  const rules: SequenceRuleResult[] = [];

  // Stop-after-N-consecutive-losses: the Nth loss still stands (you stop *after* it);
  // trades that follow it that day are cut. A win or scratch breaks the losing streak.
  for (const n of SEQUENCE_LOSS_THRESHOLDS) {
    let tradesRemoved = 0;
    let removedPnl = 0;
    let daysAffected = 0;
    for (const day of days) {
      let losses = 0;
      let stopped = false;
      let firedToday = false;
      for (const t of day) {
        if (stopped) {
          tradesRemoved += 1;
          removedPnl += t.pnl;
          firedToday = true;
          continue;
        }
        if (t.pnl < 0) {
          losses += 1;
          if (losses >= n) stopped = true;
        } else {
          losses = 0;
        }
      }
      if (firedToday) daysAffected += 1;
    }
    if (tradesRemoved > 0) {
      rules.push({ rule: 'consecutiveLossStop', threshold: n, tradesRemoved, daysAffected, deltaUsd: round2(-removedPnl) });
    }
  }

  // Daily trade cap: keep the first N trades each day, cut the rest.
  for (const n of SEQUENCE_CAP_THRESHOLDS) {
    let tradesRemoved = 0;
    let removedPnl = 0;
    let daysAffected = 0;
    for (const day of days) {
      if (day.length > n) {
        daysAffected += 1;
        for (let i = n; i < day.length; i += 1) {
          tradesRemoved += 1;
          removedPnl += day[i]!.pnl;
        }
      }
    }
    if (tradesRemoved > 0) {
      rules.push({ rule: 'dailyTradeCap', threshold: n, tradesRemoved, daysAffected, deltaUsd: round2(-removedPnl) });
    }
  }

  rules.sort((a, b) => b.deltaUsd - a.deltaUsd);

  // Expectancy by within-day ordinal (pooled at the cap).
  const ordAgg = new Map<number, { count: number; total: number }>();
  for (const day of days) {
    for (let i = 0; i < day.length; i += 1) {
      const key = Math.min(i + 1, SEQUENCE_ORDINAL_CAP);
      const a = ordAgg.get(key) ?? { count: 0, total: 0 };
      a.count += 1;
      a.total += day[i]!.pnl;
      ordAgg.set(key, a);
    }
  }
  const ordinals: DayOrdinalStat[] = [];
  for (let o = 1; o <= SEQUENCE_ORDINAL_CAP; o += 1) {
    const a = ordAgg.get(o);
    if (!a) continue;
    ordinals.push({
      ordinal: o,
      overflow: o === SEQUENCE_ORDINAL_CAP,
      count: a.count,
      totalPnl: round2(a.total),
      meanPnl: round2(a.total / a.count),
    });
  }
  const breakeven = ordinals.find((o) => o.meanPnl < 0 && o.count >= SEQUENCE_ORDINAL_MIN_COUNT);

  return {
    actualPnl: round2(actualPnl),
    tradeCount: entries.length,
    dayCount: days.length,
    rules,
    ordinals,
    breakevenOrdinal: breakeven ? breakeven.ordinal : null,
  };
}

/** Minimum decisions before the Monte Carlo resampling is worth running. */
export const MONTE_CARLO_MIN_DECISIONS = 30;
/** Resampling iterations (fixed for a stable, reproducible distribution). */
export const MONTE_CARLO_ITERATIONS = 2000;
/** Default PRNG seed so the same data always yields the same bands (deterministic). */
const MONTE_CARLO_SEED = 0x9e3779b9;

/** Small deterministic PRNG (mulberry32) → uniform [0, 1). Seeded for reproducibility. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Peak-to-trough drawdown of the cumulative P/L (from a flat start), positive magnitude. */
function seriesMaxDrawdown(pnls: readonly number[]): number {
  let sum = 0;
  let peak = 0;
  let maxDd = 0;
  for (const v of pnls) {
    sum += v;
    if (sum > peak) peak = sum;
    const dd = peak - sum;
    if (dd > maxDd) maxDd = dd;
  }
  return maxDd;
}

/** Longest run of consecutive losses (a win or scratch breaks the run). */
function seriesMaxLossStreak(pnls: readonly number[]): number {
  let run = 0;
  let max = 0;
  for (const v of pnls) {
    if (v < 0) {
      run += 1;
      if (run > max) max = run;
    } else {
      run = 0;
    }
  }
  return max;
}

/**
 * Decision-level Monte Carlo. See `MonteCarloResult` for the method.
 * `pnls` MUST be decision-level realized P/L in close order (order matters only for the
 * actual drawdown/streak the resamples are compared against). Returns null below
 * `MONTE_CARLO_MIN_DECISIONS`. Deterministic given the same input + seed.
 */
export function monteCarloDecisions(
  pnls: readonly number[],
  opts: { iterations?: number; seed?: number; minDecisions?: number } = {},
): MonteCarloResult | null {
  const n = pnls.length;
  if (n < (opts.minDecisions ?? MONTE_CARLO_MIN_DECISIONS)) return null;
  const iterations = opts.iterations ?? MONTE_CARLO_ITERATIONS;
  const rand = mulberry32(opts.seed ?? MONTE_CARLO_SEED);

  const actualMaxDrawdown = seriesMaxDrawdown(pnls);
  const actualMaxLossStreak = seriesMaxLossStreak(pnls);

  const terminals = new Array<number>(iterations);
  const drawdowns = new Array<number>(iterations);
  const streaks = new Array<number>(iterations);
  let profitCount = 0;
  let ddExceed = 0;
  let streakExceed = 0;

  for (let it = 0; it < iterations; it += 1) {
    let sum = 0;
    let peak = 0;
    let maxDd = 0;
    let run = 0;
    let maxRun = 0;
    for (let k = 0; k < n; k += 1) {
      const v = pnls[(rand() * n) | 0]!; // bootstrap: draw with replacement
      sum += v;
      if (sum > peak) peak = sum;
      const dd = peak - sum;
      if (dd > maxDd) maxDd = dd;
      if (v < 0) {
        run += 1;
        if (run > maxRun) maxRun = run;
      } else {
        run = 0;
      }
    }
    terminals[it] = sum;
    drawdowns[it] = maxDd;
    streaks[it] = maxRun;
    if (sum > 0) profitCount += 1;
    if (maxDd >= actualMaxDrawdown) ddExceed += 1;
    if (maxRun >= actualMaxLossStreak) streakExceed += 1;
  }

  terminals.sort((a, b) => a - b);
  drawdowns.sort((a, b) => a - b);
  streaks.sort((a, b) => a - b);

  return {
    iterations,
    sampleSize: n,
    terminalP5: round2(quantile(terminals, 0.05)),
    terminalP25: round2(quantile(terminals, 0.25)),
    terminalP50: round2(quantile(terminals, 0.5)),
    terminalP75: round2(quantile(terminals, 0.75)),
    terminalP95: round2(quantile(terminals, 0.95)),
    probProfit: profitCount / iterations,
    actualMaxDrawdown: round2(actualMaxDrawdown),
    drawdownP50: round2(quantile(drawdowns, 0.5)),
    drawdownP95: round2(quantile(drawdowns, 0.95)),
    drawdownExceedanceProb: ddExceed / iterations,
    actualMaxLossStreak,
    maxLossStreakP50: Math.round(quantile(streaks, 0.5)),
    maxLossStreakP95: Math.round(quantile(streaks, 0.95)),
    streakExceedanceProb: streakExceed / iterations,
  };
}

/** Shared binning core of the P/L and R histograms (see `pnlHistogram` docs). */
function valueHistogram(pnls: readonly number[], opts: { bucketCount?: number } = {}): HistogramBucket[] {
  if (pnls.length === 0) return [];
  const min = Math.min(...pnls);
  const max = Math.max(...pnls);
  if (min === max) {
    return [{ lower: min, upper: max, count: pnls.length, netPnl: round2(pnls.reduce((s, p) => s + p, 0)) }];
  }

  const bucketCount = Math.max(1, Math.floor(opts.bucketCount ?? 21));
  const size = (max - min) / bucketCount;
  // Pin a bin edge to zero only when the data straddles it, so winners and losers
  // land in separate bars; otherwise hug the one-sided range. Whole-bucket extents
  // come from the real min/max, so the first/last bars are guaranteed non-empty.
  const straddles = min < 0 && max > 0;
  const negCount = straddles ? Math.ceil(-min / size) : 0;
  const posCount = straddles ? Math.ceil(max / size) : bucketCount;
  const total = straddles ? negCount + posCount : bucketCount;
  const lowerBound = straddles ? -negCount * size : min;

  const buckets: HistogramBucket[] = [];
  for (let i = 0; i < total; i += 1) {
    const lower = lowerBound + i * size;
    buckets.push({ lower: round2(lower), upper: round2(lower + size), count: 0, netPnl: 0 });
  }
  for (const p of pnls) {
    let idx = Math.floor((p - lowerBound) / size);
    if (idx < 0) idx = 0;
    if (idx >= total) idx = total - 1;
    buckets[idx]!.count += 1;
    buckets[idx]!.netPnl += p;
  }
  for (const b of buckets) b.netPnl = round2(b.netPnl);
  return buckets;
}

/** Duration buckets for the by-hold-time breakdown (upper bound in seconds, exclusive).
 *  Keys are translated client-side; an unknown duration maps to `'unknown'`. */
export const DURATION_BUCKETS = [
  { key: 'lt1m', maxSec: 60 },
  { key: '1to5m', maxSec: 300 },
  { key: '5to30m', maxSec: 1800 },
  { key: '30mto2h', maxSec: 7200 },
  { key: 'gt2h', maxSec: Number.POSITIVE_INFINITY },
] as const;

/** The duration-bucket key a hold time falls in (`'unknown'` when null). */
export function durationBucketKey(durationSec: number | null): string {
  if (durationSec === null) return 'unknown';
  for (const b of DURATION_BUCKETS) if (durationSec < b.maxSec) return b.key;
  return 'gt2h';
}

// --- Playbook rule-edge analysis -----------------------------

/** Minimum trades on EACH side before a rule's followed-vs-broken split is reported. */
export const PLAYBOOK_EDGE_MIN_SIDE = 5;

/** One trade as the rule-edge analytic sees it: its setup + the rules it evaluated. */
export interface RuleEdgeInput {
  playbookId: string;
  playbookName: string;
  playbookColor: string | null;
  /** Realized P/L on the report's basis (net-when-available, unit-respecting). */
  pnl: number;
  /** R-multiple (net-based), or null when the trade carried no attributable risk. */
  rMultiple: number | null;
  /** This trade's per-rule evaluations. `na` rows are ignored (the rule didn't apply). */
  checks: { ruleId: string; ruleLabel: string; ruleSort: number; status: RuleCheckStatus }[];
}

/** Aggregate outcome for one side (followed OR broken) of a rule. */
export interface RuleEdgeSide {
  n: number;
  /** Fraction with pnl > 0 (scratches are not wins). */
  winRate: number;
  /** Mean P/L per trade — the side's expectancy in dollars. */
  expectancyUsd: number;
  /** Mean R over the side's trades that carried risk; null when none did. */
  avgR: number | null;
}

/** The followed-vs-broken split for one rule (each side null below the min sample). */
export interface RuleEdge {
  ruleId: string;
  ruleLabel: string;
  followed: RuleEdgeSide | null;
  broken: RuleEdgeSide | null;
  /**
   * followed.expectancyUsd − broken.expectancyUsd, the dollar edge of obeying the rule;
   * null unless BOTH sides cleared the min sample. Positive = following pays.
   */
  deltaUsd: number | null;
}

/** One setup's rule-edge table (rules in checklist order; only rules with a qualifying side). */
export interface PlaybookEdge {
  playbookId: string;
  playbookName: string;
  playbookColor: string | null;
  rules: RuleEdge[];
}

/** Per-setup followed-vs-broken expectancy split — Edgewonk's headline analytic. */
export type PlaybookEdgeAnalysis = PlaybookEdge[];

function ruleEdgeSide(rows: { pnl: number; rMultiple: number | null }[], minSide: number): RuleEdgeSide | null {
  const n = rows.length;
  if (n < minSide) return null;
  const wins = rows.filter((r) => r.pnl > 0).length;
  const expectancyUsd = round2(rows.reduce((s, r) => s + r.pnl, 0) / n);
  const rs = rows.map((r) => r.rMultiple).filter((r): r is number => r !== null);
  const avgR = rs.length > 0 ? rs.reduce((s, r) => s + r, 0) / rs.length : null;
  return { n, winRate: wins / n, expectancyUsd, avgR };
}

/**
 * The followed-vs-broken expectancy split per rule: for each setup, and each
 * of its rules, how did the trades where the rule was FOLLOWED do versus where it was BROKEN?
 * This is the analytic that carries Edgewonk's value — it quantifies each rule's dollar edge.
 *
 * `na` checks are ignored (the rule didn't apply — never a demerit). A side is reported only
 * once it clears `minSide`; the delta needs both sides. Rules with no qualifying side are
 * dropped, and setups with no such rules are omitted. Runs over whatever unit (trade or
 * decision) the caller merged upstream — a per-distribution stat, so it follows the toggle.
 */
export function playbookRuleEdge(
  trades: RuleEdgeInput[],
  minSide = PLAYBOOK_EDGE_MIN_SIDE,
): PlaybookEdgeAnalysis {
  // playbookId → { meta, ruleId → { label, sort, followed[], broken[] } }
  const byPlaybook = new Map<
    string,
    {
      name: string;
      color: string | null;
      rules: Map<string, { label: string; sort: number; followed: { pnl: number; rMultiple: number | null }[]; broken: { pnl: number; rMultiple: number | null }[] }>;
    }
  >();

  for (const t of trades) {
    let pb = byPlaybook.get(t.playbookId);
    if (!pb) {
      pb = { name: t.playbookName, color: t.playbookColor, rules: new Map() };
      byPlaybook.set(t.playbookId, pb);
    }
    for (const c of t.checks) {
      if (c.status === 'na') continue;
      let rule = pb.rules.get(c.ruleId);
      if (!rule) {
        rule = { label: c.ruleLabel, sort: c.ruleSort, followed: [], broken: [] };
        pb.rules.set(c.ruleId, rule);
      }
      (c.status === 'followed' ? rule.followed : rule.broken).push({ pnl: t.pnl, rMultiple: t.rMultiple });
    }
  }

  const result: PlaybookEdgeAnalysis = [];
  for (const [playbookId, pb] of byPlaybook) {
    const rules: RuleEdge[] = [];
    for (const [ruleId, r] of pb.rules) {
      const followed = ruleEdgeSide(r.followed, minSide);
      const broken = ruleEdgeSide(r.broken, minSide);
      if (!followed && !broken) continue; // neither side reaches the min — nothing honest to say
      const deltaUsd = followed && broken ? round2(followed.expectancyUsd - broken.expectancyUsd) : null;
      rules.push({ ruleId, ruleLabel: r.label, followed, broken, deltaUsd });
    }
    if (rules.length === 0) continue;
    rules.sort((a, b) => {
      const sa = pb.rules.get(a.ruleId)!.sort;
      const sb = pb.rules.get(b.ruleId)!.sort;
      return sa - sb || a.ruleLabel.localeCompare(b.ruleLabel);
    });
    result.push({ playbookId, playbookName: pb.name, playbookColor: pb.color, rules });
  }
  result.sort((a, b) => a.playbookName.localeCompare(b.playbookName));
  return result;
}

// --- E-ratio curves per setup --------------------------------

/**
 * Holding-time horizons (seconds from entry) the per-setup E-ratio curve is sampled at:
 * 1, 2, 5, 10, 15, 30 minutes. The curve shows where a setup's entry edge is strongest —
 * front-loaded (scalp) vs slow-building (hold) — and where it decays.
 */
export const E_RATIO_HORIZONS_SEC = [60, 120, 300, 600, 900, 1800] as const;

/** Minimum trades contributing to a setup+horizon before its E-ratio is reported. */
export const E_RATIO_MIN_SAMPLE = 8;

/** One stored per-contract excursion snapshot for a trade (raw points, not ATR-normalized). */
export interface ExcursionCurvePoint {
  horizonSec: number;
  /** Max favorable excursion within the horizon, per contract, in points. */
  mfePoints: number;
  /** Max adverse excursion within the horizon, per contract, in points. */
  maePoints: number;
}

/** One trade as the E-ratio aggregator sees it. */
export interface ERatioInput {
  /** Setup this trade belongs to; null groups under the visible "untagged" bucket. */
  playbookId: string | null;
  playbookName: string | null;
  playbookColor: string | null;
  /** The trade's day ATR in points, for normalization; null ⇒ trade excluded (no scale). */
  atrPoints: number | null;
  /** Per-contract raw excursion per reached horizon (from the stored curve); may be empty. */
  curve: readonly ExcursionCurvePoint[];
}

/** Aggregated E-ratio at one holding horizon for one setup. */
export interface ERatioPoint {
  horizonSec: number;
  /** Trades contributing (reached this horizon AND had an ATR). */
  n: number;
  /** Mean MFE ÷ ATR across contributing trades (favorable reach, in ATRs). */
  avgMfeAtr: number;
  /** Mean MAE ÷ ATR across contributing trades (adverse heat, in ATRs). */
  avgMaeAtr: number;
  /** avgMfeAtr ÷ avgMaeAtr — >1 = the entry's favorable edge beats its heat; null when avgMaeAtr ≈ 0. */
  eRatio: number | null;
}

/** One setup's E-ratio curve over holding time. */
export interface ERatioCurve {
  /** null = the visible "untagged" bucket (trades with no setup assigned). */
  playbookId: string | null;
  playbookName: string | null;
  playbookColor: string | null;
  points: ERatioPoint[];
  /** Horizon (sec) of the peak E-ratio — the setup's best hold time; null when no horizon had a ratio. */
  peakHorizonSec: number | null;
}

export type ERatioAnalysis = ERatioCurve[];

const E_RATIO_UNTAGGED = '__untagged__';

/**
 * Per-setup E-ratio curves (Curtis Faith's entry-edge metric): for each setup
 * and each holding horizon, the average ATR-normalized favorable excursion over the average
 * ATR-normalized adverse excursion. E > 1 means the entry hands you more reward than heat at
 * that horizon; the horizon where E peaks is the setup's natural hold time.
 *
 * ATR-normalization (per-contract MFE/MAE ÷ the day's ATR in points) makes trades comparable
 * across volatility regimes and instruments. A trade with no ATR (too little history) or no
 * reached-horizon data is simply excluded — never zeroed (style rule). Each setup+horizon is
 * gated at `minSample`. Runs over whatever unit (trade or decision) the caller merged upstream.
 */
export function eRatioCurves(
  trades: readonly ERatioInput[],
  minSample = E_RATIO_MIN_SAMPLE,
  horizons: readonly number[] = E_RATIO_HORIZONS_SEC,
): ERatioAnalysis {
  const bySetup = new Map<
    string,
    {
      playbookId: string | null;
      name: string | null;
      color: string | null;
      byHorizon: Map<number, { mfe: number; mae: number; n: number }>;
    }
  >();

  for (const t of trades) {
    if (t.atrPoints === null || t.atrPoints <= 0) continue; // no scale to normalize by → excluded
    const key = t.playbookId ?? E_RATIO_UNTAGGED;
    let s = bySetup.get(key);
    if (!s) {
      s = { playbookId: t.playbookId, name: t.playbookName, color: t.playbookColor, byHorizon: new Map() };
      bySetup.set(key, s);
    }
    for (const p of t.curve) {
      let agg = s.byHorizon.get(p.horizonSec);
      if (!agg) {
        agg = { mfe: 0, mae: 0, n: 0 };
        s.byHorizon.set(p.horizonSec, agg);
      }
      agg.mfe += p.mfePoints / t.atrPoints;
      agg.mae += p.maePoints / t.atrPoints;
      agg.n += 1;
    }
  }

  const result: ERatioAnalysis = [];
  for (const s of bySetup.values()) {
    const points: ERatioPoint[] = [];
    let peakHorizonSec: number | null = null;
    let peakRatio = Number.NEGATIVE_INFINITY;
    for (const h of horizons) {
      const agg = s.byHorizon.get(h);
      if (!agg || agg.n < minSample) continue;
      const avgMfeAtr = round2(agg.mfe / agg.n);
      const avgMaeAtr = round2(agg.mae / agg.n);
      const eRatio = avgMaeAtr > 1e-9 ? round2(avgMfeAtr / avgMaeAtr) : null;
      points.push({ horizonSec: h, n: agg.n, avgMfeAtr, avgMaeAtr, eRatio });
      if (eRatio !== null && eRatio > peakRatio) {
        peakRatio = eRatio;
        peakHorizonSec = h;
      }
    }
    if (points.length === 0) continue;
    result.push({
      playbookId: s.playbookId,
      playbookName: s.name,
      playbookColor: s.color,
      points,
      peakHorizonSec,
    });
  }
  // Untagged bucket last; assigned setups alphabetical by name.
  result.sort((a, b) => {
    if (a.playbookId === null) return 1;
    if (b.playbookId === null) return -1;
    return (a.playbookName ?? '').localeCompare(b.playbookName ?? '');
  });
  return result;
}

// --- CUSUM / rolling-expectancy edge-decay -------------------

/** Minimum decisions before an edge-decay panel is computed (denominator rule, like Monte Carlo). */
export const EDGE_DECAY_MIN_DECISIONS = 30;
/** Trailing window (decisions) for the rolling-expectancy line. */
export const EDGE_DECAY_ROLLING_WINDOW = 20;
/** CUSUM slack in σ units — the shift size it's tuned to ignore (0.5σ ⇒ detects ~1σ shifts). */
export const EDGE_DECAY_SLACK_K = 0.5;
/** CUSUM decision interval in σ units — how far the sum must run before a change is flagged. */
export const EDGE_DECAY_THRESHOLD_H = 5;
/** Total-variation distance in the day-type mix above which a change is called a regime shift. */
export const EDGE_DECAY_REGIME_TVD = 0.34;

/** One decision as the edge-decay engine sees it, in close order. */
export interface EdgeDecayInput {
  /** Realized P/L on the report basis (net-when-available). */
  pnl: number;
  /** ET close day "YYYY-MM-DD", for labeling change points; null when unknown. */
  date: string | null;
  /** The day's structure tag (trend/range/chop), for attribution; null when unclassified. */
  dayStructure: 'trend' | 'range' | 'chop' | null;
}

/** One plotted point of the edge-decay panel, per decision in close order. */
export interface EdgeDecayPoint {
  index: number;
  /** Cumulative deviation from the period's mean expectancy ($). Down-slope = a below-average stretch. */
  cusum: number;
  /** Trailing-window mean expectancy ($); null until the window fills. */
  rollingExpectancy: number | null;
}

/** The day-type mix (structure fractions) over a stretch of decisions. */
export interface DayTypeMix {
  trend: number;
  range: number;
  chop: number;
  /** Decisions with a known structure behind these fractions. */
  known: number;
}

/** A detected shift in expectancy, with day-type attribution. */
export interface EdgeDecayChangePoint {
  /** Decision index the shift was flagged at (detection lags the true onset). */
  index: number;
  date: string | null;
  /** Whether expectancy stepped up or down at this point. */
  direction: 'up' | 'down';
  /** Mean expectancy ($) over the stretch before this point (since the previous change / start). */
  beforeMeanUsd: number;
  beforeN: number;
  /** Mean expectancy ($) over the stretch after (until the next change / end). */
  afterMeanUsd: number;
  afterN: number;
  /** Day-type mix before/after + their total-variation distance; null when structure is unknown. */
  dayTypeShift: { before: DayTypeMix; after: DayTypeMix; tvd: number } | null;
  /**
   * edge_decayed = same day-type mix, worse results (your edge faded);
   * regime_shifted = the market stopped producing your day types;
   * edge_improved = an upward step; mixed = a down step with both signals present.
   */
  verdict: 'edge_decayed' | 'regime_shifted' | 'edge_improved' | 'mixed';
}

/** Rolling-expectancy + CUSUM edge-decay panel over decisions in close order. */
export interface EdgeDecayResult {
  sampleSize: number;
  /** The opening-baseline expectancy ($) — the established edge CUSUM measures departures from. */
  targetUsd: number;
  points: EdgeDecayPoint[];
  changePoints: EdgeDecayChangePoint[];
  /** Overall read: stable, decayed, improved, or mixed (both directions seen). */
  verdict: 'stable' | 'decayed' | 'improved' | 'mixed';
}

function meanOf(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((s, x) => s + x, 0) / xs.length;
}

function sampleStdev(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = meanOf(xs);
  const v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(v);
}

function dayTypeMix(rows: readonly EdgeDecayInput[]): DayTypeMix | null {
  const counts = { trend: 0, range: 0, chop: 0 };
  let known = 0;
  for (const r of rows) {
    if (r.dayStructure) {
      counts[r.dayStructure] += 1;
      known += 1;
    }
  }
  if (known === 0) return null;
  return { trend: counts.trend / known, range: counts.range / known, chop: counts.chop / known, known };
}

function mixTvd(a: DayTypeMix, b: DayTypeMix): number {
  return 0.5 * (Math.abs(a.trend - b.trend) + Math.abs(a.range - b.range) + Math.abs(a.chop - b.chop));
}

/**
 * CUSUM / rolling-expectancy edge-decay panel. Over the period's decisions in
 * close order, it plots the cumulative deviation from the mean expectancy (a down-slope marks a
 * below-average stretch) and a trailing rolling expectancy, and flags change points where a
 * tabular CUSUM detects a sustained shift. Each change point is attributed via the §4.3 day-type
 * tags: a down step with a stable day-type mix reads as "edge decayed", while a large shift in the
 * mix reads as "the market stopped producing your day type" — distinguishing a faded edge from a
 * changed market. Always runs on decision units (denominator rule); null below the min sample.
 */
export function cusumEdgeDecay(
  decisions: readonly EdgeDecayInput[],
  opts: {
    minDecisions?: number;
    rollingWindow?: number;
    k?: number;
    h?: number;
    regimeTvd?: number;
  } = {},
): EdgeDecayResult | null {
  const minDecisions = opts.minDecisions ?? EDGE_DECAY_MIN_DECISIONS;
  const rollingWindow = opts.rollingWindow ?? EDGE_DECAY_ROLLING_WINDOW;
  const k = opts.k ?? EDGE_DECAY_SLACK_K;
  const h = opts.h ?? EDGE_DECAY_THRESHOLD_H;
  const regimeTvd = opts.regimeTvd ?? EDGE_DECAY_REGIME_TVD;

  const n = decisions.length;
  if (n < minDecisions) return null;
  const pnls = decisions.map((d) => d.pnl);
  const sd = sampleStdev(pnls);
  if (sd < 1e-9) return null; // no variation ⇒ nothing to detect
  // Reference = the opening baseline (the established edge): the mean of the first window of
  // decisions. CUSUM then measures departures FROM that edge, so a decay reads as a clean
  // downward break rather than the symmetric up-then-down a period-mean reference produces.
  const baseline = meanOf(pnls.slice(0, Math.min(rollingWindow, n)));

  // Plotted series: cumulative deviation from the baseline + trailing rolling expectancy.
  // Flat ⇒ holding your edge; a sustained down-slope ⇒ the edge is fading.
  const points: EdgeDecayPoint[] = [];
  let cum = 0;
  for (let i = 0; i < n; i += 1) {
    cum += pnls[i]! - baseline;
    const from = i - rollingWindow + 1;
    const rolling = from >= 0 ? round2(meanOf(pnls.slice(from, i + 1))) : null;
    points.push({ index: i, cusum: round2(cum), rollingExpectancy: rolling });
  }

  // Change-point detection: standardized tabular CUSUM. After each signal the reference is
  // re-estimated to the new regime's level (the mean of the next window), so a single sustained
  // shift flags once instead of re-firing every few decisions while it stays off the old edge.
  const flags: { index: number; direction: 'up' | 'down' }[] = [];
  let ref = baseline;
  let cp = 0;
  let cm = 0;
  const rebaseline = (from: number): void => {
    ref = meanOf(pnls.slice(from, Math.min(from + rollingWindow, n)));
    cp = 0;
    cm = 0;
  };
  for (let i = 0; i < n; i += 1) {
    const z = (pnls[i]! - ref) / sd;
    cp = Math.max(0, cp + z - k);
    cm = Math.max(0, cm - z - k);
    if (cp > h) {
      flags.push({ index: i, direction: 'up' });
      rebaseline(i);
    } else if (cm > h) {
      flags.push({ index: i, direction: 'down' });
      rebaseline(i);
    }
  }

  const changePoints: EdgeDecayChangePoint[] = flags.map((flag, j) => {
    const prev = j > 0 ? flags[j - 1]!.index : 0;
    const next = j < flags.length - 1 ? flags[j + 1]!.index : n;
    const before = decisions.slice(prev, flag.index);
    const after = decisions.slice(flag.index, next);
    const beforeMix = dayTypeMix(before);
    const afterMix = dayTypeMix(after);
    const shift =
      beforeMix && afterMix ? { before: beforeMix, after: afterMix, tvd: round2(mixTvd(beforeMix, afterMix)) } : null;
    let verdict: EdgeDecayChangePoint['verdict'];
    if (flag.direction === 'up') {
      verdict = 'edge_improved';
    } else if (shift && shift.tvd >= regimeTvd) {
      verdict = 'regime_shifted';
    } else {
      verdict = 'edge_decayed';
    }
    return {
      index: flag.index,
      date: decisions[flag.index]!.date,
      direction: flag.direction,
      beforeMeanUsd: round2(meanOf(before.map((d) => d.pnl))),
      beforeN: before.length,
      afterMeanUsd: round2(meanOf(after.map((d) => d.pnl))),
      afterN: after.length,
      dayTypeShift: shift,
      verdict,
    };
  });

  const hasUp = flags.some((f) => f.direction === 'up');
  const hasDown = flags.some((f) => f.direction === 'down');
  const verdict = hasUp && hasDown ? 'mixed' : hasDown ? 'decayed' : hasUp ? 'improved' : 'stable';

  return { sampleSize: n, targetUsd: round2(baseline), points, changePoints, verdict };
}

// --- Rolling Performance Trends --------------------------------------------

export interface RollingTrendPoint {
  /** 1-based ordinal trade index at the right edge of the rolling window. */
  index: number;
  closedAtSec: number;
  winRate: number;
  expectancy: number;
  /** Capped/null when gross loss is zero over the window. */
  profitFactor: number | null;
}

export interface RollingTrendsResult {
  windowSize: number;
  sampleSize: number;
  baselineWinRate: number;
  baselineExpectancy: number;
  baselineProfitFactor: number | null;
  points: RollingTrendPoint[];
}

/**
 * Compute rolling N-trade win rate, expectancy, and profit factor across closed trades
 * sorted chronologically, alongside the full-period baseline for quick comparison.
 */
export function computeRollingTrends(
  trades: readonly AnalyticsTradeInput[],
  windowSize = 20,
): RollingTrendsResult {
  const ordered = [...trades].sort((a, b) => a.closedAtSec - b.closedAtSec);
  const n = ordered.length;
  const w = Math.max(3, Math.min(200, Math.floor(windowSize)));
  const full = summarize(ordered);

  if (n < w) {
    return {
      windowSize: w,
      sampleSize: n,
      baselineWinRate: full.winRate,
      baselineExpectancy: full.expectancy,
      baselineProfitFactor: full.profitFactor,
      points: [],
    };
  }

  const points: RollingTrendPoint[] = [];
  for (let i = w - 1; i < n; i++) {
    const slice = ordered.slice(i - w + 1, i + 1);
    let wins = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let sumPnl = 0;
    for (const t of slice) {
      sumPnl += t.pnl;
      if (t.pnl > 0) {
        wins++;
        grossProfit += t.pnl;
      } else if (t.pnl < 0) {
        grossLoss += Math.abs(t.pnl);
      }
    }
    const winRate = wins / w;
    const expectancy = sumPnl / w;
    const profitFactor = grossLoss > 0 ? Math.min(10, grossProfit / grossLoss) : grossProfit > 0 ? 10 : null;
    points.push({
      index: i + 1,
      closedAtSec: ordered[i]!.closedAtSec,
      winRate: round2(winRate * 100) / 100,
      expectancy: round2(expectancy),
      profitFactor: profitFactor !== null ? round2(profitFactor) : null,
    });
  }

  return {
    windowSize: w,
    sampleSize: n,
    baselineWinRate: full.winRate,
    baselineExpectancy: full.expectancy,
    baselineProfitFactor: full.profitFactor,
    points,
  };
}

// --- Two-Way Cross-Analysis Matrix -----------------------------------------

export interface CrossMatrixAxisItem {
  key: string;
  label: string;
  tradeCount: number;
}

export interface CrossMatrixCell {
  rowKey: string;
  colKey: string;
  tradeCount: number;
  netPnl: number;
  expectancy: number;
  winRate: number;
  profitFactor: number | null;
  avgR: number | null;
}

export interface CrossMatrixDto {
  rowDimension: BreakdownDimension;
  colDimension: BreakdownDimension;
  rows: CrossMatrixAxisItem[];
  cols: CrossMatrixAxisItem[];
  cells: CrossMatrixCell[];
  currency: string | null;
}

// --- Trade Explorer Scatter Plot -------------------------------------------

export interface ScatterTradePoint {
  id: string;
  contractSymbol: string;
  symbolRoot: string;
  closedAtSec: number;
  direction: 'long' | 'short';
  pnl: number;
  rMultiple: number | null;
  mfe: number | null;
  mae: number | null;
  durationSec: number | null;
}

export interface TradeScatterDto {
  points: ScatterTradePoint[];
  totalMatched: number;
  currency: string | null;
}
