import { describe, it, expect } from 'vitest';
import {
  aggregateBars,
  fitChartIntervalSeconds,
  precisionFromTick,
  chartIntervalSeconds,
  effectiveChartIntervalSeconds,
  type BarDto,
} from '../src';

function b(time: number, open: number, high: number, low: number, close: number, volume = 1): BarDto {
  return { time, open, high, low, close, volume };
}

describe('aggregateBars', () => {
  it('returns a copy unchanged for 1s (raw) resolution', () => {
    const bars = [b(0, 1, 2, 0.5, 1.5), b(1, 1.5, 3, 1, 2)];
    const out = aggregateBars(bars, 1);
    expect(out).toEqual(bars);
    expect(out).not.toBe(bars); // shallow copy, not the same reference
  });

  it('returns empty for empty input', () => {
    expect(aggregateBars([], 60)).toEqual([]);
  });

  it('buckets 1s bars into a coarser interval with correct OHLCV', () => {
    // Three 1s bars in the first 10s bucket, one in the next.
    const bars = [
      b(0, 100, 105, 99, 101, 10),
      b(3, 101, 110, 100, 108, 5),
      b(9, 108, 109, 95, 96, 7),
      b(12, 96, 97, 90, 92, 3),
    ];
    const out = aggregateBars(bars, 10);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ time: 0, open: 100, high: 110, low: 95, close: 96, volume: 22 });
    expect(out[1]).toEqual({ time: 10, open: 96, high: 97, low: 90, close: 92, volume: 3 });
  });

  it('aligns buckets to the epoch, not to the first bar', () => {
    // First bar at t=7 still belongs to the [0,10) bucket.
    const out = aggregateBars([b(7, 1, 1, 1, 1), b(8, 2, 2, 2, 2)], 10);
    expect(out).toHaveLength(1);
    expect(out[0]!.time).toBe(0);
  });
});

describe('chartIntervalSeconds', () => {
  it('resolves known keys and falls back to 1 for unknown', () => {
    expect(chartIntervalSeconds('5s')).toBe(5);
    expect(chartIntervalSeconds('5m')).toBe(300);
    expect(chartIntervalSeconds('4h')).toBe(14400);
    expect(chartIntervalSeconds('nope')).toBe(1);
  });

  it('clamps requested interval up to stored source resolution', () => {
    expect(effectiveChartIntervalSeconds('1s', '1m')).toBe(60);
    expect(effectiveChartIntervalSeconds('10s', '1m')).toBe(60);
    expect(effectiveChartIntervalSeconds('5m', '1m')).toBe(300);
    expect(effectiveChartIntervalSeconds('1s', '1s')).toBe(1);
  });
});

describe('fitChartIntervalSeconds', () => {
  it('keeps base interval when bars in range already fit', () => {
    const bars = Array.from({ length: 100 }, (_, i) => b(i, 1, 2, 0.5, 1.5));
    expect(fitChartIntervalSeconds(bars, 1, 0, 99, 200)).toBe(1);
  });

  it('coarsens to the smallest interval that fits within maxVisibleBars', () => {
    // 3,600 1s bars (1 hour):
    // - 1s -> 3,600 bars (> 1,000)
    // - 5s -> 720 bars (<= 1,000) -> picks 5s
    const bars = Array.from({ length: 3600 }, (_, i) => b(i, 1, 2, 0.5, 1.5));
    expect(fitChartIntervalSeconds(bars, 1, 0, 3599, 1000)).toBe(5);
    // With a tighter budget of 200 bars: 10s -> 360, 30s -> 120 -> picks 30s
    expect(fitChartIntervalSeconds(bars, 1, 0, 3599, 200)).toBe(30);
    // With a budget of 60 bars: 1m -> 60 -> picks 60s
    expect(fitChartIntervalSeconds(bars, 1, 0, 3599, 60)).toBe(60);
  });

  it('never returns an interval finer than baseIntervalSec', () => {
    const bars = Array.from({ length: 100 }, (_, i) => b(i * 60, 1, 2, 0.5, 1.5));
    expect(fitChartIntervalSeconds(bars, 60, 0, 6000, 50)).toBe(300);
  });
});

describe('precisionFromTick', () => {
  it('derives decimals from the tick size', () => {
    expect(precisionFromTick(0.25)).toBe(2); // ES
    expect(precisionFromTick(0.01)).toBe(2);
    expect(precisionFromTick(0.1)).toBe(1);
    expect(precisionFromTick(1)).toBe(0);
    expect(precisionFromTick(5)).toBe(0);
    expect(precisionFromTick(0)).toBe(2); // guard
  });
});
