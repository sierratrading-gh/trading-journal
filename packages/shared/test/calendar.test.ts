import { describe, it, expect } from 'vitest';
import {
  computeCalendarDay,
  computeMaxOpenPnl,
  dayBoundsUtc,
  monthGridDates,
  type AccountPeakTradeInput,
  type CalendarDayTradeInput,
} from '../src/calendar';

const ET = 'America/New_York';

/** Build a trade input with sane defaults; override what a case cares about. */
function trade(pnl: number, closedAtSec: number, over: Partial<CalendarDayTradeInput> = {}): CalendarDayTradeInput {
  return { pnl, grossPnl: pnl, qty: 1, commission: 0, fees: 0, closedAtSec, ...over };
}

describe('dayBoundsUtc', () => {
  it('winter (EST, UTC-5): a day is 05:00Z → next 05:00Z', () => {
    const b = dayBoundsUtc('2026-01-15', ET);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-01-15T05:00:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-01-16T05:00:00.000Z');
  });

  it('summer (EDT, UTC-4): a day is 04:00Z → next 04:00Z', () => {
    const b = dayBoundsUtc('2026-07-15', ET);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-07-15T04:00:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-07-16T04:00:00.000Z');
  });

  it('spring-forward day is only 23h long (EST start → EDT end)', () => {
    const b = dayBoundsUtc('2026-03-08', ET);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect((b.toMs - b.fromMs) / 3_600_000).toBe(23);
  });

  it('fall-back day is 25h long (EDT start → EST end)', () => {
    const b = dayBoundsUtc('2026-11-01', ET);
    expect((b.toMs - b.fromMs) / 3_600_000).toBe(25);
  });

  it('is half-open: a day ends exactly where the next begins', () => {
    expect(dayBoundsUtc('2026-06-06', ET).toMs).toBe(dayBoundsUtc('2026-06-07', ET).fromMs);
  });
});

describe('monthGridDates', () => {
  it('pads to whole weeks starting Sunday by default', () => {
    const g = monthGridDates('2026-05'); // May 2026 (1st = Friday, 31st = Sunday)
    expect(g.length % 7).toBe(0);
    expect(new Date(`${g[0]}T00:00:00Z`).getUTCDay()).toBe(0); // first cell is a Sunday
    expect(g).toContain('2026-05-01');
    expect(g).toContain('2026-05-31');
    expect(g[0] <= '2026-05-01').toBe(true);
    expect(g[g.length - 1] >= '2026-05-31').toBe(true);
  });

  it('honors a Monday week start', () => {
    const g = monthGridDates('2026-05', 1);
    expect(g.length % 7).toBe(0);
    expect(new Date(`${g[0]}T00:00:00Z`).getUTCDay()).toBe(1); // first cell is a Monday
  });

  it('covers every day of the month and never pads more than a partial week', () => {
    const g = monthGridDates('2026-02'); // 28 days
    for (let d = 1; d <= 28; d += 1) expect(g).toContain(`2026-02-${String(d).padStart(2, '0')}`);
    expect(g.length).toBeLessThanOrEqual(42);
    expect(g.length).toBeGreaterThanOrEqual(28);
  });
});

describe('computeCalendarDay', () => {
  it('returns zeros and a null profit factor for an empty day', () => {
    const { stats, curve } = computeCalendarDay([]);
    expect(curve).toEqual([]);
    expect(stats.tradeCount).toBe(0);
    expect(stats.netPnl).toBe(0);
    expect(stats.maxRunUp).toBe(0);
    expect(stats.maxRunDown).toBe(0);
    expect(stats.profitFactor).toBeNull();
    expect(stats.winRate).toBe(0);
    expect(stats.maxTradePnl).toBeNull();
    expect(stats.minTradePnl).toBeNull();
    expect(stats.currentStreak).toBe(0);
    expect(stats.avgMfeUsd).toBeNull();
  });

  it('monotonic up: run-up is the total, run-down is zero, no profit factor', () => {
    const { stats, curve } = computeCalendarDay([trade(100, 1), trade(50, 2)]);
    expect(stats.netPnl).toBe(150);
    expect(stats.wins).toBe(2);
    expect(stats.maxRunUp).toBe(150);
    expect(stats.maxRunDown).toBe(0);
    expect(stats.profitFactor).toBeNull(); // no losses
    expect(stats.expectancy).toBe(75);
    expect(stats.maxTradePnl).toBe(100);
    expect(stats.minTradePnl).toBe(50);
    expect(stats.currentStreak).toBe(2);
    expect(curve.map((p) => p.cumulativePnl)).toEqual([100, 150]);
  });

  it('monotonic down: run-up is zero, run-down is the total loss', () => {
    const { stats } = computeCalendarDay([trade(-40, 1), trade(-60, 2)]);
    expect(stats.netPnl).toBe(-100);
    expect(stats.losses).toBe(2);
    expect(stats.maxRunUp).toBe(0);
    expect(stats.maxRunDown).toBe(100);
    expect(stats.grossLoss).toBe(100);
    expect(stats.largestLoss).toBe(-60);
    expect(stats.expectancy).toBe(-50);
    expect(stats.maxTradePnl).toBe(-40);
    expect(stats.minTradePnl).toBe(-60);
    expect(stats.currentStreak).toBe(-2);
  });

  it('up-then-down: captures both the peak and the give-back', () => {
    const { stats } = computeCalendarDay([trade(100, 1), trade(-30, 2)]);
    expect(stats.maxRunUp).toBe(100);
    expect(stats.maxRunDown).toBe(30);
    expect(stats.profitFactor).toBeCloseTo(100 / 30, 6);
    expect(stats.winRate).toBe(0.5);
    expect(stats.expectancy).toBe(35);
    expect(stats.maxTradePnl).toBe(100);
    expect(stats.minTradePnl).toBe(-30);
    expect(stats.currentStreak).toBe(-1);
  });

  it('down-then-up: run-down precedes the recovery', () => {
    const { stats } = computeCalendarDay([trade(-50, 1), trade(80, 2)]);
    expect(stats.netPnl).toBe(30);
    expect(stats.maxRunUp).toBe(30);
    expect(stats.maxRunDown).toBe(50);
    expect(stats.profitFactor).toBeCloseTo(80 / 50, 6);
  });

  it('orders the curve by close time regardless of input order', () => {
    const { curve } = computeCalendarDay([trade(80, 200), trade(-50, 100)]);
    expect(curve.map((p) => p.time)).toEqual([100, 200]);
    expect(curve.map((p) => p.cumulativePnl)).toEqual([-50, 30]);
  });

  it('collapses trades closing in the same second into one curve point (last cumulative value)', () => {
    const { curve, stats } = computeCalendarDay([trade(100, 100), trade(-30, 100), trade(10, 200)]);
    expect(curve.map((p) => p.time)).toEqual([100, 200]);
    expect(curve.map((p) => p.cumulativePnl)).toEqual([70, 80]);
    expect(stats.tradeCount).toBe(3);
    expect(stats.netPnl).toBe(80);
  });

  it('sums fees/commission/volume and uses net P/L for win/loss', () => {
    const { stats } = computeCalendarDay([
      trade(20, 1, { grossPnl: 25, commission: 4, fees: 1, qty: 2 }),
      trade(-5, 2, { grossPnl: -2, commission: 2, fees: 1, qty: 3 }),
    ]);
    expect(stats.totalVolume).toBe(5);
    expect(stats.totalCommission).toBe(6);
    expect(stats.totalFees).toBe(2);
    expect(stats.grossPnl).toBe(23);
    expect(stats.netPnl).toBe(15);
    expect(stats.wins).toBe(1);
    expect(stats.losses).toBe(1);
  });

  it('takes the excursion extremes over the trades that carry them', () => {
    const { stats } = computeCalendarDay([
      trade(10, 1, { mfeUsd: 120, maeUsd: 40 }),
      trade(-5, 2, { mfeUsd: 30, maeUsd: 260 }),
    ]);
    expect(stats.maxMfeUsd).toBe(120);
    expect(stats.avgMfeUsd).toBe(75);
    expect(stats.maxMaeUsd).toBe(260);
    expect(stats.excursionTrades).toBe(2);
  });

  it('excludes trades without excursion data rather than counting them as zero', () => {
    const { stats } = computeCalendarDay([
      trade(10, 1, { mfeUsd: 120, maeUsd: 40 }),
      // No market data for this one — it must not drag the extremes or mean toward 0.
      trade(-80, 2),
    ]);
    expect(stats.maxMfeUsd).toBe(120);
    expect(stats.avgMfeUsd).toBe(120);
    expect(stats.maxMaeUsd).toBe(40);
    expect(stats.excursionTrades).toBe(1);
    expect(stats.tradeCount).toBe(2);
  });

  it('reports null extremes when no trade carried excursion data', () => {
    const { stats } = computeCalendarDay([trade(10, 1), trade(-5, 2)]);
    expect(stats.maxMfeUsd).toBeNull();
    expect(stats.avgMfeUsd).toBeNull();
    expect(stats.maxMaeUsd).toBeNull();
    expect(stats.excursionTrades).toBe(0);
  });

  it('tracks currentStreak in close order and resets it on a scratch', () => {
    // Out-of-order input: closes chronologically as -50, +40, +80 → 2W streak.
    expect(
      computeCalendarDay([trade(80, 300), trade(-50, 100), trade(40, 200)]).stats.currentStreak,
    ).toBe(2);
    // Ending on a scratch clears the streak; a win after a scratch starts at 1.
    expect(computeCalendarDay([trade(50, 1), trade(0, 2)]).stats.currentStreak).toBe(0);
    expect(computeCalendarDay([trade(50, 1), trade(0, 2), trade(30, 3)]).stats.currentStreak).toBe(1);
  });

  it('sums R over the trades that have a risk denominator', () => {
    const { stats } = computeCalendarDay([
      trade(100, 1, { rMultiple: 2 }),
      trade(-50, 2, { rMultiple: -1 }),
    ]);
    expect(stats.netR).toBe(1);
    expect(stats.ratedTrades).toBe(2);
  });

  it('weights the day R by size, so big losses outweigh small wins', () => {
    const { stats } = computeCalendarDay([
      // Four 1-lot winners at +1R each, against one 6-lot loser at -1R.
      trade(20, 1, { rMultiple: 1 }),
      trade(20, 2, { rMultiple: 1 }),
      trade(20, 3, { rMultiple: 1 }),
      trade(20, 4, { rMultiple: 1 }),
      trade(-120, 5, { qty: 6, rMultiple: -1 }),
    ]);
    // Unweighted this sums to +3R on a red day — the inversion the weighting exists to kill.
    expect(stats.netPnl).toBe(-40);
    expect(stats.netR).toBe(-2);
  });

  it('excludes unattributed trades from the R total rather than counting them as 0R', () => {
    const { stats } = computeCalendarDay([trade(100, 1, { rMultiple: 2 }), trade(-50, 2)]);
    expect(stats.netR).toBe(2);
    expect(stats.ratedTrades).toBe(1);
    expect(stats.tradeCount).toBe(2);
  });

  it('counts how much of the day R rests on a modelled denominator', () => {
    const { stats } = computeCalendarDay([
      trade(100, 1, { rMultiple: 2 }),
      trade(-50, 2, { rMultiple: -1, riskEstimated: true }),
    ]);
    expect(stats.netR).toBe(1);
    expect(stats.ratedTrades).toBe(2);
    expect(stats.estimatedTrades).toBe(1);
  });

  it('reports a null R total when no trade carried attributed risk', () => {
    const { stats } = computeCalendarDay([trade(10, 1), trade(-5, 2)]);
    expect(stats.netR).toBeNull();
    expect(stats.ratedTrades).toBe(0);
  });

  it('rounds money to whole cents (no float noise)', () => {
    const { stats } = computeCalendarDay([trade(0.1, 1), trade(0.2, 2)]);
    expect(stats.netPnl).toBe(0.3);
  });
});

describe('computeMaxOpenPnl', () => {
  /** A trade that ran to `mfe` while open and was closed for `pnl` (no commissions). */
  function run(pnl: number, mfe: number | null, closedAtSec: number): AccountPeakTradeInput {
    return { pnl, grossPnl: pnl, mfeUsd: mfe, closedAtSec };
  }

  it('is 0 for a day with no trades', () => {
    expect(computeMaxOpenPnl([])).toEqual({ maxOpenPnl: 0, excursionTrades: 0, tradeCount: 0 });
  });

  it('takes the peak a single trade reached, not what it closed for', () => {
    expect(computeMaxOpenPnl([run(180, 200, 100)]).maxOpenPnl).toBe(200);
  });

  it('stacks the next trade’s peak on what the previous one actually banked', () => {
    // +200 peak / +180 closed, then +50 peak / +30 closed → the day touched 180 + 50.
    const day = [run(180, 200, 100), run(30, 50, 200)];
    expect(computeMaxOpenPnl(day).maxOpenPnl).toBe(230);
  });

  it('keeps the earlier peak when the rest of the day never beats it', () => {
    // 200, then a loser: 180 − 100 = 80 at the close, and its own peak only reached 190.
    const day = [run(180, 200, 100), run(-100, 10, 200)];
    expect(computeMaxOpenPnl(day).maxOpenPnl).toBe(200);
  });

  it('walks trades in close order regardless of input order', () => {
    const day = [run(30, 50, 200), run(180, 200, 100)];
    expect(computeMaxOpenPnl(day).maxOpenPnl).toBe(230);
  });

  it('never goes below zero — a day that only ever lost peaked flat', () => {
    expect(computeMaxOpenPnl([run(-100, 0, 100), run(-50, 0, 200)]).maxOpenPnl).toBe(0);
  });

  it('charges each trade’s commissions against its own peak', () => {
    // Gross MFE 200 on a trade that paid 4.40 in commissions: the balance only ever saw 195.60.
    const t: AccountPeakTradeInput = { pnl: 175.6, grossPnl: 180, mfeUsd: 200, closedAtSec: 100 };
    expect(computeMaxOpenPnl([t]).maxOpenPnl).toBe(195.6);
  });

  it('falls back to the realized P/L for a trade with no market data, and reports coverage', () => {
    const day = [run(180, null, 100), run(30, 50, 200)];
    const peak = computeMaxOpenPnl(day);
    // The first trade's real peak is unknown, so the day is only known to have reached 180 + 50.
    expect(peak).toEqual({ maxOpenPnl: 230, excursionTrades: 1, tradeCount: 2 });
  });

  it('never dips under the realized curve when MFE is coarser than the fill', () => {
    // 1s bars can miss the tick the exit got: MFE below the realized result must not win.
    expect(computeMaxOpenPnl([run(180, 150, 100)]).maxOpenPnl).toBe(180);
  });

  it('is at least the day’s realized total whenever that total is positive', () => {
    const day = [run(180, 200, 100), run(30, 50, 200)];
    const realized = day.reduce((s, t) => s + t.pnl, 0);
    expect(computeMaxOpenPnl(day).maxOpenPnl).toBeGreaterThanOrEqual(realized);
  });
});
