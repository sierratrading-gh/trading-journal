import { describe, it, expect } from 'vitest';
import { reconstructTrades } from '../src/engine';
import { computeExcursion } from '../src/excursion';
import { ex, bar } from './fixtures';

describe('computeExcursion', () => {
  it('measures MFE/MAE for a long trade against 1s bars', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 3 }),
    ])[0]!;

    const bars = [
      bar(0, 5400, 5402, 5399, 5401),
      bar(1, 5401, 5408, 5400, 5407), // favorable extreme: high 5408 -> +8
      bar(2, 5407, 5406, 5398, 5405), // adverse extreme: low 5398 -> -2
    ];

    const r = computeExcursion(trade, bars, 50);
    expect(r.barsConsidered).toBe(3);
    expect(r.mfePoints).toBe(8); // 5408 - 5400
    expect(r.maePoints).toBe(2); // 5400 - 5398
    expect(r.mfeUsd).toBe(400); // 8 * 50
    expect(r.maeUsd).toBe(100); // 2 * 50
    expect(r.mfeEfficiency).toBe(0.625); // captured 5 / available 8
  });

  it('flips favorable/adverse extremes for a short trade', () => {
    const trade = reconstructTrades([
      ex({ side: 'sell', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'buy', qty: 1, price: 5396, at: 2 }),
    ])[0]!;

    const bars = [
      bar(0, 5400, 5403, 5395, 5398), // short: favorable = low 5395 -> +5; adverse = high 5403 -> -3
      bar(1, 5398, 5399, 5397, 5396),
    ];

    const r = computeExcursion(trade, bars, 50);
    expect(r.mfePoints).toBe(5); // 5400 - 5395
    expect(r.maePoints).toBe(3); // 5403 - 5400
    expect(r.mfeUsd).toBe(250);
    expect(r.maeUsd).toBe(150);
  });

  it('scales excursion by position size (mark-to-market)', () => {
    // 2-lot long: favorable point-contracts double.
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 2, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 2, price: 5405, at: 2 }),
    ])[0]!;
    const bars = [bar(0, 5400, 5410, 5398, 5405), bar(1, 5405, 5406, 5399, 5405)];
    const r = computeExcursion(trade, bars, 50);
    expect(r.mfePoints).toBe(20); // 2 * (5410 - 5400)
    expect(r.maePoints).toBe(4); // 2 * (5400 - 5398)
    expect(r.mfeUsd).toBe(1000);
  });

  it('ignores bars outside the hold window', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 10 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 13 }),
    ])[0]!;
    const bars = [
      bar(0, 5400, 5500, 5300, 5400), // before open — must be ignored
      bar(11, 5401, 5406, 5400, 5405),
      bar(20, 5405, 5600, 5200, 5405), // after close — must be ignored
    ];
    const r = computeExcursion(trade, bars, 50);
    expect(r.barsConsidered).toBe(1);
    expect(r.mfePoints).toBe(6); // only the in-window bar (5406 - 5400)
  });

  it('returns zeros and null efficiency when no market data is available', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 3 }),
    ])[0]!;
    const r = computeExcursion(trade, [], 50);
    expect(r).toEqual({
      mfePoints: 0,
      maePoints: 0,
      mfeUsd: 0,
      maeUsd: 0,
      mfeEfficiency: null,
      bestExitPoints: null,
      bestExitUsd: null,
      barsConsidered: 0,
    });
  });

  it('uses the running average across a scale-in for excursion', () => {
    // After scaling in, avgPrice rises; the later segment measures against it.
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'buy', qty: 1, price: 5410, at: 2 }), // avg becomes 5405, position 2
      ex({ side: 'sell', qty: 2, price: 5420, at: 4 }),
    ])[0]!;
    // Segment 1 [t0,t2): pos 1 @5400. Segment 2 [t2,t4): pos 2 @5405.
    const bars = [
      bar(0, 5400, 5402, 5399, 5401), // seg1: fav 1*(5402-5400)=2
      bar(2, 5410, 5415, 5404, 5414), // seg2: fav 2*(5415-5405)=20 ; adv 2*(5404-5405)=-2
      bar(3, 5414, 5416, 5408, 5415), // seg2: fav 2*(5416-5405)=22  <- MFE
    ];
    const r = computeExcursion(trade, bars, 50);
    expect(r.mfePoints).toBe(22);
    expect(r.maePoints).toBe(2);
  });

  describe('risk-constrained best exit (§4.1)', () => {
    // Reused long fixture: peaks at +8 (bar1 high 5408), then bar2 low 5398 retraces the
    // full peak→trough of 10 point-contracts. MAE = 2pt → default trail cap = 2.
    const longTrade = () =>
      reconstructTrades([
        ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
        ex({ side: 'sell', qty: 1, price: 5405, at: 3 }),
      ])[0]!;
    const longBars = [
      bar(0, 5400, 5402, 5399, 5401),
      bar(1, 5401, 5408, 5400, 5407),
      bar(2, 5407, 5406, 5398, 5405),
    ];

    it('locks the peak minus the MAE-width trail when the trade fully retraces', () => {
      const r = computeExcursion(longTrade(), longBars, 50);
      // Peak +8, retrace (10) exceeds the cap (MAE = 2) → best exit = 8 − 2 = 6.
      expect(r.bestExitPoints).toBe(6);
      expect(r.bestExitUsd).toBe(300); // beats the realized +5 (+250): a +$50 uplift
    });

    it('widens the trail to the initial risk when it exceeds the MAE', () => {
      // cap = max(MAE 2, risk 8) = 8 → best exit = peak 8 − 8 = 0.
      const r = computeExcursion(longTrade(), longBars, 50, 400);
      expect(r.bestExitPoints).toBe(0);
      expect(r.bestExitUsd).toBe(0);
    });

    it('rides to the MFE peak when the retrace never exceeds the trail', () => {
      // Monotone-ish climb: adverse never goes negative (MAE 0), so pass an explicit risk
      // to have a trail. Deepest retrace stays within it → best exit = MFE.
      const trade = reconstructTrades([
        ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
        ex({ side: 'sell', qty: 1, price: 5405, at: 3 }),
      ])[0]!;
      const bars = [
        bar(0, 5400, 5403, 5400, 5402),
        bar(1, 5402, 5408, 5406, 5407),
        bar(2, 5407, 5410, 5407, 5409),
      ];
      const r = computeExcursion(trade, bars, 50, 100); // risk = 2pt trail
      expect(r.maePoints).toBe(0);
      expect(r.bestExitPoints).toBe(10); // = MFE (5410 − 5400)
      expect(r.bestExitUsd).toBe(500);
    });

    it('is null when there is no cap to trail by (no adverse move, no attributed risk)', () => {
      const trade = reconstructTrades([
        ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
        ex({ side: 'sell', qty: 1, price: 5405, at: 3 }),
      ])[0]!;
      const bars = [bar(0, 5400, 5405, 5400, 5405), bar(1, 5405, 5406, 5405, 5406)];
      const r = computeExcursion(trade, bars, 50); // MAE 0, risk null
      expect(r.bestExitPoints).toBeNull();
      expect(r.bestExitUsd).toBeNull();
    });
  });
});
