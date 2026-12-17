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
