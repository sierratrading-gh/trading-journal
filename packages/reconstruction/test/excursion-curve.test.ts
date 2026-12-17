import { describe, it, expect } from 'vitest';
import { reconstructTrades } from '../src/engine';
import { computeExcursionCurve } from '../src/excursion';
import { ex, bar } from './fixtures';

describe('computeExcursionCurve', () => {
  it('snapshots running MFE/MAE at each reached holding horizon (long)', () => {
    // Entry at t0, exit at t305 → hold spans 305s.
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 305 }),
    ])[0]!;
    const bars = [
      bar(0, 5400, 5402, 5399, 5401), //  +60: fav +2, adv -1
      bar(30, 5401, 5405, 5398, 5404), //  +60: fav +5, adv -2  (peak within 60s)
      bar(90, 5404, 5408, 5397, 5407), // +120: fav +8, adv -3
      bar(200, 5407, 5404, 5395, 5400), // +300: fav +4, adv -5 (deepest MAE)
      bar(300, 5400, 5412, 5410, 5411), // +300: fav +12, no new adverse
    ];

    const curve = computeExcursionCurve(trade, bars, [60, 120, 300, 600]);
    expect(curve).toEqual([
      { horizonSec: 60, mfePoints: 5, maePoints: 2 },
      { horizonSec: 120, mfePoints: 8, maePoints: 3 },
      { horizonSec: 300, mfePoints: 12, maePoints: 5 },
      // 600s never reached (hold maxed at 300s) → omitted.
    ]);
  });

  it('flips favorable/adverse extremes for a short trade', () => {
    const trade = reconstructTrades([
      ex({ side: 'sell', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'buy', qty: 1, price: 5396, at: 200 }),
    ])[0]!;
    const bars = [
      bar(0, 5400, 5403, 5395, 5398), // short: fav = 5400-5395 = +5; adv = 5403-5400 = -3
      bar(90, 5398, 5399, 5390, 5392), // fav = 5400-5390 = +10
    ];
    const curve = computeExcursionCurve(trade, bars, [60, 120]);
    expect(curve).toEqual([
      { horizonSec: 60, mfePoints: 5, maePoints: 3 },
      { horizonSec: 120, mfePoints: 10, maePoints: 3 },
    ]);
  });

  it('scales by position size', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 2, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 2, price: 5405, at: 120 }),
    ])[0]!;
    const bars = [bar(0, 5400, 5410, 5398, 5405), bar(30, 5405, 5406, 5399, 5405)];
    const curve = computeExcursionCurve(trade, bars, [60]);
    expect(curve).toEqual([{ horizonSec: 60, mfePoints: 20, maePoints: 4 }]); // 2 × (5410-5400), 2 × (5400-5398)
  });

  it('returns [] when there is no market data', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 60 }),
    ])[0]!;
    expect(computeExcursionCurve(trade, [], [60, 120])).toEqual([]);
  });

  it('omits horizons the hold never reached', () => {
    // Hold spans only 50s; every horizon of 60s+ is dropped.
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 50 }),
    ])[0]!;
    const bars = [bar(0, 5400, 5403, 5400, 5402), bar(40, 5402, 5407, 5401, 5406)];
    const curve = computeExcursionCurve(trade, bars, [60, 120, 300]);
    expect(curve).toEqual([]); // holdDuration 50s < smallest horizon
  });

  it('ignores padding bars before entry', () => {
    const trade = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 100 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 300 }),
    ])[0]!;
    const bars = [
      bar(0, 5400, 5500, 5300, 5400), // before entry — must be ignored
      bar(140, 5401, 5406, 5399, 5405), // +40s into the hold
    ];
    const curve = computeExcursionCurve(trade, bars, [60]);
    expect(curve).toEqual([{ horizonSec: 60, mfePoints: 6, maePoints: 1 }]);
  });
});
