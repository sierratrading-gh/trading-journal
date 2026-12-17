import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { mergeDecisionRows } from '../src/analytics/analytics.service';

type Row = Parameters<typeof mergeDecisionRows>[0][number];

const D = (n: number | null): Prisma.Decimal | null => (n === null ? null : new Prisma.Decimal(n));

const R = (over: Partial<Row> & { id?: string }): Row => ({
  decisionId: null,
  openedAtUtc: new Date('2026-07-17T13:30:00.000Z'),
  closedAtUtc: new Date('2026-07-17T13:35:00.000Z'),
  netPnl: D(10),
  grossPnl: D(12),
  qtyTotal: 1,
  totalCommission: new Prisma.Decimal(1.5),
  totalFees: new Prisma.Decimal(0.5),
  durationSec: 300,
  direction: 'long',
  mfeUsd: D(20),
  maeUsd: D(-5),
  mfeEfficiency: D(0.5),
  bestExitUsd: D(15),
  initialRiskUsd: D(50),
  exitType: null,
  instrument: { symbolRoot: 'MES', currency: 'USD' },
  account: { id: `acct-${over.id ?? 'x'}`, identifier: `ACCT-${over.id ?? 'x'}` },
  tags: [],
  ...over,
});

describe('mergeDecisionRows', () => {
  it('passes ungrouped and singleton rows through untouched', () => {
    const solo = R({ id: 'a' });
    const single = R({ id: 'b', decisionId: 'D1' });
    const out = mergeDecisionRows([solo, single]);
    expect(out).toHaveLength(2);
    expect(out).toContain(solo);
    expect(out).toContain(single);
  });

  it('merges fleet members into one observation: span, sums, latest close', () => {
    const out = mergeDecisionRows([
      R({
        id: 'a',
        decisionId: 'D',
        openedAtUtc: new Date('2026-07-17T13:30:00.000Z'),
        closedAtUtc: new Date('2026-07-17T13:35:00.000Z'),
        netPnl: D(10),
        grossPnl: D(12),
      }),
      R({
        id: 'b',
        decisionId: 'D',
        openedAtUtc: new Date('2026-07-17T13:30:00.500Z'),
        closedAtUtc: new Date('2026-07-17T13:36:00.500Z'),
        netPnl: D(11),
        grossPnl: D(13),
        qtyTotal: 2,
      }),
    ]);
    expect(out).toHaveLength(1);
    const m = out[0]!;
    expect(m.openedAtUtc.toISOString()).toBe('2026-07-17T13:30:00.000Z');
    expect(m.closedAtUtc!.toISOString()).toBe('2026-07-17T13:36:00.500Z');
    expect(m.durationSec).toBe(361); // full anchor-open → last-close span, rounded
    expect(m.netPnl!.toNumber()).toBe(21);
    expect(m.grossPnl!.toNumber()).toBe(25);
    expect(m.qtyTotal).toBe(3);
    expect(m.totalCommission.toNumber()).toBe(3);
    expect(m.totalFees.toNumber()).toBe(1);
    expect(m.mfeUsd!.toNumber()).toBe(40);
    expect(m.maeUsd!.toNumber()).toBe(-10);
    expect(m.bestExitUsd!.toNumber()).toBe(30); // fleet-summed like the other excursions
  });

  it('drops net P/L to null (gross fallback) unless every member has one — bases never mix', () => {
    const out = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D', netPnl: D(10), grossPnl: D(12) }),
      R({ id: 'b', decisionId: 'D', netPnl: null, grossPnl: D(13) }),
    ]);
    expect(out[0]!.netPnl).toBeNull();
    expect(out[0]!.grossPnl!.toNumber()).toBe(25);
  });

  it('keeps closedAtUtc null while any member is open, and duration null with it', () => {
    const out = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D' }),
      R({ id: 'b', decisionId: 'D', closedAtUtc: null, durationSec: null }),
    ]);
    expect(out[0]!.closedAtUtc).toBeNull();
    expect(out[0]!.durationSec).toBeNull();
  });

  it('unions member tags by tag id and averages known efficiencies', () => {
    const tag = (id: string, name: string) => ({ tag: { id, type: 'strategy', name } });
    const out = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D', tags: [tag('t1', 'ORB')], mfeEfficiency: D(0.4) }),
      R({ id: 'b', decisionId: 'D', tags: [tag('t1', 'ORB'), tag('t2', 'FOMO')], mfeEfficiency: null }),
      R({ id: 'c', decisionId: 'D', tags: [], mfeEfficiency: D(0.6) }),
    ]);
    expect(out[0]!.tags.map((t) => t.tag.id).sort()).toEqual(['t1', 't2']);
    expect(out[0]!.mfeEfficiency!.toNumber()).toBeCloseTo(0.5, 9);
  });

  it('sums initial risk only when EVERY member has one (all-or-none, like net P/L)', () => {
    const full = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D', initialRiskUsd: D(50) }),
      R({ id: 'b', decisionId: 'D', initialRiskUsd: D(75) }),
    ]);
    expect(full[0]!.initialRiskUsd!.toNumber()).toBe(125);

    const partial = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D2', initialRiskUsd: D(50) }),
      R({ id: 'b', decisionId: 'D2', initialRiskUsd: null }),
    ]);
    expect(partial[0]!.initialRiskUsd).toBeNull();
  });

  it('takes the modal exit type across members (fleet exits can diverge)', () => {
    const out = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D', exitType: 'stop_out' }),
      R({ id: 'b', decisionId: 'D', exitType: 'stop_out' }),
      R({ id: 'c', decisionId: 'D', exitType: 'manual' }),
    ]);
    expect(out[0]!.exitType).toBe('stop_out');
  });

  it('carries the decision confidence from any rated member (it cascades), else null', () => {
    const rated = mergeDecisionRows([
      R({ id: 'a', decisionId: 'D', confidence: null }),
      R({ id: 'b', decisionId: 'D', confidence: 4 }),
    ]);
    expect(rated).toHaveLength(1);
    expect(rated[0]!.confidence).toBe(4);

    const unrated = mergeDecisionRows([
      R({ id: 'a', decisionId: 'E', confidence: null }),
      R({ id: 'b', decisionId: 'E', confidence: null }),
    ]);
    expect(unrated[0]!.confidence).toBeNull();
  });

  it('never merges distinct ungrouped trades, even with identical timestamps', () => {
    const at = {
      openedAtUtc: new Date('2026-07-17T13:30:00.000Z'),
      closedAtUtc: new Date('2026-07-17T13:31:00.000Z'),
    };
    const out = mergeDecisionRows([R({ id: 'a', ...at }), R({ id: 'b', ...at })]);
    expect(out).toHaveLength(2);
  });
});
