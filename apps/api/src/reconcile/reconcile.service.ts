import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  appMessage,
  type AppMessage,
  type ReconcileDiagnosisDto,
  type ReconcilePurgePreviewDto,
  type ReconcileRequest,
  type TradeListItemDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { DecisionsService } from '../decisions/decisions.service';
import { TradesService } from '../trades/trades.service';
import { AppException } from '../common/app-error';
import { canonicalContract } from '../symbology/futures';
import { findDriftCandidates, type DriftExecutionInput } from './drift';

@Injectable()
export class ReconcileService {
  private readonly logger = new Logger(ReconcileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reconstruction: ReconstructionService,
    private readonly trades: TradesService,
    private readonly decisions: DecisionsService,
  ) {}

  /** Every currently-open position, newest first — the reconciliation worklist. */
  listOpen(): Promise<TradeListItemDto[]> {
    return this.trades.listOpen();
  }

  /**
   * Diagnose a stuck-open trade: surface same-account executions that decode to the
   * trade's canonical contract but are stored under a different raw symbol (drift),
   * with the position they would net to if merged.
   */
  async diagnose(tradeId: string): Promise<ReconcileDiagnosisDto> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      include: { instrument: true, account: { select: { identifier: true } } },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    if (trade.status !== 'open') throw AppException.of('error.reconcile.notOpen', { tradeId }, 409);

    const referenceYear = trade.openedAtUtc.getUTCFullYear();

    // Same account, any *other* raw symbol — the drift helper keeps only those that
    // canonicalize to this trade's contract. We carry an annotation flag so the UI can
    // warn that merging will absorb (and delete) a phantom trade that has notes.
    const others = await this.prisma.execution.findMany({
      where: { accountId: trade.accountId, contractSymbol: { not: trade.contractSymbol } },
      select: {
        id: true,
        contractSymbol: true,
        side: true,
        qty: true,
        execTimeUtc: true,
        tradeLinks: {
          select: {
            trade: { select: { _count: { select: { notes: true, screenshots: true, tags: true } } } },
          },
        },
      },
    });

    const inputs: DriftExecutionInput[] = others.map((e) => ({
      id: e.id,
      contractSymbol: e.contractSymbol,
      side: e.side,
      qty: e.qty,
      execTimeUtc: e.execTimeUtc.toISOString(),
      fromTradeHasAnnotations: e.tradeLinks.some(
        (l) => l.trade._count.notes + l.trade._count.screenshots + l.trade._count.tags > 0,
      ),
    }));

    const { candidates, projectedOpenQty } = findDriftCandidates(
      { contractSymbol: trade.contractSymbol, openQty: trade.openQty, referenceYear },
      inputs,
    );

    return {
      trade: {
        id: trade.id,
        key: trade.key,
        accountId: trade.accountId,
        accountIdentifier: trade.account.identifier,
        contractSymbol: trade.contractSymbol,
        canonicalSymbol: canonicalContract(trade.contractSymbol, referenceYear),
        symbolRoot: trade.instrument.symbolRoot,
        direction: trade.direction,
        openQty: trade.openQty,
        openedAtUtc: trade.openedAtUtc.toISOString(),
        numExecutions: trade.numExecutions,
        avgEntry: trade.avgEntry.toNumber(),
      },
      candidates,
      projectedOpenQty,
    };
  }

  /**
   * Read-only blast-radius preview for a purge: how many executions/trades on this
   * account fall on or after the cutoff. Trades are derived, so the purge removes the
   * underlying executions — this counts those plus the trades that would vanish or be
   * truncated, so the user sees the damage before confirming.
   */
  async purgePreview(accountId: string, fromUtc: string): Promise<ReconcilePurgePreviewDto> {
    const from = this.parseCutoff(fromUtc);
    await this.assertAccount(accountId);

    const [executionsToDelete, agg, tradesToDelete, tradesStraddling] = await Promise.all([
      this.prisma.execution.count({ where: { accountId, execTimeUtc: { gte: from } } }),
      this.prisma.execution.aggregate({
        where: { accountId, execTimeUtc: { gte: from } },
        _min: { execTimeUtc: true },
        _max: { execTimeUtc: true },
      }),
      this.prisma.trade.count({ where: { accountId, openedAtUtc: { gte: from } } }),
      this.prisma.trade.count({
        where: {
          accountId,
          openedAtUtc: { lt: from },
          executionLinks: { some: { execution: { execTimeUtc: { gte: from } } } },
        },
      }),
    ]);

    return {
      accountId,
      fromUtc: from.toISOString(),
      executionsToDelete,
      tradesToDelete,
      tradesStraddling,
      earliestDeletedUtc: agg._min.execTimeUtc?.toISOString() ?? null,
      latestDeletedUtc: agg._max.execTimeUtc?.toISOString() ?? null,
    };
  }

  /**
   * Permanently delete an account's executions on or after the cutoff, then recompute.
   * Deleting executions cascades their trade links; the recompute rebuilds the surviving
   * (earlier) trades and drops any that no longer exist. Irreversible — guarded by the UI.
   */
  async purge(accountId: string, fromUtc: string): Promise<AppMessage<'reconcile.purged'>> {
    const from = this.parseCutoff(fromUtc);
    await this.assertAccount(accountId);

    const tradesBefore = await this.prisma.trade.count({ where: { accountId } });
    const touchedBatches = await this.prisma.execution.findMany({
      where: { accountId, execTimeUtc: { gte: from } },
      select: { importBatchId: true },
      distinct: ['importBatchId'],
    });
    const del = await this.prisma.execution.deleteMany({ where: { accountId, execTimeUtc: { gte: from } } });
    if (touchedBatches.length > 0) {
      const batchIds = touchedBatches.map((b) => b.importBatchId);
      const remaining = await this.prisma.execution.groupBy({
        by: ['importBatchId'],
        where: { importBatchId: { in: batchIds } },
        _count: { _all: true },
      });
      const countByBatch = new Map(remaining.map((r) => [r.importBatchId, r._count._all]));
      const batches = await this.prisma.importBatch.findMany({
        where: { id: { in: batchIds } },
        select: { id: true, sourceKey: true, source: true },
      });
      const emptyProgrammatic: string[] = [];
      for (const b of batches) {
        const isProgrammatic = b.sourceKey !== null || b.source === 'manual_reconcile';
        if (!isProgrammatic) continue;
        const cnt = countByBatch.get(b.id) ?? 0;
        if (cnt === 0) emptyProgrammatic.push(b.id);
        else await this.prisma.importBatch.update({ where: { id: b.id }, data: { rowCount: cnt } });
      }
      if (emptyProgrammatic.length > 0) {
        await this.prisma.importBatch.deleteMany({ where: { id: { in: emptyProgrammatic } } });
      }
    }
    await this.reconstruction.recomputeAccount(accountId);
    await this.decisions.regroup(); // re-keyed trades need fresh decision membership
    const tradesAfter = await this.prisma.trade.count({ where: { accountId } });

    this.logger.log(
      `Purged account ${accountId} from ${from.toISOString()}: ${del.count} executions, ${tradesBefore - tradesAfter} trades removed`,
    );
    return appMessage('reconcile.purged', {
      executionsRemoved: del.count,
      tradesRemoved: Math.max(0, tradesBefore - tradesAfter),
    });
  }

  private parseCutoff(fromUtc: string): Date {
    const from = new Date(fromUtc);
    if (Number.isNaN(from.getTime())) throw AppException.of('error.validation', { field: 'fromUtc' }, 400);
    return from;
  }

  private async assertAccount(accountId: string): Promise<void> {
    const acct = await this.prisma.account.findUnique({ where: { id: accountId }, select: { id: true } });
    if (!acct) throw AppException.of('error.notFound', { resource: 'account' }, 404);
  }

  /** Apply a reconciliation action to a stuck-open trade, then recompute the account. */
  async resolve(
    tradeId: string,
    req: ReconcileRequest,
  ): Promise<AppMessage<'reconcile.rekeyed'> | AppMessage<'reconcile.manualClosed'>> {
    const trade = await this.prisma.trade.findUnique({ where: { id: tradeId } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    if (trade.status !== 'open') throw AppException.of('error.reconcile.notOpen', { tradeId }, 409);

    if (req.action === 'rekey') return this.rekey(trade, req.executionIds);
    return this.manualClose(trade, req.exitPrice, req.exitTimeUtc);
  }

  /**
   * Re-point drifted executions onto the open trade's contract symbol so the engine
   * nets them against the open position. The trade key is `account|contract|openExecId`,
   * so keeping the *opening* fill's symbol (this trade's) preserves the trade's identity —
   * its notes/screenshots/tags survive the recompute that follows.
   */
  private async rekey(
    trade: { id: string; key: string; accountId: string; instrumentId: string; contractSymbol: string; openedAtUtc: Date },
    executionIds: string[],
  ): Promise<AppMessage<'reconcile.rekeyed'>> {
    if (!executionIds.length) throw AppException.of('error.reconcile.invalidExecutions', {}, 400);

    const referenceYear = trade.openedAtUtc.getUTCFullYear();
    const canonical = canonicalContract(trade.contractSymbol, referenceYear);

    const execs = await this.prisma.execution.findMany({
      where: { id: { in: executionIds }, accountId: trade.accountId },
      select: { id: true, contractSymbol: true, rawRow: true },
    });

    // Only genuine drift may be re-keyed: every selected execution must belong to this
    // account, sit under a *different* raw symbol, and decode to the *same* canonical
    // contract. Anything else would silently move unrelated fills between contracts.
    const valid =
      execs.length === executionIds.length &&
      execs.every(
        (e) =>
          e.contractSymbol !== trade.contractSymbol &&
          canonicalContract(e.contractSymbol, referenceYear) === canonical,
      );
    if (!valid) throw AppException.of('error.reconcile.invalidExecutions', {}, 400);

    const reconciledAt = new Date().toISOString();
    for (const e of execs) {
      const raw =
        e.rawRow && typeof e.rawRow === 'object' && !Array.isArray(e.rawRow)
          ? (e.rawRow as Record<string, unknown>)
          : {};
      await this.prisma.execution.update({
        where: { id: e.id },
        data: {
          contractSymbol: trade.contractSymbol,
          instrumentId: trade.instrumentId,
          rawRow: { ...raw, _reconciledFrom: e.contractSymbol, _reconciledAt: reconciledAt } as Prisma.InputJsonValue,
        },
      });
    }

    await this.reconstruction.recomputeAccount(trade.accountId);
    await this.decisions.regroup(); // re-keyed trades need fresh decision membership

    // A full account rebuild can re-derive *all* trades on this contract (when the
    // orphaned lot had been contaminating later fills), so the launched trade's key
    // may no longer exist. The truthful "are you flat now?" signal is whether any open
    // trade remains for this canonical contract — not the status of the original row.
    const open = await this.prisma.trade.findMany({
      where: { accountId: trade.accountId, status: 'open' },
      select: { contractSymbol: true, openedAtUtc: true },
    });
    const closed = !open.some(
      (o) => canonicalContract(o.contractSymbol, o.openedAtUtc.getUTCFullYear()) === canonical,
    );
    return appMessage('reconcile.rekeyed', {
      contractSymbol: trade.contractSymbol,
      mergedExecutions: execs.length,
      closed,
    });
  }

  /**
   * Inject one synthetic offsetting fill at a user-supplied price/time to flatten the
   * position, then recompute. The dedup key `recon:<tradeKey>` is deterministic, so the
   * unique (account, dedupKey) constraint makes this idempotent — re-running never
   * double-closes — and the fill is flagged manual in `rawRow` for audit.
   */
  private async manualClose(
    trade: { id: string; key: string; accountId: string; instrumentId: string; contractSymbol: string; direction: 'long' | 'short'; openQty: number },
    exitPrice: number,
    exitTimeUtc?: string,
  ): Promise<AppMessage<'reconcile.manualClosed'>> {
    const qty = Math.abs(trade.openQty);
    if (qty === 0 || !Number.isFinite(exitPrice)) {
      throw AppException.of('error.reconcile.invalidExecutions', {}, 400);
    }
    const side = trade.direction === 'long' ? 'sell' : 'buy';
    const execTimeUtc = exitTimeUtc ? new Date(exitTimeUtc) : new Date();

    const sourceKey = `recon:manual:${trade.accountId}`;
    const batch = await this.prisma.importBatch.upsert({
      where: { sourceKey },
      create: {
        sourceKey,
        label: `Manual reconciliation — ${trade.accountId}`,
        source: 'manual_reconcile',
        originalFilename: sourceKey,
        status: 'ready',
      },
      update: {},
      select: { id: true },
    });

    await this.prisma.execution.createMany({
      data: [
        {
          importBatchId: batch.id,
          accountId: trade.accountId,
          instrumentId: trade.instrumentId,
          contractSymbol: trade.contractSymbol,
          side,
          qty,
          price: exitPrice,
          execTimeUtc,
          externalId: null,
          dedupKey: `recon:${trade.key}`,
          // Sort after every real fill so it reads as the closing leg.
          seq: 2_000_000_000,
          rawRow: { manual: true, reconcile: true, exitPrice } as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });

    await this.reconstruction.recomputeAccount(trade.accountId);
    await this.decisions.regroup(); // re-keyed trades need fresh decision membership
    return appMessage('reconcile.manualClosed', { contractSymbol: trade.contractSymbol, qty });
  }
}
