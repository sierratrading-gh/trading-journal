import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MarketDataFile } from '@prisma/client';
import type { AppConfigService } from '../src/config/app-config.service';
import { EventsService } from '../src/events/events.service';
import { MarketDataService } from '../src/market-data/market-data.service';
import { ProviderRegistryService } from '../src/market-data/provider-registry.service';
import type { PrismaService } from '../src/prisma/prisma.service';

function createInMemoryPrisma() {
  const rows = new Map<string, MarketDataFile>();
  let idSeq = 1;

  const prisma = {
    symbolAlias: {
      findUnique: vi.fn(async () => null),
    },
    marketDataFile: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; contractSymbol_tradingDate?: { contractSymbol: string; tradingDate: string } } }) => {
        if (where.id) {
          for (const r of rows.values()) if (r.id === where.id) return r;
          return null;
        }
        const key = `${where.contractSymbol_tradingDate!.contractSymbol}|${where.contractSymbol_tradingDate!.tradingDate}`;
        return rows.get(key) ?? null;
      }),
      findMany: vi.fn(async () => [...rows.values()]),
      create: vi.fn(async ({ data }: { data: Partial<MarketDataFile> & { contractSymbol: string; tradingDate: string } }) => {
        const now = new Date();
        const row: MarketDataFile = {
          id: `mdf_${idSeq++}`,
          contractSymbol: data.contractSymbol,
          tradingDate: data.tradingDate,
          resolution: data.resolution ?? '1s',
          provider: data.provider ?? 'pending',
          dataset: data.dataset ?? '',
          filePath: data.filePath ?? null,
          rowCount: data.rowCount ?? null,
          status: data.status ?? 'pending',
          provisional: data.provisional ?? false,
          error: data.error ?? null,
          fetchedAt: data.fetchedAt ?? null,
          createdAt: now,
        };
        rows.set(`${row.contractSymbol}|${row.tradingDate}`, row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MarketDataFile> }) => {
        for (const [k, r] of rows) {
          if (r.id === where.id) {
            const next = { ...r, ...data };
            rows.set(k, next);
            return next;
          }
        }
        throw new Error('not found');
      }),
      upsert: vi.fn(async ({ where, create, update }: {
        where: { contractSymbol_tradingDate: { contractSymbol: string; tradingDate: string } };
        create: Partial<MarketDataFile> & { contractSymbol: string; tradingDate: string };
        update: Partial<MarketDataFile>;
      }) => {
        const key = `${where.contractSymbol_tradingDate.contractSymbol}|${where.contractSymbol_tradingDate.tradingDate}`;
        const existing = rows.get(key);
        if (existing) {
          const next = { ...existing, ...update };
          rows.set(key, next);
          return next;
        }
        const row: MarketDataFile = {
          id: `mdf_${idSeq++}`,
          contractSymbol: create.contractSymbol,
          tradingDate: create.tradingDate,
          resolution: create.resolution ?? '1s',
          provider: create.provider ?? 'pending',
          dataset: create.dataset ?? '',
          filePath: create.filePath ?? null,
          rowCount: create.rowCount ?? null,
          status: create.status ?? 'pending',
          provisional: create.provisional ?? false,
          error: create.error ?? null,
          fetchedAt: create.fetchedAt ?? null,
          createdAt: new Date(),
        };
        rows.set(key, row);
        return row;
      }),
    },
  };
  return { prisma: prisma as unknown as PrismaService, rows };
}

describe('ProviderRegistryService & MarketDataService demand/ingest flow', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('tracks provider heartbeats and online status transitions', () => {
    const events = new EventsService();
    const registry = new ProviderRegistryService(events);
    const t0 = 1_700_000_000_000;

    registry.heartbeat(
      {
        id: 'databento-delayed',
        kind: 'market-data',
        name: 'Databento Historical (1s)',
        resolutions: ['1s'],
        sameDay: false,
        status: 'healthy',
      },
      t0,
    );

    expect(registry.list(t0 + 30_000)[0]).toMatchObject({
      id: 'databento-delayed',
      online: true,
      resolutions: ['1s'],
    });
    expect(registry.list(t0 + 120_000)[0]).toMatchObject({
      id: 'databento-delayed',
      online: false,
    });
  });

  it('queues demand, accepts provisional 1m bars, upgrades to final 1s bars, and blocks downgrade', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tj-md-ingest-'));
    dirs.push(root);

    const { prisma } = createInMemoryPrisma();
    const events = new EventsService();
    const registry = new ProviderRegistryService(events);
    const config = {
      marketDataDir: root,
      exchangeTimezone: 'America/New_York',
    } as AppConfigService;
    const marketData = new MarketDataService(prisma, config, registry, events);

    // 1. Queue demand from an execution on a settled historical date.
    const summary = await marketData.ensureForExecutions([
      { contractSymbol: 'ESM6.CME', execTimeUtc: new Date('2026-06-10T14:35:00Z') },
    ]);
    expect(summary).toEqual({ total: 1, ready: 0, queued: 1 });

    let reqs = await marketData.listRequests();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({
      contractSymbol: 'ESM26',
      symbolRoot: 'ES',
      tradingDate: '2026-06-10',
      reason: 'missing',
    });

    // 2. Provisional 1m provider (e.g. yahoo) delivers bars.
    const r1 = await marketData.ingestBars({
      contractSymbol: 'ESM26',
      tradingDate: '2026-06-10',
      provider: 'yahoo',
      resolution: '1m',
      provisional: true,
      bars: [{ ts: 1781102100, open: 5900, high: 5902, low: 5899.5, close: 5901, volume: 1200 }],
    });
    expect(r1).toMatchObject({ accepted: true, resolution: '1m', provisional: true, rowCount: 1 });

    // Request remains visible as an 'upgrade' candidate for a 1s historical provider.
    reqs = await marketData.listRequests({ includeUpgrades: true });
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ reason: 'upgrade', currentResolution: '1m', currentProvisional: true });

    // 3. Another provider reporting a 'gap' does NOT wipe out the ready provisional bars!
    const gapAttempt = await marketData.ingestBars({
      contractSymbol: 'ESM26',
      tradingDate: '2026-06-10',
      provider: 'other',
      status: 'gap',
    });
    expect(gapAttempt.accepted).toBe(false);
    expect(gapAttempt.reason).toBe('existing_bars_preserved');

    // 4. Authoritative 1s provider (databento-delayed) upgrades the session.
    const r2 = await marketData.ingestBars({
      contractSymbol: 'ESM26',
      tradingDate: '2026-06-10',
      provider: 'databento-delayed',
      dataset: 'GLBX.MDP3',
      resolution: '1s',
      provisional: false,
      bars: [
        { ts: 1781102100, open: 5900, high: 5900.5, low: 5899.75, close: 5900.25, volume: 40 },
        { ts: 1781102101, open: 5900.25, high: 5902, low: 5900.25, close: 5901, volume: 85 },
      ],
    });
    expect(r2).toMatchObject({ accepted: true, resolution: '1s', provisional: false, rowCount: 2 });

    // Session is now settled final 1s -> leaves the demand queue completely.
    reqs = await marketData.listRequests({ includeUpgrades: true });
    expect(reqs).toHaveLength(0);

    // 5. Provisional 1m provider cannot overwrite settled 1s bars.
    const downgrade = await marketData.ingestBars({
      contractSymbol: 'ESM26',
      tradingDate: '2026-06-10',
      provider: 'yahoo',
      resolution: '1m',
      provisional: true,
      bars: [{ ts: 1781102100, open: 5900, high: 5902, low: 5899.5, close: 5901, volume: 1200 }],
    });
    expect(downgrade.accepted).toBe(false);
    expect(downgrade.reason).toBe('precedence_rejected');

    const storedBars = await marketData.readBarsForDates('ESM26', ['2026-06-10']);
    expect(storedBars).toHaveLength(2);
  });
});
