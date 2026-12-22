import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_COCKPIT_SETTINGS, appMessage } from '@trading-journal/shared';
import { DecisionsService } from '../src/decisions/decisions.service';
import { CockpitService } from '../src/cockpit/cockpit.service';
import { EventsService } from '../src/events/events.service';

describe('DecisionsService.regroup annotation inheritance', () => {
  it('backfills confidence, planning, reviewedAt, playbookId, and tags onto late-arriving siblings without overwriting explicit values', async () => {
    const t0 = new Date('2026-12-22T14:30:00.000Z');
    const t1 = new Date('2026-12-22T14:30:00.250Z');
    const t2 = new Date('2026-12-22T14:30:00.500Z');
    const reviewedAt = new Date('2026-12-22T14:31:00.000Z');

    const tradeUpdates: Array<{ where: unknown; data: unknown }> = [];
    const tagCreates: Array<{ data: unknown; skipDuplicates?: boolean }> = [];

    const prisma = {
      trade: {
        findMany: vi
          .fn()
          // 1. regroup() initial trade fetch
          .mockResolvedValueOnce([
            {
              id: 'tr1',
              accountId: 'acc1',
              contractSymbol: 'MESZ26',
              direction: 'long',
              openedAtUtc: t0,
              decisionId: 'dec1',
              decisionOverrideKey: null,
            },
            {
              id: 'tr2',
              accountId: 'acc2',
              contractSymbol: 'MESZ26',
              direction: 'long',
              openedAtUtc: t1,
              decisionId: null, // late-arriving sibling
              decisionOverrideKey: null,
            },
            {
              id: 'tr3',
              accountId: 'acc3',
              contractSymbol: 'MESZ26',
              direction: 'long',
              openedAtUtc: t2,
              decisionId: null, // late-arriving sibling with explicit confidence already set
              decisionOverrideKey: null,
            },
          ])
          // 2. propagateClusterAnnotations() member fetch
          .mockResolvedValueOnce([
            {
              id: 'tr1',
              confidence: 5,
              planning: 'planned',
              reviewedAt,
              playbookId: 'pb1',
              tags: [{ tagId: 'tag-strat' }],
            },
            {
              id: 'tr2',
              confidence: null,
              planning: null,
              reviewedAt: null,
              playbookId: null,
              tags: [],
            },
            {
              id: 'tr3',
              confidence: 3, // explicit value must NOT be overwritten
              planning: null,
              reviewedAt: null,
              playbookId: null,
              tags: [{ tagId: 'tag-other' }], // already has tags, must NOT be overwritten
            },
          ]),
        updateMany: vi.fn(async (arg: { where: unknown; data: unknown }) => {
          tradeUpdates.push(arg);
          return { count: 1 };
        }),
      },
      decision: {
        findMany: vi.fn().mockResolvedValueOnce([{ id: 'dec1', key: `dec:MESZ6|long|${t0.toISOString()}` }]),
        upsert: vi.fn().mockResolvedValueOnce({ id: 'dec1' }),
        deleteMany: vi.fn().mockResolvedValueOnce({ count: 0 }),
      },
      tradeTag: {
        createMany: vi.fn(async (arg: { data: unknown; skipDuplicates?: boolean }) => {
          tagCreates.push(arg);
          return { count: 1 };
        }),
      },
    };

    const svc = new DecisionsService(prisma as never);
    const res = await svc.regroup({ fromUtc: t0, toUtc: t2 });

    expect(res).toEqual({ decisions: 1, trades: 2 });
    // First updateMany assigns decisionId to stale trades [tr2, tr3]
    expect(tradeUpdates[0]).toEqual({ where: { id: { in: ['tr2', 'tr3'] } }, data: { decisionId: 'dec1' } });
    // Confidence backfilled ONLY onto tr2 (tr3 kept its explicit confidence=3)
    expect(tradeUpdates).toContainEqual({ where: { id: { in: ['tr2'] } }, data: { confidence: 5 } });
    // Planning, reviewedAt, playbookId backfilled onto [tr2, tr3]
    expect(tradeUpdates).toContainEqual({ where: { id: { in: ['tr2', 'tr3'] } }, data: { planning: 'planned' } });
    expect(tradeUpdates).toContainEqual({ where: { id: { in: ['tr2', 'tr3'] } }, data: { reviewedAt } });
    expect(tradeUpdates).toContainEqual({ where: { id: { in: ['tr2', 'tr3'] } }, data: { playbookId: 'pb1' } });
    // Tags copied ONLY onto untagged tr2 (union of existing sibling tags; tr3 kept its own tags)
    expect(tagCreates).toEqual([
      {
        data: [
          { tradeId: 'tr2', tagId: 'tag-strat' },
          { tradeId: 'tr2', tagId: 'tag-other' },
        ],
        skipDuplicates: true,
      },
    ]);
  });
});

describe('CockpitService decision-level alert grouping & dismissal', () => {
  it('acknowledgeAlert cascades across all unacknowledged alerts in the same decision', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 7 });
    const prisma = {
      cockpitAlert: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'al-1',
          tradingDate: '2026-12-22',
          trade: { decisionId: 'dec-42' },
        }),
        updateMany,
      },
    };
    const svc = new CockpitService(prisma as never, {} as never, new EventsService(), {} as never);
    await svc.acknowledgeAlert('al-1');

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0]![0]).toMatchObject({
      where: {
        tradingDate: '2026-12-22',
        acknowledgedAt: null,
        OR: [{ id: 'al-1' }, { trade: { decisionId: 'dec-42' } }],
      },
    });
  });

  it('acknowledgeAlerts batch-acknowledges ids and cascades to sibling decision alerts', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 7 });
    const prisma = {
      cockpitAlert: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'al-1', tradingDate: '2026-12-22', trade: { decisionId: 'dec-42' } },
          { id: 'al-2', tradingDate: '2026-12-22', trade: null },
        ]),
        updateMany,
      },
    };
    const svc = new CockpitService(prisma as never, {} as never, new EventsService(), {} as never);
    await svc.acknowledgeAlerts(['al-1', 'al-2']);

    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0]![0]).toMatchObject({
      where: {
        acknowledgedAt: null,
        OR: [
          { id: { in: ['al-1', 'al-2'] } },
          { tradingDate: '2026-12-22', trade: { decisionId: { in: ['dec-42'] } } },
        ],
      },
    });
  });

  it('evaluateTilt auto-acknowledges and suppresses SSE for late-arriving sibling on an already-dismissed decision', async () => {
    const now = Date.now();
    const lossClose = new Date(now - 30_000);
    const revengeOpen = new Date(now - 5_000);
    const createdAlerts: Array<{ data: Record<string, unknown> }> = [];
    const emitted: unknown[] = [];

    const events = new EventsService();
    events.stream.subscribe((e) => emitted.push(e));

    const prisma = {
      dayPlan: { findUnique: vi.fn().mockResolvedValue(null) },
      cockpitCooldown: { findUnique: vi.fn().mockResolvedValue(null) },
      ifThenPlan: { findMany: vi.fn().mockResolvedValue([]) },
      cockpitAlert: {
        findMany: vi.fn().mockResolvedValue([
          {
            accountId: 'acc1',
            type: 'revenge',
            tradeId: 'tr-acc1-2',
            acknowledgedAt: new Date(now - 1_000),
            trade: { decisionId: 'dec-revenge' },
          },
        ]),
        create: vi.fn(async (arg: { data: Record<string, unknown> }) => {
          createdAlerts.push(arg);
          return arg.data;
        }),
      },
      account: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'acc2',
          identifier: 'APEX-2',
          dailyMaxLossUsd: null,
          cockpitAlertsMuted: false,
        }),
      },
      trade: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'tr-acc2-1',
            decisionId: 'dec-prior',
            openedAtUtc: new Date(now - 120_000),
            closedAtUtc: lossClose,
            status: 'closed',
            qtyTotal: 1,
            netPnl: { toNumber: () => -250 },
            grossPnl: { toNumber: () => -250 },
            pnlTicks: { toNumber: () => -20 },
            instrument: { scratchTicks: 2 },
          },
          {
            id: 'tr-acc2-2',
            decisionId: 'dec-revenge',
            openedAtUtc: revengeOpen,
            closedAtUtc: null,
            status: 'open',
            qtyTotal: 1,
            netPnl: null,
            grossPnl: null,
            pnlTicks: null,
            instrument: { scratchTicks: 2 },
          },
        ]),
      },
    };
    const settings = {
      get: vi.fn().mockResolvedValue({
        displayTimezone: 'UTC',
        cockpit: DEFAULT_COCKPIT_SETTINGS,
      }),
    };

    const svc = new CockpitService(prisma as never, settings as never, events, {} as never);
    await svc.evaluateTilt(['acc2']);

    expect(createdAlerts).toHaveLength(1);
    expect(createdAlerts[0]!.data.type).toBe('revenge');
    expect(createdAlerts[0]!.data.acknowledgedAt).toBeInstanceOf(Date);
    expect(emitted).toHaveLength(0);
    // Reference appMessage to keep imports clean
    expect(appMessage('cockpit.alert.revenge', { account: 'APEX-2', seconds: 25 }).code).toBe(
      'cockpit.alert.revenge',
    );
  });
});
