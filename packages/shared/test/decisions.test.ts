import { describe, expect, it } from 'vitest';
import { groupTradesByDecision } from '../src/decisions';
import type { TradeListItemDto } from '../src/dto';

const T = (over: Partial<TradeListItemDto> & { id: string }): TradeListItemDto => ({
  accountId: `acct-${over.id}`,
  accountIdentifier: `ACCT-${over.id}`,
  contractSymbol: 'MESU6.CME',
  symbolRoot: 'MES',
  direction: 'long',
  status: 'closed',
  openedAtUtc: '2026-07-17T13:30:00.000Z',
  closedAtUtc: '2026-07-17T13:35:00.000Z',
  qtyTotal: 1,
  openQty: 0,
  avgEntry: 6300,
  avgExit: 6302,
  netPnl: 10,
  grossPnl: 12,
  hasCommissionData: true,
  pnlPoints: 2,
  pnlTicks: 8,
  durationSec: 300,
  currency: 'USD',
  mfePoints: 3,
  maePoints: -1,
  hasMarketData: true,
  decisionId: null,
  decisionManual: false,
  ...over,
});

describe('groupTradesByDecision', () => {
  it('groups members by decisionId and falls back to singletons for ungrouped trades', () => {
    const groups = groupTradesByDecision([
      T({ id: 'a', decisionId: 'D1' }),
      T({ id: 'b', decisionId: 'D1' }),
      T({ id: 'c', decisionId: null }),
    ]);
    expect(groups.map((g) => [g.key, g.members.length, g.isFleet])).toEqual([
      ['D1', 2, true],
      ['c', 1, false],
    ]);
  });

  it('preserves first-appearance order of groups and sorts members by open time', () => {
    const groups = groupTradesByDecision([
      T({ id: 'late', decisionId: 'D1', openedAtUtc: '2026-07-17T13:30:01.000Z' }),
      T({ id: 'solo', decisionId: 'D2' }),
      T({ id: 'early', decisionId: 'D1', openedAtUtc: '2026-07-17T13:30:00.200Z' }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(['D1', 'D2']);
    expect(groups[0]!.members.map((m) => m.trade.id)).toEqual(['early', 'late']);
    expect(groups[0]!.anchorOpenedAtUtc).toBe('2026-07-17T13:30:00.200Z');
  });

  it('computes fleet aggregates: sums, medians, spread, longest duration, any-open status', () => {
    const groups = groupTradesByDecision([
      T({ id: 'a', decisionId: 'D', avgEntry: 6300.25, netPnl: 10, qtyTotal: 1, durationSec: 100 }),
      T({ id: 'b', decisionId: 'D', avgEntry: 6300.5, netPnl: 11, qtyTotal: 1, durationSec: 300 }),
      T({
        id: 'c',
        decisionId: 'D',
        avgEntry: 6301.25,
        netPnl: null,
        qtyTotal: 2,
        durationSec: null,
        status: 'open',
        openQty: 2,
        closedAtUtc: null,
        avgExit: null,
        pnlPoints: null,
      }),
    ]);
    const g = groups[0]!;
    expect(g.accountCount).toBe(3);
    expect(g.qtyTotal).toBe(4);
    expect(g.status).toBe('open');
    expect(g.openQty).toBe(2);
    expect(g.pnl).toBe(21); // sum of available member P/L
    expect(g.medianEntry).toBe(6300.5);
    expect(g.entrySpreadPoints).toBeCloseTo(1.0, 9);
    expect(g.maxDurationSec).toBe(300);
  });

  it('signs member entry deltas so positive = worse fill (direction-aware)', () => {
    const long = groupTradesByDecision([
      T({ id: 'a', decisionId: 'L', avgEntry: 6300.25 }),
      T({ id: 'b', decisionId: 'L', avgEntry: 6300.5 }),
      T({ id: 'c', decisionId: 'L', avgEntry: 6301.25 }),
    ])[0]!;
    expect(long.members.map((m) => m.entryDeltaPoints)).toEqual([-0.25, 0, 0.75]);

    const short = groupTradesByDecision([
      T({ id: 'a', decisionId: 'S', direction: 'short', avgEntry: 6301.0 }),
      T({ id: 'b', decisionId: 'S', direction: 'short', avgEntry: 6300.5 }),
    ])[0]!;
    // Short: selling LOWER is worse → the 6300.5 member is +0.25 (worse), 6301.0 is −0.25.
    expect(short.members.map((m) => m.entryDeltaPoints)).toEqual([-0.25, 0.25]);
  });

  it('sums P/L on one basis: net only when every member has commission data', () => {
    const mixed = groupTradesByDecision([
      T({ id: 'a', decisionId: 'D', hasCommissionData: true, netPnl: 10, grossPnl: 12 }),
      T({ id: 'b', decisionId: 'D', hasCommissionData: false, netPnl: null, grossPnl: 13 }),
    ])[0]!;
    expect(mixed.hasCommissionData).toBe(false);
    expect(mixed.pnl).toBe(25); // 12 + 13, all-gross — never mixes net with gross

    const allNet = groupTradesByDecision([
      T({ id: 'a', decisionId: 'D', netPnl: 10 }),
      T({ id: 'b', decisionId: 'D', netPnl: 11 }),
    ])[0]!;
    expect(allNet.hasCommissionData).toBe(true);
    expect(allNet.pnl).toBe(21);
  });

  it('singletons carry no delta or spread', () => {
    const g = groupTradesByDecision([T({ id: 'a', decisionId: 'D1' })])[0]!;
    expect(g.isFleet).toBe(false);
    expect(g.members[0]!.entryDeltaPoints).toBeNull();
    expect(g.entrySpreadPoints).toBeNull();
  });

  it('takes MFE/MAE from the first member that has them (same price path per contract)', () => {
    const g = groupTradesByDecision([
      T({ id: 'a', decisionId: 'D', mfePoints: null, maePoints: null }),
      T({ id: 'b', decisionId: 'D', mfePoints: 3.5, maePoints: -1.25 }),
    ])[0]!;
    expect(g.mfePoints).toBe(3.5);
    expect(g.maePoints).toBe(-1.25);
  });

  it('handles the empty list', () => {
    expect(groupTradesByDecision([])).toEqual([]);
  });
});
