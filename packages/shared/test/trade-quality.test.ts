import { describe, expect, it } from 'vitest';
import { rankTradeQuality, type TradeQualityInput } from '../src/trade-quality';

/**
 * The close wizard's best/worst ordering. What matters here is the RELATIVE order the
 * pickers show, not the absolute scores — so the assertions are all about which trade
 * comes out on top, and about the trades with no market data not being punished for it.
 */

function trade(id: string, over: Partial<TradeQualityInput> = {}): TradeQualityInput {
  return { id, pnl: 0, mfeEfficiency: null, maeUsd: null, ...over };
}

const ids = (list: { id: string }[]): string[] => list.map((t) => t.id);

describe('rankTradeQuality', () => {
  it('ranks the more profitable trade higher, all else equal', () => {
    const ranked = rankTradeQuality([
      trade('loser', { pnl: -300, mfeEfficiency: 0.5, maeUsd: 100 }),
      trade('winner', { pnl: 500, mfeEfficiency: 0.5, maeUsd: 100 }),
    ]);
    expect(ids(ranked)).toEqual(['winner', 'loser']);
  });

  it('breaks a P/L tie on MFE efficiency', () => {
    const ranked = rankTradeQuality([
      trade('gaveItBack', { pnl: 200, mfeEfficiency: 0.2, maeUsd: 50 }),
      trade('tookTheMove', { pnl: 200, mfeEfficiency: 0.9, maeUsd: 50 }),
    ]);
    expect(ids(ranked)).toEqual(['tookTheMove', 'gaveItBack']);
  });

  it('breaks a P/L + efficiency tie on the least adverse heat', () => {
    const ranked = rankTradeQuality([
      trade('sweated', { pnl: 200, mfeEfficiency: 0.6, maeUsd: 400 }),
      trade('clean', { pnl: 200, mfeEfficiency: 0.6, maeUsd: 10 }),
    ]);
    expect(ids(ranked)).toEqual(['clean', 'sweated']);
  });

  it('is the exact inverse read backwards — the two pickers can never disagree', () => {
    const ranked = rankTradeQuality([
      trade('a', { pnl: 100, mfeEfficiency: 0.9, maeUsd: 20 }),
      trade('b', { pnl: -400, mfeEfficiency: 0.1, maeUsd: 600 }),
      trade('c', { pnl: 20, mfeEfficiency: 0.5, maeUsd: 120 }),
    ]);
    expect(ids(ranked)).toEqual(['a', 'c', 'b']);
    expect(ids([...ranked].reverse())).toEqual(['b', 'c', 'a']);
  });

  it('scores a trade with no market data on P/L alone, without docking it', () => {
    // Same P/L; only one has excursion data, and that data is BAD. Missing data must not
    // be treated as worse than a poor-but-known result.
    const ranked = rankTradeQuality([
      trade('measuredBadly', { pnl: 100, mfeEfficiency: 0.05, maeUsd: 900 }),
      trade('noBars', { pnl: 100 }),
    ]);
    expect(ids(ranked)).toEqual(['noBars', 'measuredBadly']);
    expect(ranked.find((r) => r.id === 'noBars')?.hasExcursion).toBe(false);
    expect(ranked.find((r) => r.id === 'measuredBadly')?.hasExcursion).toBe(true);
  });

  it('flags partial excursion data as present', () => {
    const [only] = rankTradeQuality([trade('half', { pnl: 10, maeUsd: 5 })]);
    expect(only!.hasExcursion).toBe(true);
  });

  it('gives every trade the neutral midpoint when a dimension cannot discriminate', () => {
    // Identical rows: no dimension has a range, so nothing is arbitrarily crowned.
    const ranked = rankTradeQuality([
      trade('x', { pnl: 100, mfeEfficiency: 0.5, maeUsd: 50 }),
      trade('y', { pnl: 100, mfeEfficiency: 0.5, maeUsd: 50 }),
    ]);
    expect(ranked[0]!.score).toBe(ranked[1]!.score);
    // Ties fall back to id, so the order is stable across re-renders.
    expect(ids(ranked)).toEqual(['x', 'y']);
  });

  it('handles a single trade and an empty session', () => {
    expect(rankTradeQuality([])).toEqual([]);
    const [one] = rankTradeQuality([trade('solo', { pnl: -50, mfeEfficiency: 0.3, maeUsd: 80 })]);
    expect(one!.id).toBe('solo');
    expect(one!.score).toBeGreaterThanOrEqual(0);
    expect(one!.score).toBeLessThanOrEqual(100);
  });

  it('keeps every score inside 0..100 even with a wild efficiency value', () => {
    // mfeEfficiency is clamped 0..1 upstream; a stored out-of-range value must not escape.
    const ranked = rankTradeQuality([
      trade('hot', { pnl: 1000, mfeEfficiency: 5, maeUsd: 0 }),
      trade('cold', { pnl: -1000, mfeEfficiency: -3, maeUsd: 900 }),
    ]);
    for (const r of ranked) {
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
    }
  });
});
