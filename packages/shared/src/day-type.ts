/**
 * Pure, dependency-free day-type classification. Given one
 * trading session's bars (already scoped to the window the caller cares about — RTH
 * for equity-index futures) plus the prior session's close and a trailing history of
 * daily true ranges, it stamps the day with {structure, vol regime, gap class} and the
 * raw metrics behind them. Everything here is a unit-free ratio (efficiency ratio,
 * gap ÷ ATR, TR percentile), so no instrument metadata is needed and it is exhaustively
 * unit-testable. The API service owns bar loading, RTH windowing, and history assembly.
 *
 * Style rule (matches the rest of the analytics batch): when an input is missing or
 * below the minimum sample, the affected reading is `null` — never a fake zero.
 */

/** Minimal bar shape the classifier consumes (a superset of the stored `Bar`). */
export interface DayTypeBar {
  timeUtcMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Directional character of the session. */
export type DayStructure = 'trend' | 'range' | 'chop';
/** Session range vs its trailing distribution. */
export type VolRegime = 'low' | 'normal' | 'high';
/** Overnight move from the prior close into the open. */
export type GapClass = 'gapUp' | 'gapDown' | 'flat';

export interface DayTypeThresholds {
  /** Resolution (seconds) the efficiency-ratio path is downsampled to. */
  pathIntervalSec: number;
  /** Efficiency ratio ≥ this ⇒ trend. */
  trendER: number;
  /** Efficiency ratio < this ⇒ chop; between chopER and trendER ⇒ range. */
  chopER: number;
  /** TR percentile ≤ this ⇒ low vol. */
  volLowPct: number;
  /** TR percentile ≥ this ⇒ high vol. */
  volHighPct: number;
  /** |gap| ÷ ATR < this ⇒ flat (no meaningful gap). */
  gapFlatAtr: number;
  /** Minimum session bars to classify at all. */
  minBars: number;
  /** Minimum trailing daily-TR samples before vol/gap readings are trusted. */
  minAtrHistory: number;
}

export const DEFAULT_DAY_TYPE_THRESHOLDS: DayTypeThresholds = {
  pathIntervalSec: 300, // 5-minute legs for the efficiency ratio
  trendER: 0.35,
  chopER: 0.15,
  volLowPct: 0.33,
  volHighPct: 0.66,
  gapFlatAtr: 0.15,
  minBars: 30,
  minAtrHistory: 10,
};

export interface DayTypeResult {
  open: number;
  high: number;
  low: number;
  close: number;
  /** high − low, in price points. */
  rangePoints: number;
  /** close − open, in price points (signed). */
  netMovePoints: number;
  /** Where the close sits in the day's range, 0 (low) … 1 (high). */
  closeLocation: number;
  /** Kaufman efficiency ratio over the downsampled path, 0 … 1. */
  efficiencyRatio: number;
  structure: DayStructure;
  /** Today's true range (feeds the next day's ATR history). */
  trueRange: number;
  volRegime: VolRegime | null;
  /** Fraction of trailing TRs ≤ today's TR, 0 … 1. */
  atrPercentile: number | null;
  /** open − priorClose, signed points; null when no prior close. */
  gapPoints: number | null;
  /** gapPoints ÷ ATR; null when no prior close or too little history. */
  gapAtr: number | null;
  gapClass: GapClass | null;
}

export interface ClassifyDayOptions {
  /** Prior session's close (for gap + true range); null when unavailable. */
  priorClose: number | null;
  /** Trailing daily true ranges (most recent first or last — order irrelevant). */
  atrHistory: readonly number[];
  thresholds?: Partial<DayTypeThresholds>;
}

/** Downsample a session's bars to one close per `intervalSec` bucket, in time order. */
function downsampleCloses(bars: readonly DayTypeBar[], intervalSec: number): number[] {
  const intervalMs = intervalSec * 1000;
  const closes: number[] = [];
  let bucket = -1;
  for (const b of bars) {
    const idx = Math.floor(b.timeUtcMs / intervalMs);
    if (idx !== bucket) {
      closes.push(b.close);
      bucket = idx;
    } else {
      closes[closes.length - 1] = b.close; // last close within the bucket wins
    }
  }
  return closes;
}

/**
 * Efficiency ratio = |net change| ÷ Σ|leg changes| over the downsampled path. 1 = a
 * perfectly straight move; ~0 = lots of motion, no net progress. 0 when the path is flat.
 */
function efficiencyRatio(closes: readonly number[]): number {
  if (closes.length < 2) return 0;
  const net = Math.abs(closes[closes.length - 1]! - closes[0]!);
  let path = 0;
  for (let i = 1; i < closes.length; i += 1) path += Math.abs(closes[i]! - closes[i - 1]!);
  return path === 0 ? 0 : net / path;
}

/** Mean of a non-empty numeric array. */
function mean(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/** Fraction of `history` values ≤ `value`, 0 … 1. */
function percentileOf(value: number, history: readonly number[]): number {
  let below = 0;
  for (const h of history) if (h <= value) below += 1;
  return below / history.length;
}

/**
 * Classify one session. Returns null only when there aren't enough bars to say anything
 * (below `minBars`); otherwise `structure` is always present and the vol/gap readings
 * degrade to null when their inputs are insufficient.
 */
export function classifyDayType(bars: readonly DayTypeBar[], opts: ClassifyDayOptions): DayTypeResult | null {
  const t = { ...DEFAULT_DAY_TYPE_THRESHOLDS, ...opts.thresholds };
  if (bars.length < t.minBars) return null;

  const open = bars[0]!.open;
  const close = bars[bars.length - 1]!.close;
  let high = -Infinity;
  let low = Infinity;
  for (const b of bars) {
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
  }
  const rangePoints = high - low;
  const netMovePoints = close - open;
  const closeLocation = rangePoints === 0 ? 0.5 : (close - low) / rangePoints;

  const er = efficiencyRatio(downsampleCloses(bars, t.pathIntervalSec));
  const structure: DayStructure = er >= t.trendER ? 'trend' : er < t.chopER ? 'chop' : 'range';

  // True range: classic max of today's range and the gaps to the prior close.
  const { priorClose } = opts;
  const trueRange =
    priorClose === null
      ? rangePoints
      : Math.max(rangePoints, Math.abs(high - priorClose), Math.abs(low - priorClose));

  const history = opts.atrHistory;
  const haveHistory = history.length >= t.minAtrHistory;

  let volRegime: VolRegime | null = null;
  let atrPercentile: number | null = null;
  if (haveHistory) {
    atrPercentile = percentileOf(trueRange, history);
    volRegime = atrPercentile <= t.volLowPct ? 'low' : atrPercentile >= t.volHighPct ? 'high' : 'normal';
  }

  let gapPoints: number | null = null;
  let gapAtr: number | null = null;
  let gapClass: GapClass | null = null;
  if (priorClose !== null) {
    gapPoints = open - priorClose;
    if (haveHistory) {
      const atr = mean(history);
      if (atr > 0) {
        gapAtr = gapPoints / atr;
        gapClass = Math.abs(gapAtr) < t.gapFlatAtr ? 'flat' : gapAtr > 0 ? 'gapUp' : 'gapDown';
      }
    }
  }

  return {
    open,
    high,
    low,
    close,
    rangePoints,
    netMovePoints,
    closeLocation,
    efficiencyRatio: er,
    structure,
    trueRange,
    volRegime,
    atrPercentile,
    gapPoints,
    gapAtr,
    gapClass,
  };
}
