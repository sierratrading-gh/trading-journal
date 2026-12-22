/**
 * R-estimation configuration — the knobs behind the `estimated` risk source, shared by
 * the API settings store, the Settings → Risk panel and the estimator itself. Ships
 * code-level defaults and a sanitizing merge, like {@link ./cockpit.CockpitSettings}, so a
 * stored override (possibly partial / older / untrusted) always resolves to a valid object.
 *
 * Background: this journal's style is mental stops, so most trades have no resting stop to
 * attribute risk from and get no R at all. The estimator fills that gap by measuring those
 * trades against the risk the trader demonstrably takes on that symbol — its REFERENCE
 * risk — rather than against anything the trade itself did.
 *
 * That independence is the whole design. An earlier version modelled the implicit stop from
 * the trade's own MAE ("worst heat plus a buffer"). It had to go: MAE is correlated with
 * the outcome, so winners — which go your way immediately and so have almost no heat — got
 * tiny denominators and inflated R. Measured on this journal's data it overstated the
 * average winner by 2.3x while leaving losers untouched, which was enough to make a
 * $1,060 losing day report +60R.
 */

export interface RiskSettings {
  /**
   * Master switch for the reference-risk estimate. Off ⇒ trades without an attributable
   * stop keep null risk and sit out R stats entirely (the pre-estimator behavior).
   */
  estimateEnabled: boolean;
  /**
   * Minimum number of stop-attributed trades on a symbol before their median risk is
   * trusted as that symbol's reference. Below this, the reference must come from the
   * instrument's explicit `referenceRiskTicks` or the trade gets no estimate at all.
   *
   * Note that a derived median is a MOVING denominator: every new bracketed trade shifts
   * it, silently re-scaling R across all history. Deriving is for bootstrapping a symbol;
   * pinning `referenceRiskTicks` once it looks right is the stable choice.
   */
  referenceMinSamples: number;
}

export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  estimateEnabled: true,
  referenceMinSamples: 5,
};

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function clampBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** Merge a partial/untrusted override over a base config, clamping every field. */
export function mergeRiskSettings(base: RiskSettings, override: unknown): RiskSettings {
  const o = (override ?? {}) as Partial<Record<keyof RiskSettings, unknown>>;
  return {
    estimateEnabled: clampBool(o.estimateEnabled, base.estimateEnabled),
    referenceMinSamples: Math.round(clampNum(o.referenceMinSamples, 1, 1000, base.referenceMinSamples)),
  };
}

/** The median of a non-empty numeric list (mean of the middle pair when even). */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

// --- Bracket SL/TP calculation (bulk & single-trade manual risk) -------------

export type BracketUnit = 'ticks' | 'points' | 'percent' | 'usd';
export type TargetUnit = BracketUnit | 'r';

export interface BracketLegInput {
  /** Positive magnitude in `unit` (e.g. 12 ticks, 5 points, 0.25%, $150/contract). */
  value: number;
  unit: BracketUnit;
}

export interface ScaledTargetLegInput {
  /** Relative weight for this scale-out leg (e.g. 50 & 50, or 2 & 1); normalized by sum. */
  weight: number;
  /** Positive target distance in `unit`. */
  value: number;
  unit: TargetUnit;
}

/** Persisted scaled take-profit leg on `Trade.manualTargetLegs`. */
export interface ManualTargetLeg {
  /** Normalized percentage of position (0..100). */
  weightPct: number;
  value: number;
  unit: TargetUnit;
  /** Computed direction-aware target price for this leg. */
  price: number;
}

export interface BracketComputeInput {
  avgEntry: number;
  direction: 'long' | 'short';
  tickSize: number;
  pointValue: number;
  stop?: BracketLegInput | null;
  /** Existing stop distance in points (used if target uses 'r' unit while stop is left unchanged). */
  existingStopDistancePoints?: number | null;
  /** Single fixed target. Mutually exclusive with `scaledTargets`. */
  target?: { value: number; unit: TargetUnit } | null;
  /** Scaled targets; weighted-average distance becomes the effective `targetPrice`. */
  scaledTargets?: readonly ScaledTargetLegInput[] | null;
}

export interface BracketComputeResult {
  stopPrice: number | null;
  stopDistancePoints: number | null;
  targetPrice: number | null;
  targetDistancePoints: number | null;
  targetLegs: ManualTargetLeg[] | null;
}

function round8(n: number): number {
  return Math.round((n + Number.EPSILON) * 1e8) / 1e8;
}

/** Snap a raw price to the nearest instrument tick increment (when tickSize > 0). */
export function snapToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price)) return price;
  if (!Number.isFinite(tickSize) || tickSize <= 0) return round8(price);
  return round8(Math.round(price / tickSize) * tickSize);
}

/** Convert a positive bracket distance in `unit` to instrument points. */
export function bracketDistanceToPoints(
  value: number,
  unit: TargetUnit,
  ctx: {
    avgEntry: number;
    tickSize: number;
    pointValue: number;
    stopDistancePoints: number | null;
  },
): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  switch (unit) {
    case 'ticks':
      return ctx.tickSize > 0 ? value * ctx.tickSize : null;
    case 'points':
      return value;
    case 'percent':
      return ctx.avgEntry > 0 ? ctx.avgEntry * (value / 100) : null;
    case 'usd':
      return ctx.pointValue > 0 ? value / ctx.pointValue : null;
    case 'r':
      return ctx.stopDistancePoints !== null && ctx.stopDistancePoints > 0
        ? value * ctx.stopDistancePoints
        : null;
  }
}

/**
 * Compute direction-aware protective stop and take-profit prices (fixed or scaled
 * weighted-average) from a trade's average entry and instrument specs.
 */
export function computeBracketPrices(input: BracketComputeInput): BracketComputeResult {
  const { avgEntry, direction, tickSize, pointValue } = input;
  const sign = direction === 'long' ? 1 : -1;

  let stopPrice: number | null = null;
  let stopDistancePoints: number | null = null;

  if (input.stop) {
    const pts = bracketDistanceToPoints(input.stop.value, input.stop.unit, {
      avgEntry,
      tickSize,
      pointValue,
      stopDistancePoints: null,
    });
    if (pts !== null && pts > 0) {
      stopPrice = snapToTick(avgEntry - sign * pts, tickSize);
      stopDistancePoints = round8(Math.abs(avgEntry - stopPrice));
    }
  }

  const effectiveStopDist = stopDistancePoints ?? input.existingStopDistancePoints ?? null;

  let targetPrice: number | null = null;
  let targetDistancePoints: number | null = null;
  let targetLegs: ManualTargetLeg[] | null = null;

  if (input.scaledTargets && input.scaledTargets.length > 0) {
    const valid = input.scaledTargets.filter(
      (l) => Number.isFinite(l.weight) && l.weight > 0 && Number.isFinite(l.value) && l.value > 0,
    );
    const totalWeight = valid.reduce((s, l) => s + l.weight, 0);
    if (valid.length > 0 && totalWeight > 0) {
      let weightedDist = 0;
      const computedLegs: ManualTargetLeg[] = [];
      let allValid = true;
      for (const leg of valid) {
        const pts = bracketDistanceToPoints(leg.value, leg.unit, {
          avgEntry,
          tickSize,
          pointValue,
          stopDistancePoints: effectiveStopDist,
        });
        if (pts === null || pts <= 0) {
          allValid = false;
          break;
        }
        const weightFrac = leg.weight / totalWeight;
        weightedDist += weightFrac * pts;
        computedLegs.push({
          weightPct: Math.round(weightFrac * 10000) / 100,
          value: leg.value,
          unit: leg.unit,
          price: snapToTick(avgEntry + sign * pts, tickSize),
        });
      }
      if (allValid && computedLegs.length > 0 && weightedDist > 0) {
        targetPrice = snapToTick(avgEntry + sign * weightedDist, tickSize);
        targetDistancePoints = round8(Math.abs(targetPrice - avgEntry));
        targetLegs = computedLegs;
      }
    }
  } else if (input.target) {
    const pts = bracketDistanceToPoints(input.target.value, input.target.unit, {
      avgEntry,
      tickSize,
      pointValue,
      stopDistancePoints: effectiveStopDist,
    });
    if (pts !== null && pts > 0) {
      targetPrice = snapToTick(avgEntry + sign * pts, tickSize);
      targetDistancePoints = round8(Math.abs(targetPrice - avgEntry));
    }
  }

  return {
    stopPrice,
    stopDistancePoints,
    targetPrice,
    targetDistancePoints,
    targetLegs,
  };
}
