import { describe, expect, it } from 'vitest';
import {
  computeBracketPrices,
  DEFAULT_COCKPIT_SETTINGS,
  DEFAULT_MARKET_DATA_CONFIG,
  mergeCockpitSettings,
  mergeMarketDataConfig,
  resolvePostExitCutoffUtc,
  snapToTick,
  summarize,
} from '../src';

describe('bracket SL/TP calculations', () => {
  it('snaps prices to tick size cleanly', () => {
    expect(snapToTick(5900.13, 0.25)).toBe(5900.25);
    expect(snapToTick(5900.12, 0.25)).toBe(5900);
    expect(snapToTick(100.123, 0.01)).toBe(100.12);
  });

  it('computes direction-aware fixed stop and single target in ticks/points/%/usd/R', () => {
    const longTicks = computeBracketPrices({
      avgEntry: 5900,
      direction: 'long',
      tickSize: 0.25,
      pointValue: 50,
      stop: { value: 12, unit: 'ticks' }, // 3 pts
      target: { value: 2, unit: 'r' }, // 6 pts
    });
    expect(longTicks.stopPrice).toBe(5897);
    expect(longTicks.targetPrice).toBe(5906);
    expect(longTicks.targetLegs).toBeNull();

    const shortPct = computeBracketPrices({
      avgEntry: 20000,
      direction: 'short',
      tickSize: 0.25,
      pointValue: 20,
      stop: { value: 0.1, unit: 'percent' }, // 20 pts
      target: { value: 400, unit: 'usd' }, // 20 pts
    });
    expect(shortPct.stopPrice).toBe(20020);
    expect(shortPct.targetPrice).toBe(19980);
  });

  it('computes weighted-average target price for scaled TPs', () => {
    const res = computeBracketPrices({
      avgEntry: 5900,
      direction: 'long',
      tickSize: 0.25,
      pointValue: 50,
      stop: { value: 12, unit: 'ticks' }, // 3 pts
      scaledTargets: [
        { weight: 50, value: 12, unit: 'ticks' }, // +3 pts → 5903
        { weight: 50, value: 28, unit: 'ticks' }, // +7 pts → 5907
      ],
    });
    // Weighted avg distance = 0.5*3 + 0.5*7 = 5 pts → 5905
    expect(res.targetPrice).toBe(5905);
    expect(res.targetLegs).toEqual([
      { weightPct: 50, value: 12, unit: 'ticks', price: 5903 },
      { weightPct: 50, value: 28, unit: 'ticks', price: 5907 },
    ]);
  });
});

describe('resolvePostExitCutoffUtc', () => {
  const defaultRules = {
    rth: DEFAULT_MARKET_DATA_CONFIG.postExitCutoffRth,
    globex: DEFAULT_MARKET_DATA_CONFIG.postExitCutoffGlobex,
  };

  it('uses 16:00 ET for both RTH and Globex trades by default', () => {
    // 2025-06-10 10:30 ET (EDT = UTC-4 ⇒ 14:30 UTC)
    const rthCloseTrade = Date.parse('2025-06-10T14:30:00Z');
    expect(new Date(resolvePostExitCutoffUtc(rthCloseTrade, defaultRules)).toISOString()).toBe(
      '2025-06-10T20:00:00.000Z',
    );

    // Overnight Globex trade at 2025-06-09 21:00 ET (2025-06-10T01:00:00Z) → tradingDate 2025-06-10 16:00 ET
    const globexTrade = Date.parse('2025-06-10T01:00:00Z');
    expect(new Date(resolvePostExitCutoffUtc(globexTrade, defaultRules)).toISOString()).toBe(
      '2025-06-10T20:00:00.000Z',
    );
  });

  it('falls back to Globex close (17:00 ET) for post-RTH trades closed after 16:00 ET', () => {
    // 2025-06-10 16:15 ET (20:15 UTC)
    const postRth = Date.parse('2025-06-10T20:15:00Z');
    expect(new Date(resolvePostExitCutoffUtc(postRth, defaultRules)).toISOString()).toBe(
      '2025-06-10T21:00:00.000Z',
    );
  });

  it('supports custom per-session cutoff times', () => {
    const rthCloseTrade = Date.parse('2025-06-10T14:30:00Z');
    const cutoff = resolvePostExitCutoffUtc(rthCloseTrade, {
      rth: { mode: 'custom', customTime: '15:30' },
      globex: { mode: 'globex_close' },
    });
    expect(new Date(cutoff).toISOString()).toBe('2025-06-10T19:30:00.000Z');
  });

  it('caps the cutoff at the next trade entry time when earlier than session close', () => {
    // Exited at 10:30 ET (14:30 UTC), next trade entered at 11:30 ET (15:30 UTC)
    const closedAt = Date.parse('2025-06-10T14:30:00Z');
    const nextOpen = Date.parse('2025-06-10T15:30:00Z');
    const cutoff = resolvePostExitCutoffUtc(closedAt, defaultRules, 'America/New_York', nextOpen);
    expect(new Date(cutoff).toISOString()).toBe('2025-06-10T15:30:00.000Z');

    // If next trade is the following day (after 16:00 ET), session close still wins
    const nextDayOpen = Date.parse('2025-06-11T13:30:00Z');
    const sessionCutoff = resolvePostExitCutoffUtc(closedAt, defaultRules, 'America/New_York', nextDayOpen);
    expect(new Date(sessionCutoff).toISOString()).toBe('2025-06-10T20:00:00.000Z');
  });
});

describe('settings merge & StatBlock post-exit aggregation', () => {
  it('merges requireStrategyTag and marketData postExit cutoffs safely', () => {
    expect(mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, { requireStrategyTag: true }).requireStrategyTag).toBe(true);
    expect(mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, {}).requireStrategyTag).toBe(false);

    const md = mergeMarketDataConfig(DEFAULT_MARKET_DATA_CONFIG, {
      postExitCutoffRth: { mode: 'custom', customTime: '15:45' },
      postExitCutoffGlobex: { mode: 'globex_close' },
    });
    expect(md.postExitCutoffRth).toEqual({ mode: 'custom', customTime: '15:45' });
    expect(md.postExitCutoffGlobex).toEqual({ mode: 'globex_close' });
  });

  it('aggregates post-exit MFE/MAE in summarize()', () => {
    const stats = summarize([
      {
        pnl: 100,
        grossPnl: 100,
        qty: 1,
        commission: 0,
        fees: 0,
        durationSec: 60,
        closedAtSec: 1000,
        mfeUsd: 150,
        maeUsd: 50,
        mfeEfficiency: 0.67,
        initialRiskUsd: 100,
        riskSource: 'manual',
        bestExitUsd: 100,
        postExitMfeUsd: 200,
        postExitMaeUsd: 40,
      },
      {
        pnl: 50,
        grossPnl: 50,
        qty: 1,
        commission: 0,
        fees: 0,
        durationSec: 60,
        closedAtSec: 2000,
        mfeUsd: 80,
        maeUsd: 20,
        mfeEfficiency: 0.625,
        initialRiskUsd: 100,
        riskSource: 'manual',
        bestExitUsd: 60,
        postExitMfeUsd: 400,
        postExitMaeUsd: 80,
      },
    ]);
    expect(stats.postExitCount).toBe(2);
    expect(stats.avgPostExitMfeUsd).toBe(300);
    expect(stats.medianPostExitMfeUsd).toBe(300);
    expect(stats.avgPostExitMaeUsd).toBe(60);
  });
});
