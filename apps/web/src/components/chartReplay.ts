import type { BarDto, ChartMarkerDto } from '@trading-journal/shared';

export const REPLAY_SPEEDS = [1, 2, 4, 10, 25] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export interface ReplayBounds {
  startIndex: number;
  endIndex: number;
}

/**
 * Binary search returning the largest index `i` with `bars[i].time <= targetTs`,
 * or 0 if `targetTs` precedes the first bar.
 */
export function findBarIndexAtOrBefore(bars: readonly BarDto[], targetTs: number): number {
  if (bars.length === 0) return 0;
  let lo = 0;
  let hi = bars.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid]!.time <= targetTs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Compute `[startIndex, endIndex]` in `bars` for replay.
 * When a `focusWindow` (e.g. a single trade's `[entryTs, exitTs]`) is provided,
 * adds `contextBars` (default 20) of lead-in before entry and lead-out after exit.
 * Without a focus window (whole-session replay), spans the full bar array.
 */
export function computeReplayBounds(
  bars: readonly BarDto[],
  focusWindow?: { from: number; to: number | null } | null,
  contextBars = 20,
): ReplayBounds {
  if (bars.length === 0) return { startIndex: 0, endIndex: 0 };
  if (!focusWindow) {
    return { startIndex: 0, endIndex: bars.length - 1 };
  }
  const entryIdx = findBarIndexAtOrBefore(bars, focusWindow.from);
  const exitIdx =
    focusWindow.to != null ? findBarIndexAtOrBefore(bars, focusWindow.to) : bars.length - 1;
  return {
    startIndex: Math.max(0, entryIdx - contextBars),
    endIndex: Math.min(bars.length - 1, Math.max(entryIdx, exitIdx) + contextBars),
  };
}

/** Slice bars up to and including `cutoffTs` (epoch seconds). */
export function sliceBarsUpToTs(bars: readonly BarDto[], cutoffTs: number): BarDto[] {
  if (bars.length === 0) return [];
  const idx = findBarIndexAtOrBefore(bars, cutoffTs);
  if (bars[idx]!.time > cutoffTs) return [];
  return bars.slice(0, idx + 1);
}

/** Slice execution markers up to and including `cutoffTs` (hides future fills during replay). */
export function sliceMarkersUpToTs(
  markers: readonly ChartMarkerDto[],
  cutoffTs: number,
): ChartMarkerDto[] {
  return markers.filter((m) => m.time <= cutoffTs);
}

/** Find the previous and next distinct marker timestamps strictly before/after `currentTs`. */
export function findPrevNextMarkerTs(
  markers: readonly ChartMarkerDto[],
  currentTs: number,
): { prevTs: number | null; nextTs: number | null } {
  if (markers.length === 0) return { prevTs: null, nextTs: null };
  const sorted = [...new Set(markers.map((m) => m.time))].sort((a, b) => a - b);
  let prevTs: number | null = null;
  let nextTs: number | null = null;
  for (const ts of sorted) {
    if (ts < currentTs) prevTs = ts;
    else if (ts > currentTs && nextTs === null) {
      nextTs = ts;
      break;
    }
  }
  return { prevTs, nextTs };
}
