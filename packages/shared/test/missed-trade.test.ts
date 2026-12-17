import { describe, it, expect } from 'vitest';
import { scoreMissedTrade } from '../src/missed-trade';
import type { Bar } from '../src/domain';

/** A 1s bar at `sec` seconds past a base epoch, with the given high/low (open defaults to `o`). */
function bar(sec: number, o: number, high: number, low: number): Bar {
  return { timeUtcMs: sec * 1000, open: o, high, low, close: o, volume: 1 };
}

describe('scoreMissedTrade (§4.7)', () => {
  const bars: Bar[] = [
    bar(0, 100, 100.5, 99.75), // entry bar: open 100
    bar(1, 100.25, 101.5, 100), // long best so far: 101.5 - 100 = 1.5
    bar(2, 101, 101.25, 98.5), // short best: 100 - 98.5 = 1.5
  ];

  it('prices the best favorable move for a long (max high − entry)', () => {
    const s = scoreMissedTrade(bars, 0, 'long', 50, 10);
    expect(s).not.toBeNull();
    expect(s!.entryPrice).toBe(100);
    expect(s!.hesitationPoints).toBe(1.5); // high 101.5 on the second bar
    expect(s!.hesitationUsd).toBe(75); // 1.5 × 50
  });

  it('prices the best favorable move for a short (entry − min low)', () => {
    const s = scoreMissedTrade(bars, 0, 'short', 50, 10);
    expect(s!.hesitationPoints).toBe(1.5); // low 98.5 on the third bar
    expect(s!.hesitationUsd).toBe(75);
  });

  it('respects the window (excludes bars past occurred + windowSec)', () => {
    // A 1-second window keeps only the entry bar (its own high 100.5 → 0.5).
    const s = scoreMissedTrade(bars, 0, 'long', 50, 1);
    expect(s!.hesitationPoints).toBe(0.5);
  });

  it('takes entry from the first bar at/after the trigger', () => {
    const s = scoreMissedTrade(bars, 1000, 'long', 50, 10); // trigger at t=1s
    expect(s!.entryPrice).toBe(100.25); // second bar's open
    expect(s!.hesitationPoints).toBe(1.25); // 101.5 - 100.25
  });

  it('never fabricates a move — a flat-against move floors at 0', () => {
    const flat: Bar[] = [bar(0, 100, 100, 99)];
    // Long from 100 with high == entry → best favorable move is 0.
    expect(scoreMissedTrade(flat, 0, 'long', 50, 10)!.hesitationPoints).toBe(0);
  });

  it('returns null when no bar covers the window (no market data ⇒ null, not zero)', () => {
    expect(scoreMissedTrade([], 0, 'long', 50, 10)).toBeNull();
    expect(scoreMissedTrade(bars, 10_000, 'long', 50, 10)).toBeNull(); // trigger past all bars
  });
});
