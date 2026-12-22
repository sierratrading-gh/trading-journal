import { describe, it, expect } from 'vitest';
import {
  summarize,
  equityCurve,
  groupBy,
  pnlHistogram,
  rHistogram,
  durationBucketKey,
  maeStopAnalysis,
  sequenceWhatIf,
  monteCarloDecisions,
  playbookRuleEdge,
  PLAYBOOK_EDGE_MIN_SIDE,
  eRatioCurves,
  E_RATIO_MIN_SAMPLE,
  cusumEdgeDecay,
  EDGE_DECAY_MIN_DECISIONS,
  computeRollingTrends,
  type AnalyticsTradeInput,
  type MaeSampleInput,
  type SequenceEntry,
  type RuleEdgeInput,
  type ERatioInput,
  type EdgeDecayInput,
} from '../src/analytics';

/** Build a trade input with sane defaults; override what a case cares about. */
function trade(pnl: number, closedAtSec: number, over: Partial<AnalyticsTradeInput> = {}): AnalyticsTradeInput {
  return {
    pnl,
    grossPnl: pnl,
    qty: 1,
    commission: 0,
    fees: 0,
    durationSec: null,
    closedAtSec,
    mfeUsd: null,
    maeUsd: null,
    mfeEfficiency: null,
    initialRiskUsd: null,
    riskSource: null,
    bestExitUsd: null,
    ...over,
  };
}

describe('summarize', () => {
  it('returns a clean zero block with null ratios for empty input', () => {
    const s = summarize([]);
    expect(s.tradeCount).toBe(0);
    expect(s.netPnl).toBe(0);
    expect(s.winRate).toBe(0);
    expect(s.maxRunUp).toBe(0);
    expect(s.maxRunDown).toBe(0);
    expect(s.profitFactor).toBeNull();
    expect(s.payoffRatio).toBeNull();
    expect(s.avgDurationSec).toBeNull();
    expect(s.avgMfeUsd).toBeNull();
    expect(s.avgMaeUsd).toBeNull();
    expect(s.avgMfeEfficiency).toBeNull();
    expect(s.maxWinStreak).toBe(0);
    expect(s.maxLossStreak).toBe(0);
  });

  it('monotonic up: run-up is the total, run-down is zero, no profit factor', () => {
    const s = summarize([trade(100, 1), trade(50, 2)]);
    expect(s.netPnl).toBe(150);
    expect(s.wins).toBe(2);
    expect(s.winRate).toBe(1);
    expect(s.maxRunUp).toBe(150);
    expect(s.maxRunDown).toBe(0);
    expect(s.profitFactor).toBeNull();
    expect(s.payoffRatio).toBeNull(); // no losses
    expect(s.maxWinStreak).toBe(2);
  });

  it('monotonic down: run-down is the total loss, win rate is zero', () => {
    const s = summarize([trade(-40, 1), trade(-60, 2)]);
    expect(s.netPnl).toBe(-100);
    expect(s.losses).toBe(2);
    expect(s.winRate).toBe(0);
    expect(s.maxRunUp).toBe(0);
    expect(s.maxRunDown).toBe(100);
    expect(s.grossLoss).toBe(100);
    expect(s.largestLoss).toBe(-60);
    expect(s.maxLossStreak).toBe(2);
  });

  it('up-then-down: captures the peak, the give-back, payoff and profit factor', () => {
    const s = summarize([trade(100, 1), trade(-30, 2)]);
    expect(s.maxRunUp).toBe(100);
    expect(s.maxRunDown).toBe(30);
    expect(s.winRate).toBe(0.5);
    expect(s.profitFactor).toBeCloseTo(100 / 30, 6);
    expect(s.payoffRatio).toBeCloseTo(100 / 30, 6); // avgWin 100 / |avgLoss| 30
  });

  it('win rate excludes scratches (decided = wins + losses)', () => {
    const s = summarize([trade(10, 1), trade(0, 2), trade(-5, 3)]);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.scratches).toBe(1);
    expect(s.tradeCount).toBe(3);
    expect(s.winRate).toBe(0.5); // 1 / (1 + 1), scratch ignored
    expect(s.expectancy).toBe(1.67); // round2(5 / 3)
  });

  it('streaks: a scratch resets both win and loss runs', () => {
    expect(summarize([trade(5, 1), trade(5, 2), trade(0, 3), trade(5, 4)]).maxWinStreak).toBe(2);
    const s = summarize([trade(-1, 1), trade(-1, 2), trade(-1, 3), trade(2, 4), trade(-1, 5)]);
    expect(s.maxLossStreak).toBe(3);
    expect(s.maxWinStreak).toBe(1);
  });

  it('sums fees/commission/volume, averages win/loss, uses net P/L for win/loss', () => {
    const s = summarize([
      trade(20, 1, { grossPnl: 25, commission: 4, fees: 1, qty: 2 }),
      trade(-5, 2, { grossPnl: -2, commission: 2, fees: 1, qty: 3 }),
    ]);
    expect(s.totalVolume).toBe(5);
    expect(s.totalCommission).toBe(6);
    expect(s.totalFees).toBe(2);
    expect(s.grossPnl).toBe(23);
    expect(s.netPnl).toBe(15);
    expect(s.wins).toBe(1);
    expect(s.losses).toBe(1);
    expect(s.avgWin).toBe(20);
    expect(s.avgLoss).toBe(-5);
    expect(s.payoffRatio).toBeCloseTo(4, 6);
  });

  it('averages duration and MFE/MAE/efficiency over non-null values only', () => {
    const s = summarize([
      trade(1, 1, { durationSec: 100, mfeUsd: 100, maeUsd: -50, mfeEfficiency: 0.5 }),
      trade(1, 2), // all null — excluded from the means
      trade(1, 3, { durationSec: 200, mfeUsd: 200, maeUsd: -150, mfeEfficiency: 0.75 }),
    ]);
    expect(s.avgDurationSec).toBe(150);
    expect(s.avgMfeUsd).toBe(150);
    expect(s.avgMaeUsd).toBe(-100);
    expect(s.avgMfeEfficiency).toBeCloseTo(0.625, 6);
  });

  it('computes exit-quality stats over trades with market data only (§4.1)', () => {
    const s = summarize([
      trade(60, 1, { mfeUsd: 100, maeUsd: 40, bestExitUsd: 90 }), // give-back 40, heat 0.4, uplift +30
      trade(20, 2, { mfeUsd: 200, maeUsd: 50, bestExitUsd: 180 }), // give-back 180, heat 0.25, uplift +160
      trade(500, 3), // no market data — excluded from all three
    ]);
    expect(s.avgGiveBackUsd).toBe(110); // (40 + 180) / 2
    expect(s.avgHeatRatio).toBeCloseTo(0.325, 6); // (0.4 + 0.25) / 2
    expect(s.bestExitUpliftUsd).toBe(190); // total: 30 + 160
  });

  it('excludes zero-MFE trades from heat ratio but keeps them in give-back', () => {
    const s = summarize([trade(-30, 1, { mfeUsd: 0, maeUsd: 60, bestExitUsd: 0 })]);
    expect(s.avgHeatRatio).toBeNull(); // no favorable move to divide by
    expect(s.avgGiveBackUsd).toBe(30); // ideal scratch (0) beats the −30 loss
    expect(s.bestExitUpliftUsd).toBe(30); // best-exit 0 vs realized −30
  });

  it('leaves exit-quality stats null when no trade has market data', () => {
    const s = summarize([trade(10, 1), trade(-5, 2)]);
    expect(s.avgGiveBackUsd).toBeNull();
    expect(s.avgHeatRatio).toBeNull();
    expect(s.bestExitUpliftUsd).toBeNull();
  });

  it('rounds money to whole cents (no float noise)', () => {
    expect(summarize([trade(0.1, 1), trade(0.2, 2)]).netPnl).toBe(0.3);
  });
});

describe('summarize — R-multiple stats (quietly partial)', () => {
  it('computes avgR / win-loss R over ONLY the trades with attributed risk', () => {
    const s = summarize([
      trade(100, 1, { initialRiskUsd: 100 }), // +1R
      trade(-50, 2, { initialRiskUsd: 100 }), // −0.5R
      trade(75, 3, { initialRiskUsd: 50 }), // +1.5R
      trade(500, 4), // no attributable risk — excluded from R stats, not an error
    ]);
    expect(s.rCount).toBe(3);
    expect(s.rCoverage).toBeCloseTo(0.75, 9);
    expect(s.avgR).toBeCloseTo((1 - 0.5 + 1.5) / 3, 2);
    expect(s.avgWinR).toBeCloseTo(1.25, 9);
    expect(s.avgLossR).toBeCloseTo(-0.5, 9);
  });

  it('yields null R stats (zero count) when nothing carries risk', () => {
    const s = summarize([trade(10, 1), trade(-5, 2)]);
    expect(s.rCount).toBe(0);
    expect(s.rCoverage).toBe(0);
    expect(s.avgR).toBeNull();
    expect(s.avgWinR).toBeNull();
    expect(s.avgLossR).toBeNull();
  });

  it('ignores non-positive risk denominators', () => {
    const s = summarize([trade(10, 1, { initialRiskUsd: 0 })]);
    expect(s.rCount).toBe(0);
  });
});

describe('rHistogram', () => {
  it('bins R values of covered trades only, with summed R per bucket', () => {
    const buckets = rHistogram([
      trade(100, 1, { initialRiskUsd: 100 }), // +1R
      trade(-100, 2, { initialRiskUsd: 100 }), // −1R
      trade(999, 3), // uncovered — excluded
    ]);
    expect(buckets.length).toBeGreaterThan(0);
    const total = buckets.reduce((s, b) => s + b.count, 0);
    expect(total).toBe(2);
    expect(buckets.reduce((s, b) => s + b.netPnl, 0)).toBeCloseTo(0, 9);
  });

  it('returns [] when no trade carries risk', () => {
    expect(rHistogram([trade(10, 1)])).toEqual([]);
  });
});

describe('equityCurve', () => {
  it('orders by close time and tracks the underwater drawdown', () => {
    const c = equityCurve([trade(80, 200), trade(-50, 100)]);
    expect(c.map((p) => p.time)).toEqual([100, 200]);
    expect(c.map((p) => p.cumulativePnl)).toEqual([-50, 30]);
    expect(c.map((p) => p.drawdown)).toEqual([50, 0]);
  });

  it('folds same-second closes into one point (LWC needs unique times)', () => {
    const c = equityCurve([trade(10, 100), trade(20, 100), trade(5, 101)]);
    expect(c.map((p) => p.time)).toEqual([100, 101]);
    expect(c.map((p) => p.cumulativePnl)).toEqual([30, 35]);
  });

  it('empty input → []', () => {
    expect(equityCurve([])).toEqual([]);
  });
});

describe('groupBy', () => {
  it('partitions single-valued keys and summarizes each group', () => {
    const groups = groupBy([trade(10, 1), trade(-5, 2), trade(20, 3)], (t) => (t.pnl >= 0 ? 'win' : 'loss'));
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g.stats]));
    expect(byKey.win!.tradeCount).toBe(2);
    expect(byKey.loss!.tradeCount).toBe(1);
  });

  it('list-valued keys count a trade in every matching group', () => {
    const groups = groupBy([trade(10, 1), trade(-5, 2)], (t) => (t.pnl > 0 ? ['a', 'b'] : ['b']));
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g.stats]));
    expect(byKey.a!.tradeCount).toBe(1); // winner only
    expect(byKey.b!.tradeCount).toBe(2); // both
  });

  it('passes keys through the label function and handles empty input', () => {
    expect(groupBy([trade(1, 1)], () => 'k', (k) => `L:${k}`)[0]!.label).toBe('L:k');
    expect(groupBy([], () => 'x')).toEqual([]);
  });
});

describe('pnlHistogram', () => {
  it('empty input → []', () => {
    expect(pnlHistogram([])).toEqual([]);
  });

  it('collapses an all-equal set into a single bucket', () => {
    const h = pnlHistogram([trade(5, 1), trade(5, 2)]);
    expect(h).toHaveLength(1);
    expect(h[0]!.count).toBe(2);
    expect(h[0]!.netPnl).toBe(10);
  });

  it('pins a bucket edge to zero and counts every trade once', () => {
    const h = pnlHistogram([trade(-100, 1), trade(100, 2), trade(0, 3)], { bucketCount: 4 });
    expect(h).toHaveLength(4);
    expect(h.reduce((s, b) => s + b.count, 0)).toBe(3);
    expect(h[0]!.count).toBe(1); // -100 → first bucket
    expect(h[2]!.count).toBe(1); // 0 → bucket whose lower edge is exactly 0
    expect(h[2]!.lower).toBe(0);
    expect(h[3]!.count).toBe(1); // +100 → last bucket (clamped)
  });

  it('hugs the data range so the edge buckets are never empty', () => {
    // Losses run deep while wins are shallow: the positive side must not trail off
    // into empty bars out to +100 (the old symmetric-bound behaviour).
    const h = pnlHistogram([trade(-100, 1), trade(-60, 2), trade(20, 3), trade(5, 4)], { bucketCount: 10 });
    expect(h[0]!.count).toBeGreaterThan(0); // worst loss anchors the first bucket
    expect(h[h.length - 1]!.count).toBeGreaterThan(0); // best win anchors the last bucket
    expect(h[h.length - 1]!.upper).toBeLessThan(50); // range tracks the +20 max, not +100
    expect(h.some((b) => b.lower === 0)).toBe(true); // zero is still a bucket edge
  });

  it('bins a one-sided set tightly with no zero edge', () => {
    const h = pnlHistogram([trade(10, 1), trade(20, 2), trade(30, 3)], { bucketCount: 4 });
    expect(h[0]!.lower).toBe(10);
    expect(h[h.length - 1]!.upper).toBe(30);
    expect(h.every((b) => b.lower >= 0)).toBe(true);
  });
});

describe('durationBucketKey', () => {
  it('maps hold times to bucket keys and null to unknown', () => {
    expect(durationBucketKey(null)).toBe('unknown');
    expect(durationBucketKey(30)).toBe('lt1m');
    expect(durationBucketKey(60)).toBe('1to5m');
    expect(durationBucketKey(120)).toBe('1to5m');
    expect(durationBucketKey(1800)).toBe('30mto2h');
    expect(durationBucketKey(10_000)).toBe('gt2h');
  });
});

describe('summarize — disposition metric (§4.6)', () => {
  it('medians hold time by outcome and flags holding losers longer', () => {
    const s = summarize([
      trade(100, 1, { durationSec: 100 }),
      trade(50, 2, { durationSec: 200 }),
      trade(75, 3, { durationSec: 300 }), // winners: [100,200,300] → median 200
      trade(-40, 4, { durationSec: 400 }),
      trade(-60, 5, { durationSec: 600 }), // losers: [400,600] → median 500
    ]);
    expect(s.winnerHoldMedianSec).toBe(200);
    expect(s.loserHoldMedianSec).toBe(500);
    expect(s.dispositionRatio).toBe(2.5); // holding losers 2.5× as long as winners
  });

  it('excludes scratches and unknown durations, and nulls a missing side', () => {
    const s = summarize([
      trade(100, 1, { durationSec: 120 }),
      trade(80, 2, { durationSec: null }), // unknown hold — excluded
      trade(0, 3, { durationSec: 999 }), // scratch — neither side
    ]);
    expect(s.winnerHoldMedianSec).toBe(120);
    expect(s.loserHoldMedianSec).toBeNull();
    expect(s.dispositionRatio).toBeNull(); // no losers to compare
  });
});

describe('maeStopAnalysis (Sweeney §4.2)', () => {
  const mae = (pnl: number, maeTicks: number | null): MaeSampleInput => ({ pnl, maeTicks });

  it('derives a stop from the winners’ coverage quantile and prices both sides', () => {
    const winners = [1, 1, 2, 2, 3, 3, 4, 4, 5, 10].map((m) => mae(100, m));
    const losers = [8, 9, 10, 11, 12, 13, 14, 15, 16, 20].map((m) => mae(-50, m));
    const a = maeStopAnalysis([...winners, ...losers], { coverage: 0.9 })!;
    expect(a).not.toBeNull();
    expect(a.winnerCount).toBe(10);
    expect(a.loserCount).toBe(10);
    expect(a.suggestedStopTicks).toBe(5.5); // p90 of winners, linear-interpolated
    expect(a.winnersKept).toBeCloseTo(0.9, 9); // 9 of 10 winners dipped ≤ 5.5
    expect(a.losersCaught).toBe(1); // every loser’s heat reached ≥ 5.5
    expect(a.winner).toEqual({ p50: 3, p75: 4, p90: 5.5 });
    expect(a.loser).toEqual({ p50: 12.5, p75: 14.75, p90: 16.4 });
  });

  it('excludes trades with no MAE data and scratches from the sample', () => {
    const samples = [
      ...Array(8).fill(0).map(() => mae(100, 4)),
      mae(100, null), // no market data — excluded
      mae(0, 3), // scratch — neither winner nor loser
      ...Array(8).fill(0).map(() => mae(-50, 12)),
    ];
    const a = maeStopAnalysis(samples)!;
    expect(a.winnerCount).toBe(8);
    expect(a.loserCount).toBe(8);
  });

  it('returns null when neither side reaches the min sample', () => {
    const samples = [mae(100, 3), mae(100, 4), mae(-50, 9)];
    expect(maeStopAnalysis(samples)).toBeNull();
  });

  it('reports one side and leaves the thin side null (quietly partial)', () => {
    const samples = [
      ...Array(10).fill(0).map(() => mae(100, 4)),
      mae(-50, 12), // only one loser — below the min sample
    ];
    const a = maeStopAnalysis(samples)!;
    expect(a.winner).not.toBeNull();
    expect(a.suggestedStopTicks).toBe(4);
    expect(a.loser).toBeNull(); // too few losers for a distribution
    expect(a.losersCaught).toBeNull(); // and too few to price the stop against
  });
});

describe('sequenceWhatIf (§4.4)', () => {
  /** Build a day's worth of entries with monotonically increasing close times. */
  const day = (dayKey: string, pnls: number[]): SequenceEntry[] =>
    pnls.map((pnl, i) => ({ dayKey, closedAtSec: i, pnl }));

  it('prices stopping rules by the P/L they would have cut', () => {
    // Day 1: +100, −50, −30, −80, −20  (a losing spiral after two winners-then-losses)
    // Day 2: +300, +40                 (clean, nothing to cut)
    const entries = [
      ...day('2026-06-01', [100, -50, -30, -80, -20]),
      ...day('2026-06-02', [300, 40]),
    ];
    const a = sequenceWhatIf(entries, { minTrades: 5 })!;
    expect(a.actualPnl).toBe(260);
    expect(a.tradeCount).toBe(7);
    expect(a.dayCount).toBe(2);

    const loss2 = a.rules.find((r) => r.rule === 'consecutiveLossStop' && r.threshold === 2)!;
    expect(loss2.tradesRemoved).toBe(2); // −80 and −20 after the 2nd straight loss
    expect(loss2.daysAffected).toBe(1);
    expect(loss2.deltaUsd).toBe(100); // cutting −100 of losses improves the total by +100

    const loss3 = a.rules.find((r) => r.rule === 'consecutiveLossStop' && r.threshold === 3)!;
    expect(loss3.tradesRemoved).toBe(1); // only the −20 after the 3rd straight loss
    expect(loss3.deltaUsd).toBe(20);

    // A 4-loss streak never completes with trades left to cut → not reported.
    expect(a.rules.some((r) => r.rule === 'consecutiveLossStop' && r.threshold === 4)).toBe(false);

    const cap3 = a.rules.find((r) => r.rule === 'dailyTradeCap' && r.threshold === 3)!;
    expect(cap3.tradesRemoved).toBe(2); // day 1's 4th and 5th trades
    expect(cap3.deltaUsd).toBe(100);
    // Caps of 5 or 8 never bite (no day has that many trades).
    expect(a.rules.some((r) => r.rule === 'dailyTradeCap' && r.threshold >= 5)).toBe(false);

    // Rules are sorted best-first.
    expect(a.rules[0]!.deltaUsd).toBe(100);
    expect(a.breakevenOrdinal).toBeNull(); // no ordinal reaches the min sample here
  });

  it('derives the breakeven trade-of-day ordinal from expectancy', () => {
    // Six days of [winner, loser]: the 2nd trade of the day is reliably negative.
    const entries = Array.from({ length: 6 }, (_, d) => day(`2026-06-${10 + d}`, [100, -50])).flat();
    const a = sequenceWhatIf(entries, { minTrades: 10 })!;
    expect(a.breakevenOrdinal).toBe(2);
    const ord2 = a.ordinals.find((o) => o.ordinal === 2)!;
    expect(ord2.count).toBe(6);
    expect(ord2.meanPnl).toBe(-50);
  });

  it('returns [] rules (not null) when no rule would have fired', () => {
    const entries = Array.from({ length: 20 }, (_, d) => day(`2026-07-${(d % 28) + 1}-${d}`, [50])).flat();
    const a = sequenceWhatIf(entries)!;
    expect(a).not.toBeNull();
    expect(a.rules).toEqual([]);
    expect(a.breakevenOrdinal).toBeNull();
  });

  it('returns null below the minimum sample', () => {
    expect(sequenceWhatIf(day('2026-06-01', [1, -2, 3]))).toBeNull();
  });
});

describe('monteCarloDecisions (§4.5)', () => {
  it('returns null below the minimum decision count', () => {
    expect(monteCarloDecisions(Array(29).fill(10))).toBeNull();
  });

  it('is deterministic for the same input and seed', () => {
    const pnls = Array.from({ length: 50 }, (_, i) => (i % 3 === 0 ? -80 : 60));
    expect(monteCarloDecisions(pnls, { iterations: 500 })).toEqual(
      monteCarloDecisions(pnls, { iterations: 500 }),
    );
  });

  it('degenerates cleanly for an all-winning sample (no drawdown, no streak)', () => {
    const mc = monteCarloDecisions(Array(40).fill(100), { iterations: 300 })!;
    expect(mc.actualMaxDrawdown).toBe(0);
    expect(mc.actualMaxLossStreak).toBe(0);
    expect(mc.drawdownP95).toBe(0);
    expect(mc.maxLossStreakP95).toBe(0);
    expect(mc.probProfit).toBe(1);
    expect(mc.streakExceedanceProb).toBe(1); // every resample's streak ≥ 0
    expect(mc.drawdownExceedanceProb).toBe(1); // every resample's drawdown ≥ 0
    // Terminal is always exactly 40 × 100.
    expect(mc.terminalP5).toBe(4000);
    expect(mc.terminalP95).toBe(4000);
  });

  it('produces monotone terminal percentiles and a valid profit probability', () => {
    const pnls = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? 120 : -100));
    const mc = monteCarloDecisions(pnls, { iterations: 1000 })!;
    expect(mc.terminalP5).toBeLessThanOrEqual(mc.terminalP25);
    expect(mc.terminalP25).toBeLessThanOrEqual(mc.terminalP50);
    expect(mc.terminalP50).toBeLessThanOrEqual(mc.terminalP75);
    expect(mc.terminalP75).toBeLessThanOrEqual(mc.terminalP95);
    expect(mc.probProfit).toBeGreaterThanOrEqual(0);
    expect(mc.probProfit).toBeLessThanOrEqual(1);
  });

  it('flags an abnormally long actual losing streak as an outlier', () => {
    // 34 wins then 6 straight losses: a 6-run is rare at an 85% win rate → low exceedance.
    const pnls = [...Array(34).fill(100), ...Array(6).fill(-100)];
    const mc = monteCarloDecisions(pnls, { iterations: 2000 })!;
    expect(mc.actualMaxLossStreak).toBe(6);
    expect(mc.streakExceedanceProb).toBeLessThan(0.2); // rarely reproduced by chance
  });
});

describe('playbookRuleEdge (§4.7)', () => {
  const RULE = { ruleId: 'r1', ruleLabel: 'Wait for pullback', ruleSort: 0 };

  /** N trades that followed the rule (pnl=fp each) + M that broke it (pnl=bp each). */
  function pb(followed: number, fp: number, broken: number, bp: number): RuleEdgeInput[] {
    const mk = (pnl: number, status: 'followed' | 'broken'): RuleEdgeInput => ({
      playbookId: 'pb1',
      playbookName: 'Reversal',
      playbookColor: '#f00',
      pnl,
      rMultiple: null,
      checks: [{ ...RULE, status }],
    });
    return [
      ...Array.from({ length: followed }, () => mk(fp, 'followed')),
      ...Array.from({ length: broken }, () => mk(bp, 'broken')),
    ];
  }

  it('splits a rule into followed vs broken with the dollar delta', () => {
    const res = playbookRuleEdge(pb(6, 100, 6, -50));
    expect(res).toHaveLength(1);
    const rule = res[0]!.rules[0]!;
    expect(rule.followed).toMatchObject({ n: 6, expectancyUsd: 100, winRate: 1 });
    expect(rule.broken).toMatchObject({ n: 6, expectancyUsd: -50, winRate: 0 });
    // Following pays +150 over breaking.
    expect(rule.deltaUsd).toBe(150);
  });

  it('gates each side at the min sample independently (partial → no delta)', () => {
    const res = playbookRuleEdge(pb(PLAYBOOK_EDGE_MIN_SIDE, 100, PLAYBOOK_EDGE_MIN_SIDE - 1, -50));
    const rule = res[0]!.rules[0]!;
    expect(rule.followed).not.toBeNull();
    expect(rule.broken).toBeNull(); // below min
    expect(rule.deltaUsd).toBeNull(); // needs both sides
  });

  it('drops a rule when neither side reaches the min, and the setup when it has no rules', () => {
    expect(playbookRuleEdge(pb(2, 100, 2, -50))).toEqual([]);
  });

  it('ignores na checks (the rule did not apply — never a demerit)', () => {
    const trades: RuleEdgeInput[] = [
      ...pb(6, 100, 0, 0),
      { playbookId: 'pb1', playbookName: 'Reversal', playbookColor: '#f00', pnl: -999, rMultiple: null,
        checks: [{ ...RULE, status: 'na' }] },
    ];
    const rule = playbookRuleEdge(trades)[0]!.rules[0]!;
    expect(rule.followed!.n).toBe(6); // the na trade is excluded, so expectancy stays +100
    expect(rule.followed!.expectancyUsd).toBe(100);
    expect(rule.broken).toBeNull();
  });

  it('averages R only over trades that carried risk', () => {
    const trades: RuleEdgeInput[] = Array.from({ length: 6 }, (_, i) => ({
      playbookId: 'pb1', playbookName: 'Reversal', playbookColor: null,
      pnl: 100, rMultiple: i < 4 ? 2 : null, // 4 with R=2, 2 without
      checks: [{ ...RULE, status: 'followed' as const }],
    }));
    expect(playbookRuleEdge(trades)[0]!.rules[0]!.followed!.avgR).toBe(2);
  });

  it('returns [] for no trades', () => {
    expect(playbookRuleEdge([])).toEqual([]);
  });
})

describe('eRatioCurves (§4.8)', () => {
  /** N trades of one setup, each with the same per-contract curve + ATR. */
  function setup(
    n: number,
    curve: { horizonSec: number; mfePoints: number; maePoints: number }[],
    over: Partial<ERatioInput> = {},
  ): ERatioInput[] {
    return Array.from({ length: n }, () => ({
      playbookId: 'pb1',
      playbookName: 'Reversal',
      playbookColor: '#f00',
      atrPoints: 10,
      curve,
      ...over,
    }));
  }

  it('reports E-ratio = avg(MFE/ATR) / avg(MAE/ATR) per horizon', () => {
    // MFE 8pt / ATR 10 = 0.8 ; MAE 4pt / ATR 10 = 0.4 → E = 2.0
    const trades = setup(E_RATIO_MIN_SAMPLE, [
      { horizonSec: 60, mfePoints: 8, maePoints: 4 },
      { horizonSec: 120, mfePoints: 12, maePoints: 4 }, // 1.2 / 0.4 = 3.0
    ]);
    const [curve] = eRatioCurves(trades);
    expect(curve!.points).toEqual([
      { horizonSec: 60, n: E_RATIO_MIN_SAMPLE, avgMfeAtr: 0.8, avgMaeAtr: 0.4, eRatio: 2 },
      { horizonSec: 120, n: E_RATIO_MIN_SAMPLE, avgMfeAtr: 1.2, avgMaeAtr: 0.4, eRatio: 3 },
    ]);
    expect(curve!.peakHorizonSec).toBe(120); // edge strongest at 2 min
  });

  it('gates each horizon at the minimum sample independently', () => {
    // 60s has enough; 120s only on a few trades → dropped.
    const many = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 8, maePoints: 4 }]);
    const few = setup(E_RATIO_MIN_SAMPLE - 1, [
      { horizonSec: 60, mfePoints: 8, maePoints: 4 },
      { horizonSec: 120, mfePoints: 8, maePoints: 4 },
    ]);
    const [curve] = eRatioCurves([...many, ...few]);
    const horizons = curve!.points.map((p) => p.horizonSec);
    expect(horizons).toEqual([60]); // 120 under-sampled
    expect(curve!.points[0]!.n).toBe(E_RATIO_MIN_SAMPLE * 2 - 1);
  });

  it('excludes trades with no ATR (never zeroed)', () => {
    const withAtr = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 8, maePoints: 4 }]);
    const noAtr = setup(5, [{ horizonSec: 60, mfePoints: 999, maePoints: 999 }], { atrPoints: null });
    const [curve] = eRatioCurves([...withAtr, ...noAtr]);
    expect(curve!.points[0]!.n).toBe(E_RATIO_MIN_SAMPLE); // the ATR-less trades ignored
    expect(curve!.points[0]!.eRatio).toBe(2);
  });

  it('normalizes across ATR regimes so setups are comparable', () => {
    // Same 8:4 point excursion but on a 20-ATR day → halved in ATRs, ratio unchanged.
    const trades = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 8, maePoints: 4 }], { atrPoints: 20 });
    const [curve] = eRatioCurves(trades);
    expect(curve!.points[0]).toEqual({ horizonSec: 60, n: E_RATIO_MIN_SAMPLE, avgMfeAtr: 0.4, avgMaeAtr: 0.2, eRatio: 2 });
  });

  it('yields null E-ratio when there was no adverse excursion', () => {
    const trades = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 8, maePoints: 0 }]);
    const [curve] = eRatioCurves(trades);
    expect(curve!.points[0]!.eRatio).toBeNull();
    expect(curve!.peakHorizonSec).toBeNull();
  });

  it('sorts the untagged bucket last', () => {
    const tagged = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 8, maePoints: 4 }]);
    const untagged = setup(E_RATIO_MIN_SAMPLE, [{ horizonSec: 60, mfePoints: 6, maePoints: 4 }], {
      playbookId: null,
      playbookName: null,
      playbookColor: null,
    });
    const result = eRatioCurves([...untagged, ...tagged]);
    expect(result.map((c) => c.playbookId)).toEqual(['pb1', null]);
  });

  it('returns [] for no trades', () => {
    expect(eRatioCurves([])).toEqual([]);
  });
})

describe('cusumEdgeDecay (§4.8)', () => {
  /** Build a decision with a pnl and optional day structure. */
  function dec(pnl: number, dayStructure: EdgeDecayInput['dayStructure'] = null, date: string | null = null): EdgeDecayInput {
    return { pnl, dayStructure, date };
  }

  it('returns null below the minimum decision count', () => {
    const few = Array.from({ length: EDGE_DECAY_MIN_DECISIONS - 1 }, () => dec(100));
    expect(cusumEdgeDecay(few)).toBeNull();
  });

  it('returns null when there is no variation', () => {
    const flat = Array.from({ length: 40 }, () => dec(100));
    expect(cusumEdgeDecay(flat)).toBeNull();
  });

  it('reports a stable verdict and no change points for a steady edge', () => {
    // Alternating ±noise around a constant mean — no sustained shift.
    const steady = Array.from({ length: 60 }, (_, i) => dec(i % 2 === 0 ? 120 : 80));
    const r = cusumEdgeDecay(steady)!;
    expect(r.sampleSize).toBe(60);
    expect(r.targetUsd).toBe(100);
    expect(r.changePoints).toEqual([]);
    expect(r.verdict).toBe('stable');
    expect(r.points).toHaveLength(60);
  });

  it('flags a downward change point when expectancy decays', () => {
    // 30 winners then 30 losers — a clear downward step.
    const decisions = [
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? 220 : 180)),
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? -80 : -120)),
    ];
    const r = cusumEdgeDecay(decisions)!;
    expect(r.verdict).toBe('decayed');
    expect(r.changePoints.length).toBeGreaterThanOrEqual(1);
    const down = r.changePoints[0]!;
    expect(down.direction).toBe('down');
    expect(down.index).toBeGreaterThanOrEqual(30); // detected after the shift onset
    expect(down.beforeMeanUsd).toBeGreaterThan(0);
    expect(down.afterMeanUsd).toBeLessThan(0);
  });

  it('attributes a stable day-type mix to edge decay', () => {
    // Both halves are all trend days → mix unchanged, only results worsened.
    const decisions = [
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? 220 : 180, 'trend')),
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? -80 : -120, 'trend')),
    ];
    const down = cusumEdgeDecay(decisions)!.changePoints[0]!;
    expect(down.verdict).toBe('edge_decayed');
    expect(down.dayTypeShift!.tvd).toBe(0);
  });

  it('attributes a shifted day-type mix to a regime change', () => {
    // Before: all trend (your good days). After: all chop → the market changed what it produced.
    const decisions = [
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? 220 : 180, 'trend')),
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? -80 : -120, 'chop')),
    ];
    const down = cusumEdgeDecay(decisions)!.changePoints[0]!;
    expect(down.verdict).toBe('regime_shifted');
    // Mixes are near-disjoint (detection lag bleeds a few post-shift days into "before").
    expect(down.dayTypeShift!.tvd).toBeGreaterThan(0.5);
  });

  it('flags an upward change point when expectancy improves', () => {
    const decisions = [
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? -80 : -120)),
      ...Array.from({ length: 30 }, (_, i) => dec(i % 2 === 0 ? 220 : 180)),
    ];
    const r = cusumEdgeDecay(decisions)!;
    expect(r.verdict).toBe('improved');
    expect(r.changePoints[0]!.direction).toBe('up');
    expect(r.changePoints[0]!.verdict).toBe('edge_improved');
  });
});

describe('computeRollingTrends', () => {
  const makeTrade = (pnl: number, idx: number): AnalyticsTradeInput => ({
    pnl,
    grossPnl: pnl,
    qty: 1,
    commission: 0,
    fees: 0,
    durationSec: 60,
    closedAtSec: 1_700_000_000 + idx * 60,
    mfeUsd: null,
    maeUsd: null,
    mfeEfficiency: null,
  });

  it('returns empty points when fewer trades than window size', () => {
    const res = computeRollingTrends([makeTrade(100, 1), makeTrade(-50, 2)], 10);
    expect(res.points).toHaveLength(0);
    expect(res.baselineWinRate).toBe(0.5);
  });

  it('computes rolling win rate, expectancy, and profit factor across chronological windows', () => {
    const trades = [
      makeTrade(-100, 1),
      makeTrade(-100, 2),
      makeTrade(-100, 3),
      makeTrade(200, 4),
      makeTrade(200, 5),
      makeTrade(200, 6),
    ];
    const res = computeRollingTrends(trades, 3);
    expect(res.points).toHaveLength(4);
    expect(res.points[0]!.winRate).toBe(0);
    expect(res.points[0]!.expectancy).toBe(-100);
    expect(res.points[3]!.winRate).toBe(1);
    expect(res.points[3]!.expectancy).toBe(200);
  });
});
