import { describe, expect, it } from 'vitest';
import type { Bar } from '@trading-journal/shared';
import { computePostExitExcursion } from '../src';

function bar(timeUtcMs: number, high: number, low: number): Bar {
  return { timeUtcMs, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 10 };
}

describe('computePostExitExcursion', () => {
  const closedAtMs = 1_000_000;
  const cutoffUtcMs = 2_000_000;

  it('measures from final exit price scaled by final exit qty and halts on stop-out', () => {
    // Example: 4-lot long scaled out 2 early, closed final 2 at 5910, stop at 5900.
    // Bar 1 (+1s): runs to 5918 (+8 pts × 2 = 16 pt-contracts), low 5908 (-2 pts × 2 = 4)
    // Bar 2 (+2s): drops to 5899 (hits stop 5900!) — must halt and NOT count Bar 3 rally to 5950
    const bars: Bar[] = [
      bar(closedAtMs, 5999, 5800), // at close — ignored (must be strictly > closedAtMs)
      bar(closedAtMs + 1000, 5918, 5908),
      bar(closedAtMs + 2000, 5930, 5899),
      bar(closedAtMs + 3000, 5950, 5940),
    ];

    const res = computePostExitExcursion(
      {
        direction: 'long',
        closedAtMs,
        cutoffUtcMs,
        lastExitPrice: 5910,
        lastExitQty: 2,
        stopPrice: 5900,
      },
      bars,
      50,
    );

    expect(res.postExitMfePoints).toBe(16); // (5918 - 5910) * 2
    expect(res.postExitMaePoints).toBe(4);  // (5910 - 5908) * 2
    expect(res.postExitMfeUsd).toBe(800);
    expect(res.postExitMaeUsd).toBe(200);
    expect(res.postExitMfeAtUtcMs).toBe(closedAtMs + 1000);
    expect(res.postExitStoppedOut).toBe(true);
    expect(res.postExitStoppedAtUtcMs).toBe(closedAtMs + 2000);
  });

  it('handles short trades and respects session cutoff', () => {
    const bars: Bar[] = [
      bar(closedAtMs + 1000, 5904, 5890), // fav = (5900 - 5890)*1 = 10, adv = 4
      bar(cutoffUtcMs + 1000, 5900, 5800), // after cutoff — ignored
    ];

    const res = computePostExitExcursion(
      {
        direction: 'short',
        closedAtMs,
        cutoffUtcMs,
        lastExitPrice: 5900,
        lastExitQty: 1,
        stopPrice: 5910,
      },
      bars,
      50,
    );

    expect(res.postExitMfePoints).toBe(10);
    expect(res.postExitMaePoints).toBe(4);
    expect(res.postExitStoppedOut).toBe(false);
    expect(res.postExitStoppedAtUtcMs).toBeNull();
  });

  it('returns 0 and stoppedOut=true immediately when trade exited via stop-out', () => {
    const res = computePostExitExcursion(
      {
        direction: 'long',
        closedAtMs,
        cutoffUtcMs,
        lastExitPrice: 5895,
        lastExitQty: 1,
        stopPrice: 5895,
        exitedViaStop: true,
      },
      [bar(closedAtMs + 1000, 5950, 5900)],
      50,
    );

    expect(res.postExitMfePoints).toBe(0);
    expect(res.postExitStoppedOut).toBe(true);
  });

  it('returns nulls when no post-exit bars are available', () => {
    const res = computePostExitExcursion(
      {
        direction: 'long',
        closedAtMs,
        cutoffUtcMs,
        lastExitPrice: 5910,
        lastExitQty: 1,
        stopPrice: 5900,
      },
      [],
      50,
    );
    expect(res.postExitMfePoints).toBeNull();
    expect(res.barsConsidered).toBe(0);
  });
});
