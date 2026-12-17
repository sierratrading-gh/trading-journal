/**
 * Numeric helpers. Inputs are tick-aligned prices and integer quantities, so the
 * arithmetic is exact in practice; rounding only strips floating-point noise from
 * derived values (averages, currency) and normalizes -0.
 */

/** Decimal places used for each derived quantity. */
export const PRECISION = {
  price: 8,
  points: 8,
  ticks: 6,
  currency: 2,
} as const;

export function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const f = 10 ** decimals;
  // The (1 + EPSILON) nudge fixes representable-but-just-below halves (e.g. x.005).
  const r = Math.round(value * f * (1 + Number.EPSILON)) / f;
  return Object.is(r, -0) ? 0 : r;
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
