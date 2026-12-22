import { describe, expect, it } from 'vitest';
import type { CockpitTradeDto } from '@trading-journal/shared';
import { buildRunningPnlByGroup, groupCockpitTrades } from '../src/utils/cockpitFeed';

function makeTrade(overrides: Partial<CockpitTradeDto> = {}): CockpitTradeDto {
  return {
    id: 'tr-1',
    accountId: 'acc-1',
    accountIdentifier: 'APEX-001',
    decisionId: null,
    contractSymbol: 'ESZ6',
    symbolRoot: 'ES',
    direction: 'long',
    status: 'closed',
    openedAtUtc: '2026-12-22T14:30:00.000Z',
    closedAtUtc: '2026-12-22T14:35:00.000Z',
    qtyTotal: 1,
    openQty: 0,
    netPnl: 100,
    grossPnl: 104,
    rMultiple: 1.5,
    riskSource: 'stop',
    mfeUsd: 150,
    maeUsd: 25,
    mfeEfficiency: 0.67,
    hasCommissionData: true,
    currency: 'USD',
    reviewed: false,
    planning: null,
    confidence: null,
    violation: false,
    tags: [],
    screenshots: [],
    noteCount: 0,
    ...overrides,
  };
}

describe('groupCockpitTrades', () => {
  it('keeps solo trades ungrouped (isGroup = false) whether decisionId is null or unique', () => {
    const t1 = makeTrade({ id: 'tr-1', decisionId: null });
    const t2 = makeTrade({ id: 'tr-2', decisionId: 'dec-solo', accountId: 'acc-2', accountIdentifier: 'APEX-002' });

    const groups = groupCockpitTrades([t1, t2]);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.isGroup).toBe(false);
    expect(groups[0]!.key).toBe('tr-1');
    expect(groups[0]!.combinedPnl).toBe(100);
    expect(groups[1]!.isGroup).toBe(false);
    expect(groups[1]!.key).toBe('dec-solo');
  });

  it('collapses trades sharing a decisionId into one parent card with combined P/L', () => {
    const t1 = makeTrade({
      id: 'tr-1',
      accountId: 'acc-1',
      accountIdentifier: 'APEX-001',
      decisionId: 'dec-1',
      netPnl: 125.5,
      qtyTotal: 1,
      rMultiple: 2.0,
      tags: [{ id: 'tag-a', name: 'Breakout', type: 'strategy', color: '#00ff00', valence: null }],
      noteCount: 1,
    });
    const t2 = makeTrade({
      id: 'tr-2',
      accountId: 'acc-2',
      accountIdentifier: 'APEX-002',
      decisionId: 'dec-1',
      netPnl: 250.25,
      qtyTotal: 2,
      rMultiple: 2.0,
      openedAtUtc: '2026-12-22T14:30:01.000Z',
      closedAtUtc: '2026-12-22T14:35:05.000Z',
      tags: [
        { id: 'tag-a', name: 'Breakout', type: 'strategy', color: '#00ff00', valence: null },
        { id: 'tag-b', name: 'Calm', type: 'emotion', color: '#0000ff', valence: 'positive' },
      ],
      screenshots: [
        {
          id: 'shot-1',
          originalName: 'chart.png',
          mimeType: 'image/png',
          sizeBytes: 1024,
          caption: null,
          createdAt: '2026-12-22T14:36:00.000Z',
        },
      ],
      noteCount: 2,
    });

    const groups = groupCockpitTrades([t1, t2]);
    expect(groups).toHaveLength(1);
    const g = groups[0]!;
    expect(g.isGroup).toBe(true);
    expect(g.accountCount).toBe(2);
    expect(g.combinedPnl).toBe(375.75);
    expect(g.qtyTotal).toBe(3);
    expect(g.rMultiple).toBe(2);
    expect(g.displayTimeUtc).toBe('2026-12-22T14:35:05.000Z');
    expect(g.tags.map((t) => t.id)).toEqual(['tag-a', 'tag-b']);
    expect(g.noteCount).toBe(3);
    expect(g.screenshots).toHaveLength(1);
    expect(g.screenshots[0]!.tradeId).toBe('tr-2');
  });

  it('detects mixed open/closed status and partial violations', () => {
    const openCopy = makeTrade({
      id: 'tr-open',
      accountId: 'acc-1',
      accountIdentifier: 'APEX-001',
      decisionId: 'dec-mixed',
      status: 'open',
      closedAtUtc: null,
      openQty: 2,
      qtyTotal: 2,
      netPnl: null,
      grossPnl: null,
      violation: true,
    });
    const closedCopy = makeTrade({
      id: 'tr-closed',
      accountId: 'acc-2',
      accountIdentifier: 'APEX-002',
      decisionId: 'dec-mixed',
      status: 'closed',
      openQty: 0,
      qtyTotal: 2,
      netPnl: -80,
      violation: false,
    });

    const [g] = groupCockpitTrades([openCopy, closedCopy]);
    expect(g!.status).toBe('mixed');
    expect(g!.openCount).toBe(1);
    expect(g!.closedCount).toBe(1);
    expect(g!.openQty).toBe(2);
    expect(g!.combinedPnl).toBe(-80);
    expect(g!.violation).toBe(true);
    expect(g!.violationCount).toBe(1);
  });

  it('derives reviewed from tags, notes, or screenshots (not planning/confidence alone)', () => {
    const bare = makeTrade({ id: 'tr-1', decisionId: 'dec-1', planning: 'planned', confidence: 4 });
    expect(groupCockpitTrades([bare])[0]!.reviewed).toBe(false);

    const withTag = makeTrade({
      id: 'tr-2',
      accountId: 'acc-2',
      decisionId: 'dec-1',
      tags: [{ id: 'tag-a', name: 'Breakout', type: 'strategy', color: null, valence: null }],
    });
    expect(groupCockpitTrades([bare, withTag])[0]!.reviewed).toBe(true);

    const withNote = makeTrade({ id: 'tr-3', decisionId: 'dec-note', noteCount: 1 });
    expect(groupCockpitTrades([withNote])[0]!.reviewed).toBe(true);

    const withShot = makeTrade({
      id: 'tr-4',
      decisionId: 'dec-shot',
      screenshots: [
        {
          id: 's-1',
          originalName: 'a.png',
          mimeType: 'image/png',
          sizeBytes: 100,
          caption: null,
          createdAt: '2026-12-22T14:36:00.000Z',
        },
      ],
    });
    expect(groupCockpitTrades([withShot])[0]!.reviewed).toBe(true);
  });
});

describe('buildRunningPnlByGroup', () => {
  it('sums per-account running P/L across members of a closed decision group', () => {
    const t1 = makeTrade({ id: 'tr-1', accountId: 'acc-1', decisionId: 'dec-1', netPnl: 50 });
    const t2 = makeTrade({ id: 'tr-2', accountId: 'acc-2', decisionId: 'dec-1', netPnl: 50 });
    const groups = groupCockpitTrades([t1, t2]);
    const runningByTrade = new Map<string, number>([
      ['tr-1', 150],
      ['tr-2', 50],
    ]);

    const byGroup = buildRunningPnlByGroup(groups, runningByTrade);
    expect(byGroup.get('dec-1')).toBe(200);
  });
});
