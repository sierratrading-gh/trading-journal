import type {
  Bar,
  ExcursionResult,
  PositionSegment,
  PostExitExcursionResult,
  ReconstructedTrade,
} from '@trading-journal/shared';
import { PRECISION, clamp, round } from './money';

/**
 * Maximum favorable / adverse excursion.
 *
 * Marks the position to market against each 1s bar over the hold, using the
 * running average entry in effect at that bar (segments carry it). Excursions are
 * measured in *point-contracts* (price distance × position size) so they stay
 * unit-consistent with `pnlPoints` and convert to $ via `pointValue`:
 *
 *   favorable_at_bar = position × (favorableExtreme − avgPrice)
 *   adverse_at_bar   = position × (adverseExtreme   − avgPrice)
 *
 * where the favorable extreme is the bar high for longs / low for shorts, and the
 * adverse extreme is the opposite. MFE/MAE are reported as positive magnitudes.
 *
 * Approximation: with scale-ins the average entry moves; this engine uses the
 * running average at each bar — the standard journaling approach.
 */
export function computeExcursion(
  trade: Pick<ReconstructedTrade, 'positionSegments' | 'pnlPoints'>,
  bars: readonly Bar[],
  pointValue: number,
  /**
   * Attributed initial planned risk in account currency (from the R-multiple layer),
   * used only to widen the best-exit trail: `cap = max(actual MAE, initialRiskUsd)`.
   * Null (mental-stop style — the norm here) simply falls back to the actual MAE.
   */
  initialRiskUsd: number | null = null,
): ExcursionResult {
  const empty: ExcursionResult = {
    mfePoints: 0,
    maePoints: 0,
    mfeUsd: 0,
    maeUsd: 0,
    mfeEfficiency: null,
    bestExitPoints: null,
    bestExitUsd: null,
    barsConsidered: 0,
  };

  const segments = trade.positionSegments;
  if (segments.length === 0 || bars.length === 0) return empty;

  // Sort bars by time; walk them against the (time-ordered, contiguous) segments.
  const sorted = [...bars].sort((a, b) => a.timeUtcMs - b.timeUtcMs);

  let maxFavorable = Number.NEGATIVE_INFINITY;
  let minAdverse = Number.POSITIVE_INFINITY;
  let barsConsidered = 0;
  let segIndex = 0;

  // Best-exit trailing state. We track, in point-contracts, the running
  // peak favorable mark and the deepest retrace from that peak seen intrabar — the trail
  // "gives back" at most `cap` before it would have taken the trader out. Because size can
  // change across segments (scale-ins), the peak and the retrace are both measured in
  // point-contracts, the same size-consistent unit MFE uses.
  let peakFavorable = 0; // running max favorable mark (>= 0), point-contracts
  let maxRetraceFromPeak = 0; // deepest peak→adverse-extreme give-back, point-contracts

  const segBounds = segments.map((s: PositionSegment) => ({
    fromMs: Date.parse(s.fromUtc),
    toMs: s.toUtc === null ? Number.POSITIVE_INFINITY : Date.parse(s.toUtc),
    position: s.position,
    avgPrice: s.avgPrice,
  }));

  for (const bar of sorted) {
    const t = bar.timeUtcMs;
    // Advance to the segment covering this bar's time.
    while (segIndex < segBounds.length && t >= segBounds[segIndex]!.toMs) segIndex += 1;
    if (segIndex >= segBounds.length) break;
    const seg = segBounds[segIndex]!;
    if (t < seg.fromMs) continue; // bar precedes the hold (in padding) — ignore

    barsConsidered += 1;
    const pos = seg.position;
    const favExtreme = pos > 0 ? bar.high : bar.low;
    const advExtreme = pos > 0 ? bar.low : bar.high;
    const favorable = pos * (favExtreme - seg.avgPrice);
    const adverse = pos * (advExtreme - seg.avgPrice);
    if (favorable > maxFavorable) maxFavorable = favorable;
    if (adverse < minAdverse) minAdverse = adverse;

    // Trailing give-back: how far this bar's adverse extreme sits below the peak reached
    // so far. Intra-bar ordering is unknown, so this conservatively pairs the running peak
    // with the same bar's low — the worst case the trail must survive.
    const priorPeak = peakFavorable;
    if (favorable > peakFavorable) peakFavorable = favorable;
    const retrace = priorPeak - adverse;
    if (retrace > maxRetraceFromPeak) maxRetraceFromPeak = retrace;
  }

  if (barsConsidered === 0) return empty;

  const mfePoints = Math.max(0, maxFavorable);
  const maePoints = Math.max(0, -minAdverse);

  let mfeEfficiency: number | null = null;
  if (trade.pnlPoints !== null && mfePoints > 1e-9) {
    mfeEfficiency = round(clamp(trade.pnlPoints / mfePoints, 0, 1), 4);
  }

  // Risk-constrained best exit. Trail width `cap` (point-contracts) is the larger of the
  // actual adverse excursion the trade already survived and the attributed initial risk —
  // so the counterfactual never assumes a stop tighter than reality. With no cap to trail
  // by (no adverse move and no attributed risk) the metric is undefined → null. If the
  // deepest retrace stayed within the cap, the trail was never hit and the exit rides to
  // the peak (= MFE); otherwise it gives back exactly `cap` from the peak.
  const capUsd = Math.max(maePoints * pointValue, initialRiskUsd ?? 0);
  let bestExitPoints: number | null = null;
  let bestExitUsd: number | null = null;
  if (capUsd > 1e-9) {
    const cap = capUsd / pointValue; // point-contracts
    const bestExit = Math.max(0, maxRetraceFromPeak <= cap ? peakFavorable : peakFavorable - cap);
    bestExitPoints = round(bestExit, PRECISION.points);
    bestExitUsd = round(bestExit * pointValue, PRECISION.currency);
  }

  return {
    mfePoints: round(mfePoints, PRECISION.points),
    maePoints: round(maePoints, PRECISION.points),
    mfeUsd: round(mfePoints * pointValue, PRECISION.currency),
    maeUsd: round(maePoints * pointValue, PRECISION.currency),
    mfeEfficiency,
    bestExitPoints,
    bestExitUsd,
    barsConsidered,
  };
}

/** One holding-horizon's running excursion (positive-magnitude point-contracts). */
export interface ExcursionHorizon {
  /** Elapsed seconds from entry this snapshot covers. */
  horizonSec: number;
  /** Max favorable excursion within [entry, entry+horizonSec], in point-contracts. */
  mfePoints: number;
  /** Max adverse excursion within [entry, entry+horizonSec], in point-contracts. */
  maePoints: number;
}

/**
 * Excursion as a function of holding time (powering the per-setup E-ratio
 * curve). Marks the position to market bar-by-bar exactly like {@link computeExcursion},
 * but instead of collapsing to a single terminal MFE/MAE it snapshots the *running*
 * favorable / adverse peaks at each requested elapsed-time horizon from entry.
 *
 * Reported in raw point-contracts (not ATR-normalized) — normalization is applied at
 * aggregation time, where the per-day ATR context lives. Only horizons the hold actually
 * reached are emitted: a horizon beyond the trade's own span would otherwise pin at the
 * terminal excursion and bias the curve's tail toward quick trades. No bars ⇒ `[]`
 * (style rule: missing market data yields nothing, never a zeroed reading).
 */
export function computeExcursionCurve(
  trade: Pick<ReconstructedTrade, 'positionSegments'>,
  bars: readonly Bar[],
  horizonsSec: readonly number[],
): ExcursionHorizon[] {
  const segments = trade.positionSegments;
  if (segments.length === 0 || bars.length === 0 || horizonsSec.length === 0) return [];

  const horizons = [...horizonsSec].sort((a, b) => a - b);
  const sorted = [...bars].sort((a, b) => a.timeUtcMs - b.timeUtcMs);

  const segBounds = segments.map((s: PositionSegment) => ({
    fromMs: Date.parse(s.fromUtc),
    toMs: s.toUtc === null ? Number.POSITIVE_INFINITY : Date.parse(s.toUtc),
    position: s.position,
    avgPrice: s.avgPrice,
  }));
  const entryMs = segBounds[0]!.fromMs;
  // A horizon is "reached" when the position was still open at entry+horizon — i.e. the
  // hold spanned it — independent of bar sparsity. For a closed trade the last segment
  // carries the exit time; a still-open trade (Infinity) falls back to bar coverage.
  const lastToMs = segBounds[segBounds.length - 1]!.toMs;
  const holdDurationSec = Number.isFinite(lastToMs) ? (lastToMs - entryMs) / 1000 : null;
  const reached = (horizonSec: number): boolean =>
    holdDurationSec !== null ? horizonSec <= holdDurationSec : maxElapsedSec >= horizonSec;

  let segIndex = 0;
  let maxFavorable = Number.NEGATIVE_INFINITY;
  let minAdverse = Number.POSITIVE_INFINITY;
  let barsConsidered = 0;
  let maxElapsedSec = 0;

  // Snapshot the running peaks at each horizon boundary in a single ascending pass. A
  // horizon closes once we encounter a bar whose elapsed time exceeds it — at which point
  // the running peaks already cover exactly the bars within that window.
  const out: ExcursionHorizon[] = [];
  let h = 0;
  const snapshot = (horizonSec: number): void => {
    out.push({
      horizonSec,
      mfePoints: round(Math.max(0, maxFavorable), PRECISION.points),
      maePoints: round(Math.max(0, -minAdverse), PRECISION.points),
    });
  };

  for (const bar of sorted) {
    const t = bar.timeUtcMs;
    while (segIndex < segBounds.length && t >= segBounds[segIndex]!.toMs) segIndex += 1;
    if (segIndex >= segBounds.length) break;
    const seg = segBounds[segIndex]!;
    if (t < seg.fromMs) continue; // padding bar before the hold — ignore

    const elapsedSec = (t - entryMs) / 1000;
    // Close out every horizon that ends strictly before this bar — its window is complete
    // and, because a later bar exists, the hold demonstrably reached it (no guard needed).
    while (h < horizons.length && horizons[h]! < elapsedSec) {
      snapshot(horizons[h]!);
      h += 1;
    }

    barsConsidered += 1;
    if (elapsedSec > maxElapsedSec) maxElapsedSec = elapsedSec;
    const pos = seg.position;
    const favExtreme = pos > 0 ? bar.high : bar.low;
    const advExtreme = pos > 0 ? bar.low : bar.high;
    const favorable = pos * (favExtreme - seg.avgPrice);
    const adverse = pos * (advExtreme - seg.avgPrice);
    if (favorable > maxFavorable) maxFavorable = favorable;
    if (adverse < minAdverse) minAdverse = adverse;
  }

  if (barsConsidered === 0) return [];
  // Remaining horizons the hold reached snapshot at the final running peaks.
  while (h < horizons.length) {
    if (reached(horizons[h]!)) snapshot(horizons[h]!);
    h += 1;
  }
  return out;
}

export interface PostExitExcursionInput {
  direction: 'long' | 'short';
  /** Trade close timestamp in UTC epoch ms. */
  closedAtMs: number;
  /** Session cutoff timestamp in UTC epoch ms (inclusive). */
  cutoffUtcMs: number;
  /** Volume-weighted price of the final flattening exit fill(s). */
  lastExitPrice: number;
  /** Contracts still held right before the final flattening exit (> 0). */
  lastExitQty: number;
  /**
   * Effective protective stop boundary (closing/trailed stop, manual/initial stop, or
   * implied reference stop). If price hits this level after exit, scanning halts immediately.
   * Null ⇒ scan unstopped through cutoffUtcMs.
   */
  stopPrice: number | null;
  /** True when the trade itself already exited via a stop-out. */
  exitedViaStop?: boolean;
}

/**
 * Post-exit favorable / adverse excursion measured from `lastExitPrice`, scaled by
 * `lastExitQty` (point-contracts), halting immediately if price would have hit
 * `stopPrice` before `cutoffUtcMs`.
 */
export function computePostExitExcursion(
  input: PostExitExcursionInput,
  bars: readonly Bar[],
  pointValue: number,
): PostExitExcursionResult {
  const empty: PostExitExcursionResult = {
    postExitMfePoints: null,
    postExitMaePoints: null,
    postExitMfeUsd: null,
    postExitMaeUsd: null,
    postExitMfeAtUtcMs: null,
    postExitStoppedOut: null,
    postExitStoppedAtUtcMs: null,
    barsConsidered: 0,
  };

  const { direction, closedAtMs, cutoffUtcMs, lastExitPrice, lastExitQty, stopPrice, exitedViaStop } = input;
  if (
    !Number.isFinite(closedAtMs) ||
    !Number.isFinite(cutoffUtcMs) ||
    !Number.isFinite(lastExitPrice) ||
    !Number.isFinite(lastExitQty) ||
    lastExitQty <= 0 ||
    cutoffUtcMs <= closedAtMs
  ) {
    return empty;
  }

  // If the trade already stopped out (or exited at/beyond its stop), there is no surviving runner.
  const alreadyAtStop =
    exitedViaStop === true ||
    (stopPrice !== null &&
      ((direction === 'long' && stopPrice >= lastExitPrice) ||
        (direction === 'short' && stopPrice <= lastExitPrice)));
  if (alreadyAtStop) {
    return {
      postExitMfePoints: 0,
      postExitMaePoints: 0,
      postExitMfeUsd: 0,
      postExitMaeUsd: 0,
      postExitMfeAtUtcMs: null,
      postExitStoppedOut: true,
      postExitStoppedAtUtcMs: closedAtMs,
      barsConsidered: 0,
    };
  }

  if (bars.length === 0) return empty;

  const sorted = [...bars].sort((a, b) => a.timeUtcMs - b.timeUtcMs);
  const isLong = direction === 'long';

  let maxFav = 0;
  let maxAdv = 0;
  let mfeAtMs: number | null = null;
  let stoppedOut = false;
  let stoppedAtMs: number | null = null;
  let barsConsidered = 0;

  for (const bar of sorted) {
    const t = bar.timeUtcMs;
    if (t <= closedAtMs) continue;
    if (t > cutoffUtcMs) break;

    barsConsidered += 1;

    // Conservative intra-bar stop-out check first: if this bar touches the stop,
    // the simulated runner is stopped out and we do not credit this bar's high/low.
    if (stopPrice !== null) {
      const hitStop = isLong ? bar.low <= stopPrice : bar.high >= stopPrice;
      if (hitStop) {
        stoppedOut = true;
        stoppedAtMs = t;
        break;
      }
    }

    const favPerContract = isLong ? bar.high - lastExitPrice : lastExitPrice - bar.low;
    const advPerContract = isLong ? lastExitPrice - bar.low : bar.high - lastExitPrice;
    const fav = favPerContract * lastExitQty;
    const adv = advPerContract * lastExitQty;

    if (fav > maxFav) {
      maxFav = fav;
      mfeAtMs = t;
    }
    if (adv > maxAdv) {
      maxAdv = adv;
    }
  }

  if (barsConsidered === 0) return empty;

  const mfePts = round(maxFav, PRECISION.points);
  const maePts = round(maxAdv, PRECISION.points);

  return {
    postExitMfePoints: mfePts,
    postExitMaePoints: maePts,
    postExitMfeUsd: round(mfePts * pointValue, PRECISION.currency),
    postExitMaeUsd: round(maePts * pointValue, PRECISION.currency),
    postExitMfeAtUtcMs: maxFav > 0 ? mfeAtMs : null,
    postExitStoppedOut: stoppedOut,
    postExitStoppedAtUtcMs: stoppedAtMs,
    barsConsidered,
  };
}
