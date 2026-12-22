import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { InstrumentsService } from '../instruments/instruments.service';
import { MarketDataService } from '../market-data/market-data.service';
import { MarketDataRefreshService } from '../market-data/market-data-refresh.service';
import { EventsService } from '../events/events.service';
import { CockpitService } from '../cockpit/cockpit.service';
import { DecisionsService } from '../decisions/decisions.service';
import { buildDedupKey, type NormalizedFill } from '../common/fills';
import { buildOrderEventDedupKey, type NormalizedOrderEvent } from '../common/orders';
import { canonicalContract, extractRoot, isDecodableContract } from '../symbology/futures';
import type { IngestFillMode } from '@trading-journal/shared';

export interface IngestResult {
  received: number;
  inserted: number;
  duplicatesSkipped: number;
  /** Fills dropped before insert (unknown instrument root or invalid qty/price). */
  skipped: number;
  /**
   * Live fills dropped because they predate the account's newest stored fill — the
   * forward-only guard. Stops the auto-importer from re-adding back-dated/erroneous
   * fills after a manual fix. (CSV import is exempt and may backfill any range.)
   */
  staleSkipped: number;
  unknownRoots: string[];
  accountsAffected: number;
  /** True when live ingestion is currently paused in Settings → Reconcile (caller should hold cursors). */
  paused?: boolean;
}

interface TradeSnapshot {
  id: string;
  accountId: string;
  contractSymbol: string;
  openQty: number;
  status: string;
  openedAtUtc: Date;
  closedAtUtc: Date | null;
}

/**
 * Source-agnostic ingestion core for real-time executions ("Live positions & fills").
 * A fill is just an Execution arriving on a different transport, so it flows into the
 * *same* table → the *same* reconstruction engine → the *same* Trade rows (which already
 * support `status: open`). The SierraChart tailer calls this in-process; the public
 * `POST /api/live/fills` endpoint calls it for any other producer. Idempotent: dedup is
 * the `@@unique([accountId, dedupKey])` constraint, with the key built by the *shared*
 * `buildDedupKey`, so the same fill arriving live and again in the end-of-day CSV import
 * collapses to one row.
 */
@Injectable()
export class LiveIngestService {
  private readonly logger = new Logger(LiveIngestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reconstruction: ReconstructionService,
    private readonly instruments: InstrumentsService,
    private readonly marketData: MarketDataService,
    private readonly marketDataRefresh: MarketDataRefreshService,
    private readonly events: EventsService,
    private readonly cockpit: CockpitService,
    private readonly decisions: DecisionsService,
  ) {}

  /**
   * Whether real-time ingestion is paused (persisted `liveIngestPaused` setting). The
   * SierraChart tailer checks this before reading files (so its cursor never advances
   * over fills it skipped), and `ingestFills` enforces it as the single choke point.
   */
  async isPaused(): Promise<boolean> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: 'liveIngestPaused' },
      select: { value: true },
    });
    return row?.value === true;
  }

  async ingestFills(
    source: string,
    fills: NormalizedFill[],
    opts?: { mode?: IngestFillMode },
  ): Promise<IngestResult> {
    const mode: IngestFillMode = opts?.mode ?? 'live';
    const result: IngestResult = {
      received: fills.length,
      inserted: 0,
      duplicatesSkipped: 0,
      skipped: 0,
      staleSkipped: 0,
      unknownRoots: [],
      accountsAffected: 0,
    };
    if (fills.length === 0) return result;

    // Live ingestion paused (e.g. during a purge + manual re-import). Only pauses `live`
    // streams; explicit `backfill` imports are allowed through.
    if (mode === 'live' && (await this.isPaused())) {
      this.logger.warn(`Live ingest paused — held ${fills.length} ${source} fill(s); resume in Settings.`);
      return { ...result, paused: true };
    }

    // Resolve instruments by root. Non-futures fills (equity/option/crypto/forex)
    // auto-register cleanly with pointValue=1; unknown futures roots are skipped so
    // contract multipliers are never guessed silently.
    const rootMap = await this.instruments.loadRootMap();
    const unknown = new Set<string>();
    const usable: NormalizedFill[] = [];
    for (const f of fills) {
      if (!(f.qty > 0) || !Number.isFinite(f.price)) {
        result.skipped++;
        continue;
      }
      const isNonFutures = f.assetClass && f.assetClass !== 'futures';
      const root = isNonFutures
        ? f.contractSymbol.trim().toUpperCase()
        : extractRoot(f.contractSymbol);
      if (!rootMap.has(root)) {
        if (isNonFutures && f.assetClass && f.assetClass !== 'futures') {
          const created = await this.instruments.ensureNonFuturesInstrument(root, f.assetClass);
          rootMap.set(created.symbolRoot, created);
        } else {
          unknown.add(root);
          result.skipped++;
          continue;
        }
      }
      usable.push(f);
    }
    result.unknownRoots = [...unknown];
    if (unknown.size > 0) {
      this.logger.warn(
        `Live fills referenced unknown instrument root(s): ${[...unknown].join(', ')} — skipped (map the symbol in Settings or add the instrument; they import at EOD).`,
      );
    }
    if (usable.length === 0) return result;

    // Upsert accounts, attaching the default commission profile (mirrors the importer).
    const defaultProfile = await this.prisma.commissionProfile.findFirst({
      where: { isDefault: true },
      select: { id: true },
    });
    const accountByIdentifier = new Map<string, string>();
    for (const identifier of new Set(usable.map((f) => f.accountIdentifier))) {
      const account = await this.prisma.account.upsert({
        where: { identifier },
        create: { identifier, sourceLabel: source, commissionProfileId: defaultProfile?.id ?? null },
        update: {},
      });
      accountByIdentifier.set(identifier, account.id);
    }

    // Forward-only guard (`live` mode only — `backfill` providers and CSV imports may
    // backfill historical ranges freely, deduping on `(accountId, dedupKey)`).
    const maxByAccount = new Map<string, Date>();
    const accountIds = [...new Set(accountByIdentifier.values())];
    if (mode === 'live' && accountIds.length > 0) {
      const maxRows = await this.prisma.execution.groupBy({
        by: ['accountId'],
        where: { accountId: { in: accountIds } },
        _max: { execTimeUtc: true },
      });
      for (const r of maxRows) if (r._max.execTimeUtc) maxByAccount.set(r.accountId, r._max.execTimeUtc);
    }

    // Record raw→canonical symbol aliases (reviewable in Settings → Symbols), like import.
    const yearBySymbol = new Map<string, number>();
    for (const f of usable) {
      if (!yearBySymbol.has(f.contractSymbol)) yearBySymbol.set(f.contractSymbol, Number(f.execTimeUtc.slice(0, 4)));
    }
    for (const [raw, year] of yearBySymbol) {
      await this.prisma.symbolAlias.upsert({
        where: { rawSymbol: raw },
        create: { rawSymbol: raw, canonicalSymbol: canonicalContract(raw, year), decoded: isDecodableContract(raw) },
        update: {},
      });
    }

    // One rolling "live" batch per (source, account, session-day) — the Execution FK
    // needs a batch, and per-day grouping mirrors the daily files for traceability/delete.
    const batchByKey = new Map<string, string>();
    const batchIdFor = async (identifier: string, day: string): Promise<string> => {
      const sourceKey = `live:${source}:${identifier}:${day}`;
      const cached = batchByKey.get(sourceKey);
      if (cached) return cached;
      const batch = await this.prisma.importBatch.upsert({
        where: { sourceKey },
        create: {
          sourceKey,
          label: `Live (${source}) — ${identifier} — ${day}`,
          source: `${source}_live`,
          originalFilename: sourceKey,
          status: 'ready',
        },
        update: {},
        select: { id: true },
      });
      batchByKey.set(sourceKey, batch.id);
      return batch.id;
    };

    const affected = new Set<string>();
    const rows: Prisma.ExecutionCreateManyInput[] = [];
    for (const f of usable) {
      const accountId = accountByIdentifier.get(f.accountIdentifier)!;
      // Drop fills older than the account's newest stored fill (forward-only). Strictly
      // older only, so a same-instant fill is never lost — exact dupes still collapse on
      // the (accountId, dedupKey) constraint below.
      const accountMax = maxByAccount.get(accountId);
      if (accountMax && new Date(f.execTimeUtc) < accountMax) {
        result.staleSkipped++;
        continue;
      }
      const contractSymbol = f.contractSymbol.toUpperCase();
      const rootKey =
        f.assetClass && f.assetClass !== 'futures' ? contractSymbol : extractRoot(contractSymbol);
      const day = f.execTimeUtc.slice(0, 10);
      const batchId = await batchIdFor(f.accountIdentifier, day);
      rows.push({
        importBatchId: batchId,
        accountId,
        instrumentId: rootMap.get(rootKey)!.id,
        contractSymbol,
        side: f.side,
        qty: f.qty,
        price: f.price,
        execTimeUtc: new Date(f.execTimeUtc),
        externalId: f.orderId ?? f.externalId ?? null,
        dedupKey: buildDedupKey({ orderId: f.orderId, fillId: f.fillId, externalId: f.externalId }, f),
        seq: f.seq ?? 0,
        rawRow: f as unknown as Prisma.InputJsonValue,
      });
      affected.add(accountId);
    }

    const before = await this.snapshotOpen([...affected]);
    const ins = await this.prisma.execution.createMany({ data: rows, skipDuplicates: true });
    result.inserted = ins.count;
    result.duplicatesSkipped = rows.length - ins.count;

    // Keep live batch `rowCount` accurate and immediately prune any empty batch shells
    // (e.g. a 100%-duplicate push that created a fresh batch with 0 surviving executions).
    const touchedBatchIds = [...batchByKey.values()];
    if (touchedBatchIds.length > 0) {
      const counts = await this.prisma.execution.groupBy({
        by: ['importBatchId'],
        where: { importBatchId: { in: touchedBatchIds } },
        _count: { _all: true },
      });
      const countByBatch = new Map(counts.map((c) => [c.importBatchId, c._count._all]));
      const emptyIds: string[] = [];
      for (const batchId of touchedBatchIds) {
        const cnt = countByBatch.get(batchId) ?? 0;
        if (cnt === 0) emptyIds.push(batchId);
        else {
          await this.prisma.importBatch.update({
            where: { id: batchId },
            data: { rowCount: cnt },
          });
        }
      }
      if (emptyIds.length > 0) {
        await this.prisma.importBatch.deleteMany({ where: { id: { in: emptyIds } } });
      }
    }

    if (ins.count > 0) {
      result.accountsAffected = affected.size;
      // Each account's executions/trades are independent — recompute affected accounts
      // concurrently (bounded to 8) so a 7-account copy burst finishes in ~1 account's time.
      const affectedIds = [...affected];
      const concurrency = 8;
      for (let i = 0; i < affectedIds.length; i += concurrency) {
        await Promise.all(
          affectedIds.slice(i, i + concurrency).map((accountId) => this.reconstruction.recomputeAccount(accountId)),
        );
      }
      // Re-derive decision membership for the batch's window: newly-opened trades open
      // at their opening fill's time, so [min, max] of the batch covers them all (fills
      // that merely extend/close an older trade never change its grouping — grouping
      // keys on open time). Steady-state cost is two reads (see DecisionsService).
      {
        const times = rows.map((r) => (r.execTimeUtc as Date).getTime());
        await this.decisions
          .regroup({ fromUtc: new Date(Math.min(...times)), toUtc: new Date(Math.max(...times)) })
          .catch((err) =>
            this.logger.warn(`Decision regroup failed: ${err instanceof Error ? err.message : String(err)}`),
          );
      }
      const after = await this.snapshotOpen([...affected]);
      const closedTradeIds = this.emitTradeEvents(before, after);
      // Run the tilt engine for the affected accounts over the live session — persists +
      // pushes any newly-fired alerts. Best-effort: never let it break fill ingestion.
      void this.cockpit.evaluateTilt([...affected]).catch((err) =>
        this.logger.warn(`Tilt evaluation failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      // A trade just went flat → fetch its session bars and compute MFE/MAE *off* the hot
      // path, so the position still surfaces instantly and the excursions fill in a moment
      // later (the UI refreshes on the follow-up event).
      if (closedTradeIds.length > 0) {
        void this.enrichClosedTrades(closedTradeIds).catch((err) =>
          this.logger.warn(`Excursion enrichment failed: ${err instanceof Error ? err.message : String(err)}`),
        );
        // A close starts the automatic post-close cooldown, and the enforcer study
        // engages the platform lock off that window. Push a fresh snapshot now
        // instead of leaving the first seconds of the cooldown unenforced until the
        // gateway's ~15s heartbeat.
        this.cockpit.emitEnforcementChanged();
      }
    }
    return result;
  }

  /**
   * Persist order-lifecycle events (the order-plane sibling of `ingestFills`). Pure
   * append-only capture: no instrument gate (events keep their raw contract symbol), no
   * reconstruction, no SSE — consumers (R-attribution, stop-adherence) read the table
   * later. Idempotent via the `(accountId, dedupKey)` unique with a content-hash key, so
   * the tailer can re-feed whole files freely. Respects the ingest pause like fills.
   */
  async ingestOrderEvents(
    source: string,
    events: NormalizedOrderEvent[],
  ): Promise<{ received: number; inserted: number; duplicatesSkipped: number; paused?: boolean }> {
    const result = { received: events.length, inserted: 0, duplicatesSkipped: 0 };
    if (events.length === 0) return result;
    if (await this.isPaused()) return { ...result, paused: true };

    // Upsert accounts exactly like the fill path (an order event can precede the first
    // fill of a brand-new account), attaching the default commission profile.
    const defaultProfile = await this.prisma.commissionProfile.findFirst({
      where: { isDefault: true },
      select: { id: true },
    });
    const accountByIdentifier = new Map<string, string>();
    for (const identifier of new Set(events.map((e) => e.accountIdentifier))) {
      const account = await this.prisma.account.upsert({
        where: { identifier },
        create: { identifier, sourceLabel: source, commissionProfileId: defaultProfile?.id ?? null },
        update: {},
      });
      accountByIdentifier.set(identifier, account.id);
    }

    const rows: Prisma.OrderEventCreateManyInput[] = events.map((e) => ({
      accountId: accountByIdentifier.get(e.accountIdentifier)!,
      source: e.source ?? source,
      contractSymbol: e.contractSymbol.toUpperCase(),
      internalOrderId: e.internalOrderId ?? null,
      serviceOrderId: e.serviceOrderId ?? null,
      clientOrderId: e.clientOrderId ?? null,
      linkedServiceOrderId: e.linkedServiceOrderId ?? null,
      fillExecutionId: e.fillExecutionId ?? null,
      orderType: e.orderType ?? null,
      side: e.side ?? null,
      qty: e.qty ?? null,
      filledQty: e.filledQty ?? null,
      price: e.price ?? null,
      price2: e.price2 ?? null,
      fillPrice: e.fillPrice ?? null,
      statusCode: e.statusCode ?? null,
      status: e.status,
      action: e.action,
      note: e.note ?? null,
      positionQty: e.positionQty ?? null,
      eventTimeUtc: new Date(e.eventTimeUtc),
      transTimeUtc: e.transTimeUtc ? new Date(e.transTimeUtc) : null,
      seq: e.seq ?? 0,
      dedupKey: buildOrderEventDedupKey(e),
      rawTags: e.rawTags ? (e.rawTags as Prisma.InputJsonValue) : Prisma.JsonNull,
    }));
    const ins = await this.prisma.orderEvent.createMany({ data: rows, skipDuplicates: true });
    result.inserted = ins.count;
    result.duplicatesSkipped = rows.length - ins.count;
    return result;
  }

  /** Open/closed snapshot of an account's trades, keyed by stable trade key, for diffing. */
  private async snapshotOpen(accountIds: string[]): Promise<Map<string, TradeSnapshot>> {
    if (accountIds.length === 0) return new Map();
    const trades = await this.prisma.trade.findMany({
      where: { accountId: { in: accountIds } },
      select: {
        id: true,
        key: true,
        accountId: true,
        contractSymbol: true,
        openQty: true,
        status: true,
        openedAtUtc: true,
        closedAtUtc: true,
      },
    });
    return new Map(
      trades.map((t) => [
        t.key,
        {
          id: t.id,
          accountId: t.accountId,
          contractSymbol: t.contractSymbol,
          openQty: t.openQty,
          status: t.status,
          openedAtUtc: t.openedAtUtc,
          closedAtUtc: t.closedAtUtc,
        },
      ]),
    );
  }

  /**
   * Emit SSE events for the open→closed / size deltas a recompute produced; returns the
   * ids of trades that *newly closed* this batch so the caller can compute their excursions.
   */
  private emitTradeEvents(before: Map<string, TradeSnapshot>, after: Map<string, TradeSnapshot>): string[] {
    const closed: string[] = [];
    for (const [key, t] of after) {
      const prev = before.get(key);
      const base = { accountId: t.accountId, tradeId: t.id, contractSymbol: t.contractSymbol };
      const openedAt = t.openedAtUtc.toISOString();
      const closedAt = (t.closedAtUtc ?? t.openedAtUtc).toISOString();
      if (!prev) {
        if (t.status === 'open') this.events.emit({ kind: 'trade.opened', ...base, openQty: t.openQty, triggeredAt: openedAt });
        else {
          this.events.emit({ kind: 'trade.closed', ...base, openQty: 0, triggeredAt: closedAt });
          closed.push(t.id);
        }
      } else if (prev.status === 'open' && t.status === 'closed') {
        this.events.emit({ kind: 'trade.closed', ...base, openQty: 0, triggeredAt: closedAt });
        closed.push(t.id);
      } else if (t.status === 'open' && prev.openQty !== t.openQty) {
        this.events.emit({ kind: 'trade.updated', ...base, openQty: t.openQty });
      }
    }
    return closed;
  }

  /**
   * Fetch session bars for trades that just closed and compute their MFE/MAE — the same
   * enrichment the EOD import does, but scoped to the closed trades and run off the ingest
   * hot path. `ensureForExecutions` reuses already-fetched days, so re-runs are cheap.
   */
  private async enrichClosedTrades(tradeIds: string[]): Promise<void> {
    const trades = await this.prisma.trade.findMany({
      where: { id: { in: tradeIds }, status: 'closed' },
      select: { id: true, accountId: true, contractSymbol: true, openedAtUtc: true, closedAtUtc: true },
    });
    if (trades.length === 0) return;
    const points = trades.flatMap((t) => [
      { contractSymbol: t.contractSymbol, execTimeUtc: t.openedAtUtc },
      ...(t.closedAtUtc ? [{ contractSymbol: t.contractSymbol, execTimeUtc: t.closedAtUtc }] : []),
    ]);
    await this.marketData.ensureForExecutions(points);
    // That read ends around the exit — re-read each market once it's been quiet a while
    // so the chart shows what price did after the close.
    for (const t of trades) if (t.closedAtUtc) await this.marketDataRefresh.schedule(t.contractSymbol, t.closedAtUtc);
    await this.reconstruction.computeExcursionsForTrades(trades.map((t) => t.id));
    // MFE/MAE are populated now — nudge the UI to refresh the affected trades/detail.
    for (const accountId of new Set(trades.map((t) => t.accountId))) {
      this.events.emit({ kind: 'trade.updated', accountId });
    }
  }
}
