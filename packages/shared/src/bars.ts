import type { BarDto } from './dto';

/**
 * Client-side chart bar aggregation. The API serves raw 1-second OHLCV bars; the
 * chart UI re-buckets them into coarser intervals on demand (no refetch — the
 * full session's 1s data is already in the browser). Pure + deterministic so it
 * can be unit-tested and reused by both the trade and calendar day views.
 */

export interface ChartInterval {
  /** Stable key used in the settings store and i18n (e.g. '1s', '5m', '4h'). */
  key: string;
  /** Bucket width in seconds. */
  seconds: number;
}

/** Selectable chart bar intervals, finest-first. '1s' is the finest stored resolution. */
export const CHART_INTERVALS: readonly ChartInterval[] = [
  { key: '1s', seconds: 1 },
  { key: '5s', seconds: 5 },
  { key: '10s', seconds: 10 },
  { key: '30s', seconds: 30 },
  { key: '1m', seconds: 60 },
  { key: '5m', seconds: 300 },
  { key: '15m', seconds: 900 },
  { key: '30m', seconds: 1800 },
  { key: '1h', seconds: 3600 },
  { key: '4h', seconds: 14400 },
] as const;

/** Default interval — '1s' preserves the prior raw-bar behavior. */
export const DEFAULT_CHART_INTERVAL = '1s';

export function isChartInterval(key: unknown): key is string {
  return typeof key === 'string' && CHART_INTERVALS.some((i) => i.key === key);
}

/** Seconds for an interval key; falls back to 1 (raw) for an unknown key. */
export function chartIntervalSeconds(key: string): number {
  return CHART_INTERVALS.find((i) => i.key === key)?.seconds ?? 1;
}

/**
 * Effective bucket width (seconds) given the user's requested chart interval and the
 * stored bars' resolution (e.g. '1m' from a free provisional provider vs '1s' from
 * Databento). Never subdivides below the stored bar resolution, avoiding phantom marker
 * columns in Lightweight Charts when a user prefers '1s' but a session only has '1m' bars.
 */
export function effectiveChartIntervalSeconds(requestedKey: string, sourceResolution?: string | null): number {
  const reqSec = chartIntervalSeconds(requestedKey);
  const srcSec = sourceResolution ? chartIntervalSeconds(sourceResolution) : 1;
  return Math.max(reqSec, srcSec);
}

/**
 * Aggregate raw 1s OHLCV bars into coarser, epoch-aligned fixed-width buckets:
 * open = first, high = max, low = min, close = last, volume = sum. Input must be
 * sorted by `time` ascending (the API returns it sorted). `intervalSec <= 1`
 * returns a shallow copy unchanged.
 */
export function aggregateBars(bars: readonly BarDto[], intervalSec: number): BarDto[] {
  if (intervalSec <= 1 || bars.length === 0) return bars.slice();

  const out: BarDto[] = [];
  let cur: BarDto | null = null;
  let curBucket = 0;

  for (const b of bars) {
    const bucket = Math.floor(b.time / intervalSec) * intervalSec;
    if (cur === null || bucket !== curBucket) {
      if (cur !== null) out.push(cur);
      curBucket = bucket;
      cur = { time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume };
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  if (cur !== null) out.push(cur);
  return out;
}

/**
 * Choose the finest chart interval (>= `baseIntervalSec`) whose bar count in
 * `[from, to]` fits within `maxVisibleBars`.
 *
 * Lightweight Charts clamps zoom-out via `minBarSpacing` (default 0.5 px), so
 * requesting a 55k-bar 1s session on a ~1,200 px chart silently clamps to the
 * right edge. Coarsening the displayed bars for that view lets the full range
 * render without changing the user's saved interval preference.
 */
export function fitChartIntervalSeconds(
  bars: readonly BarDto[],
  baseIntervalSec: number,
  from: number,
  to: number,
  maxVisibleBars: number,
): number {
  if (bars.length === 0 || maxVisibleBars <= 0) return baseIntervalSec;

  let inRangeCount = 0;
  for (const b of bars) {
    if (b.time >= from && b.time <= to) inRangeCount++;
  }
  if (inRangeCount <= maxVisibleBars) return baseIntervalSec;

  for (const candidate of CHART_INTERVALS) {
    if (candidate.seconds <= baseIntervalSec) continue;
    let buckets = 0;
    let lastBucket = Number.NaN;
    for (const b of bars) {
      if (b.time < from) continue;
      if (b.time > to) break;
      const bucket = Math.floor(b.time / candidate.seconds) * candidate.seconds;
      if (bucket !== lastBucket) {
        buckets++;
        lastBucket = bucket;
        if (buckets > maxVisibleBars) break;
      }
    }
    if (buckets <= maxVisibleBars) return candidate.seconds;
  }

  return Math.max(baseIntervalSec, CHART_INTERVALS[CHART_INTERVALS.length - 1]!.seconds);
}

/**
 * Decimal places implied by an instrument's tick size, for the chart price scale
 * (0.25 → 2, 0.01 → 2, 1 → 0, 5 → 0). Used with Lightweight Charts'
 * `priceFormat: { minMove: tickSize, precision }` so the axis and crosshair snap
 * to valid prices per symbol.
 */
export function precisionFromTick(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  if (Number.isInteger(tickSize)) return 0;
  const s = tickSize.toString();
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : Math.min(s.length - dot - 1, 8);
}
