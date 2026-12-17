import { describe, it, expect } from 'vitest';
import { classifyDayType, type DayTypeBar, type ClassifyDayOptions } from '../src/day-type';

/**
 * Build a session of `n` bars at `stepSec` spacing from a close path. Each bar's
 * open/high/low hug the close so OHLC is predictable; override highs/lows via `spread`.
 */
function session(closes: number[], stepSec = 60, spread = 0): DayTypeBar[] {
  const start = Date.UTC(2026, 6, 23, 13, 30, 0); // 09:30 ET-ish
  return closes.map((c, i) => ({
    timeUtcMs: start + i * stepSec * 1000,
    open: i === 0 ? c : closes[i - 1]!,
    high: c + spread,
    low: c - spread,
    close: c,
  }));
}

/** A monotonic ramp of `n` bars from `from` to `to`. */
function ramp(from: number, to: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));
}

/** A zig-zag oscillating around `mid` by ±`amp`, `n` bars. */
function zigzag(mid: number, amp: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => mid + (i % 2 === 0 ? amp : -amp));
}

/** Build a close path from a start value and a list of per-step diffs. */
function fromDiffs(start: number, diffs: number[]): number[] {
  const out = [start];
  for (const d of diffs) out.push(out[out.length - 1]! + d);
  return out;
}

const noHistory: ClassifyDayOptions = { priorClose: null, atrHistory: [] };

describe('classifyDayType — gating', () => {
  it('returns null below minBars', () => {
    expect(classifyDayType(session(ramp(0, 10, 20)), noHistory)).toBeNull(); // 20 < 30
  });
});

describe('classifyDayType — OHLC + structure', () => {
  it('a clean one-way ramp is a trend, close pinned to the high', () => {
    const r = classifyDayType(session(ramp(100, 110, 60)), noHistory)!;
    expect(r.structure).toBe('trend');
    expect(r.efficiencyRatio).toBeCloseTo(1, 5);
    expect(r.open).toBe(100);
    expect(r.close).toBe(110);
    expect(r.closeLocation).toBeCloseTo(1, 5);
    expect(r.netMovePoints).toBeCloseTo(10, 5);
  });

  it('a tight oscillation with no net progress is chop', () => {
    const r = classifyDayType(session(zigzag(100, 1, 60)), noHistory)!;
    expect(r.structure).toBe('chop');
    expect(r.efficiencyRatio).toBeLessThan(0.15);
    expect(Math.abs(r.netMovePoints)).toBeLessThanOrEqual(2);
  });

  it('partial drift (some progress, inefficient path) lands as range', () => {
    // One bar per 300s bucket so the efficiency ratio is exactly the path below:
    // +3/−2 legs ⇒ net 22 over path 98 ⇒ ER ≈ 0.22, the mid-band.
    const diffs = Array.from({ length: 39 }, (_, i) => (i % 2 === 0 ? 3 : -2));
    const r = classifyDayType(session(fromDiffs(100, diffs), 300), noHistory)!;
    expect(r.structure).toBe('range');
    expect(r.efficiencyRatio).toBeGreaterThanOrEqual(0.15);
    expect(r.efficiencyRatio).toBeLessThan(0.35);
  });

  it('high/low come from bar extremes, not just closes', () => {
    const r = classifyDayType(session(ramp(100, 104, 40), 60, 0.5), noHistory)!;
    expect(r.high).toBeCloseTo(104.5, 5);
    expect(r.low).toBeCloseTo(99.5, 5);
    expect(r.rangePoints).toBeCloseTo(5, 5);
  });
});

describe('classifyDayType — vol regime (TR percentile)', () => {
  const bars = session(ramp(100, 105, 40)); // range = 5, no priorClose ⇒ TR = 5

  it('is null without enough history', () => {
    const r = classifyDayType(bars, { priorClose: null, atrHistory: [1, 2, 3] })!;
    expect(r.volRegime).toBeNull();
    expect(r.atrPercentile).toBeNull();
  });

  it('a range above most of history reads as high vol', () => {
    const history = [1, 1, 1, 1, 1, 2, 2, 2, 3, 3, 4]; // all ≤ 5
    const r = classifyDayType(bars, { priorClose: null, atrHistory: history })!;
    expect(r.atrPercentile).toBe(1);
    expect(r.volRegime).toBe('high');
  });

  it('a range below most of history reads as low vol', () => {
    const history = [10, 10, 10, 10, 12, 12, 14, 15, 16, 20, 25]; // all > 5
    const r = classifyDayType(bars, { priorClose: null, atrHistory: history })!;
    expect(r.atrPercentile).toBe(0);
    expect(r.volRegime).toBe('low');
  });
});

describe('classifyDayType — gap class', () => {
  const bars = session(ramp(100, 106, 40)); // opens at 100
  const history = Array.from({ length: 12 }, () => 4); // ATR = 4

  it('null gap fields without a prior close', () => {
    const r = classifyDayType(bars, { priorClose: null, atrHistory: history })!;
    expect(r.gapPoints).toBeNull();
    expect(r.gapClass).toBeNull();
  });

  it('a large up move from prior close is a gapUp', () => {
    const r = classifyDayType(bars, { priorClose: 97, atrHistory: history })!; // gap +3, /4 = 0.75
    expect(r.gapPoints).toBeCloseTo(3, 5);
    expect(r.gapAtr).toBeCloseTo(0.75, 5);
    expect(r.gapClass).toBe('gapUp');
  });

  it('a small move relative to ATR is flat', () => {
    const r = classifyDayType(bars, { priorClose: 99.5, atrHistory: history })!; // gap +0.5, /4 = 0.125 < 0.15
    expect(r.gapClass).toBe('flat');
  });

  it('a large down move is a gapDown', () => {
    const r = classifyDayType(bars, { priorClose: 104, atrHistory: history })!; // gap −4
    expect(r.gapClass).toBe('gapDown');
  });

  it('gap points present but class null when history too short for an ATR', () => {
    const r = classifyDayType(bars, { priorClose: 97, atrHistory: [4, 4, 4] })!;
    expect(r.gapPoints).toBeCloseTo(3, 5);
    expect(r.gapAtr).toBeNull();
    expect(r.gapClass).toBeNull();
  });
});

describe('classifyDayType — true range feeds forward', () => {
  it('TR spans the prior close when the day gapped away from it', () => {
    // Session 100→105 (range 5) but prior close 90 ⇒ TR = high(105) − priorClose(90) = 15.
    const r = classifyDayType(session(ramp(100, 105, 40)), { priorClose: 90, atrHistory: [] })!;
    expect(r.trueRange).toBeCloseTo(15, 5);
  });
});
