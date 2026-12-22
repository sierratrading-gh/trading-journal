import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  reconstructTrades,
  computeExcursion,
  computeExcursionCurve,
  computePostExitExcursion,
} from '@trading-journal/reconstruction';
import {
  ATTRIBUTED_RISK_SOURCES,
  DEFAULT_DISPLAY_TIMEZONE,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_RISK_SETTINGS,
  E_RATIO_HORIZONS_SEC,
  median,
  mergeMarketDataConfig,
  mergeRiskSettings,
  resolvePostExitCutoffUtc,
  type EngineExecution,
  type MarketDataRuntimeConfig,
  type ReconstructedTrade,
  type RiskSettings,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MarketDataService } from '../market-data/market-data.service';
import { decToNum, decToNumReq } from '../common/decimal';
import {
  attributeTrade,
  INFERRED_STOP_MIN_FRACTION,
  type AttributionOrderEvent,
  type AttributionTradeInput,
} from './risk-attribution';
import { estimateRisk } from './risk-estimate';

/** Trim floating-point noise from a per-contract excursion value before it is stored as JSON. */
function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

@Injectable()
export class ReconstructionService {
  private readonly logger = new Logger(ReconstructionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly marketData: MarketDataService,
  ) {}

  /**
   * The R-estimation config, read straight from the settings row rather than through
   * SettingsService: settings triggers a re-estimate when these change, so depending on
   * it here would make the two modules circular. Same sanitizing merge the settings
   * service applies, so a partial/older stored value still resolves to a valid config.
   */
  private async riskSettings(): Promise<RiskSettings> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: 'risk' } });
    return mergeRiskSettings(DEFAULT_RISK_SETTINGS, row?.value as unknown);
  }

  private async marketDataSettings(): Promise<MarketDataRuntimeConfig> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: 'marketData' } });
    return mergeMarketDataConfig(DEFAULT_MARKET_DATA_CONFIG, row?.value as unknown);
  }

  /**
   * Recompute all trades for an account from its non-deleted executions
   * (recompute-on-change). Trades are a derived product — upserted by deterministic
   * key, with stale trades removed. Idempotent.
   */
  async recomputeAccount(accountId: string): Promise<number> {
    const execs = await this.prisma.execution.findMany({
      where: { accountId },
      include: { instrument: true },
    });

    if (execs.length === 0) {
      await this.prisma.trade.deleteMany({ where: { accountId } });
      return 0;
    }

    // Commissions are configured per account, per symbol (a commission profile) and
    // applied per fill here — never stored on the execution. Injecting `qty × rate`
    // into each engine execution lets the engine sum them into the trade's net P/L
    // exactly as it always has; a symbol with no rate (or an account with no profile)
    // simply gets no commission data and stays gross-only.
    const rateByRoot = await this.commissionRatesByRoot(accountId);

    const engineExecs: EngineExecution[] = execs.map((e) => {
      const rate = rateByRoot.get(e.instrument.symbolRoot);
      return {
        id: e.id,
        accountId: e.accountId,
        contractSymbol: e.contractSymbol,
        symbolRoot: e.instrument.symbolRoot,
        side: e.side,
        qty: e.qty,
        price: e.price.toNumber(),
        execTimeUtc: e.execTimeUtc.toISOString(),
        ...(rate ? { commission: e.qty * rate.commission, fees: e.qty * rate.fee } : {}),
        seq: e.seq,
        pointValue: e.instrument.pointValue.toNumber(),
        tickSize: e.instrument.tickSize.toNumber(),
      };
    });

    const instrumentByContract = new Map<string, string>();
    for (const e of execs) instrumentByContract.set(e.contractSymbol, e.instrumentId);

    const trades = reconstructTrades(engineExecs);
    const keptKeys: string[] = [];

    // Load existing trades + execution links for this account in one read so we can skip
    // writing unchanged historical trades (massive DB I/O + latency win on live fills).
    const existingRows = await this.prisma.trade.findMany({
      where: { accountId },
      select: {
        id: true,
        key: true,
        instrumentId: true,
        contractSymbol: true,
        direction: true,
        status: true,
        openedAtUtc: true,
        closedAtUtc: true,
        qtyTotal: true,
        openQty: true,
        avgEntry: true,
        avgExit: true,
        pnlPoints: true,
        pnlTicks: true,
        grossPnl: true,
        netPnl: true,
        hasCommissionData: true,
        totalCommission: true,
        totalFees: true,
        durationSec: true,
        flipped: true,
        numExecutions: true,
        numEntries: true,
        numExits: true,
        executionLinks: { select: { executionId: true, ordinal: true }, orderBy: { ordinal: 'asc' } },
      },
    });
    const existingByKey = new Map(existingRows.map((r) => [r.key, r]));
    const riskIds: string[] = [];

    for (const t of trades) {
      keptKeys.push(t.key);
      const instrumentId = instrumentByContract.get(t.contractSymbol)!;
      const data = this.toTradeData(t, instrumentId);
      const existing = existingByKey.get(t.key);

      if (existing && this.isTradeUnchanged(existing, data, t.executionIds)) {
        // Still-open trades stay eligible for risk attribution in case a bracket/stop
        // order event arrived between fills.
        if (t.status === 'open') riskIds.push(existing.id);
        continue;
      }

      const trade = await this.prisma.trade.upsert({
        where: { key: t.key },
        create: { key: t.key, accountId, ...data },
        update: data,
      });

      const linksUnchanged =
        existing != null &&
        existing.executionLinks.length === t.executionIds.length &&
        existing.executionLinks.every((l, i) => l.executionId === t.executionIds[i] && l.ordinal === i);

      if (!linksUnchanged) {
        await this.prisma.tradeExecution.deleteMany({ where: { tradeId: trade.id } });
        await this.prisma.tradeExecution.createMany({
          data: t.executionIds.map((executionId, ordinal) => ({ tradeId: trade.id, executionId, ordinal })),
        });
      }
      riskIds.push(trade.id);
    }

    const deletedKeys = existingRows.filter((r) => !keptKeys.includes(r.key));
    if (deletedKeys.length > 0) {
      await this.prisma.trade.deleteMany({
        where: { accountId, key: { notIn: keptKeys.length > 0 ? keptKeys : ['__none__'] } },
      });
    }

    // R-multiple layer: (re-)attribute initial stop/target/risk and exit type from
    // order events only for created/modified/open trades instead of rewriting the
    // account's entire trade history on every fill.
    if (riskIds.length > 0) {
      await this.attributeRiskForAccount(accountId, riskIds);
    }

    return trades.length;
  }

  /** Compare an existing DB trade row against freshly reconstructed data + execution links. */
  private isTradeUnchanged(
    existing: {
      instrumentId: string;
      contractSymbol: string;
      direction: string;
      status: string;
      openedAtUtc: Date;
      closedAtUtc: Date | null;
      qtyTotal: number;
      openQty: number;
      avgEntry: Prisma.Decimal;
      avgExit: Prisma.Decimal | null;
      pnlPoints: Prisma.Decimal | null;
      pnlTicks: Prisma.Decimal | null;
      grossPnl: Prisma.Decimal | null;
      netPnl: Prisma.Decimal | null;
      hasCommissionData: boolean;
      totalCommission: Prisma.Decimal;
      totalFees: Prisma.Decimal;
      durationSec: number | null;
      flipped: boolean;
      numExecutions: number;
      numEntries: number;
      numExits: number;
      executionLinks: { executionId: string; ordinal: number }[];
    },
    data: Omit<Prisma.TradeUncheckedCreateInput, 'key' | 'accountId'>,
    executionIds: readonly string[],
  ): boolean {
    const numEq = (a: Prisma.Decimal | null, b: unknown, eps = 1e-6): boolean => {
      const na = decToNum(a);
      const nb = typeof b === 'number' ? b : b == null ? null : Number(b);
      if (na === null && nb === null) return true;
      if (na === null || nb === null) return false;
      return Math.abs(na - nb) <= eps;
    };
    const dateEq = (a: Date | null, b: Date | string | null | undefined): boolean => {
      const ta = a ? a.getTime() : null;
      const tb = b instanceof Date ? b.getTime() : b ? new Date(b).getTime() : null;
      return ta === tb;
    };

    return (
      existing.instrumentId === data.instrumentId &&
      existing.contractSymbol === data.contractSymbol &&
      existing.direction === data.direction &&
      existing.status === data.status &&
      dateEq(existing.openedAtUtc, data.openedAtUtc) &&
      dateEq(existing.closedAtUtc, data.closedAtUtc) &&
      existing.qtyTotal === data.qtyTotal &&
      existing.openQty === data.openQty &&
      numEq(existing.avgEntry, data.avgEntry) &&
      numEq(existing.avgExit, data.avgExit) &&
      numEq(existing.pnlPoints, data.pnlPoints) &&
      numEq(existing.pnlTicks, data.pnlTicks) &&
      numEq(existing.grossPnl, data.grossPnl, 1e-2) &&
      numEq(existing.netPnl, data.netPnl, 1e-2) &&
      existing.hasCommissionData === data.hasCommissionData &&
      numEq(existing.totalCommission, data.totalCommission, 1e-2) &&
      numEq(existing.totalFees, data.totalFees, 1e-2) &&
      existing.durationSec === (data.durationSec ?? null) &&
      existing.flipped === data.flipped &&
      existing.numExecutions === data.numExecutions &&
      existing.numEntries === data.numEntries &&
      existing.numExits === data.numExits &&
      existing.executionLinks.length === executionIds.length &&
      existing.executionLinks.every((l, i) => l.executionId === executionIds[i] && l.ordinal === i)
    );
  }

  /**
   * Attribute initial risk (stop/target, R denominator), stop-widening and exit type
   * for an account's trades from its persisted order events. The
   * matcher itself is pure (`risk-attribution.ts`); this loads the rows, maps
   * Decimals, and writes the result. `tradeIds` narrows the pass (the manual
   * stop/target endpoint re-attributes just the edited trade).
   *
   * Trades with no attributable stop get all-null risk fields — trading on mental
   * stops is a normal style here, and R analytics stay quietly partial.
   */
  async attributeRiskForAccount(accountId: string, tradeIds?: string[]): Promise<void> {
    const trades = await this.prisma.trade.findMany({
      where: { accountId, ...(tradeIds ? { id: { in: tradeIds } } : {}) },
      include: {
        instrument: true,
        executionLinks: { include: { execution: true }, orderBy: { ordinal: 'asc' } },
      },
    });
    if (trades.length === 0) return;

    // One windowed event fetch for the whole pass — the matcher windows per trade.
    const fromMs = Math.min(...trades.map((t) => t.openedAtUtc.getTime())) - 10_000;
    const toMs = Math.max(...trades.map((t) => t.closedAtUtc?.getTime() ?? Date.now())) + 1_000;
    const eventRows = await this.prisma.orderEvent.findMany({
      where: { accountId, eventTimeUtc: { gte: new Date(fromMs), lte: new Date(toMs) } },
      select: {
        internalOrderId: true,
        serviceOrderId: true,
        linkedServiceOrderId: true,
        orderType: true,
        side: true,
        price: true,
        status: true,
        contractSymbol: true,
        eventTimeUtc: true,
        seq: true,
      },
    });
    const events: AttributionOrderEvent[] = eventRows.map((e) => ({
      internalOrderId: e.internalOrderId,
      serviceOrderId: e.serviceOrderId,
      linkedServiceOrderId: e.linkedServiceOrderId,
      orderType: e.orderType,
      side: e.side,
      price: decToNum(e.price),
      status: e.status,
      contractSymbol: e.contractSymbol,
      eventTimeUtc: e.eventTimeUtc,
      seq: e.seq,
    }));

    for (const trade of trades) {
      const entrySide = trade.direction === 'long' ? 'buy' : 'sell';
      const execs = trade.executionLinks.map((l) => l.execution);
      const entryOrderIds = execs
        .filter((e) => e.side === entrySide)
        .map((e) => this.orderIdOf(e))
        .filter((id): id is string => id !== null);
      const lastExec = execs.at(-1);
      const input: AttributionTradeInput = {
        direction: trade.direction,
        status: trade.status,
        openedAtUtc: trade.openedAtUtc,
        closedAtUtc: trade.closedAtUtc,
        avgEntry: decToNumReq(trade.avgEntry),
        qtyTotal: trade.qtyTotal,
        pnl: decToNum(trade.netPnl) ?? decToNum(trade.grossPnl),
        contractSymbol: trade.contractSymbol,
        pointValue: decToNumReq(trade.instrument.pointValue),
        tickSize: decToNumReq(trade.instrument.tickSize),
        entryOrderIds,
        exitOrderId: trade.status === 'closed' && lastExec ? this.orderIdOf(lastExec) : null,
        manualStopPrice: decToNum(trade.manualStopPrice),
        manualTargetPrice: decToNum(trade.manualTargetPrice),
        // Only a PINNED reference arms the plausibility floor — the derived median comes
        // from attributed trades, so feeding it back here would filter its own inputs.
        minInferredRiskPoints:
          trade.instrument.referenceRiskTicks !== null
            ? trade.instrument.referenceRiskTicks *
              decToNumReq(trade.instrument.tickSize) *
              INFERRED_STOP_MIN_FRACTION
            : null,
      };
      const r = attributeTrade(input, events);
      await this.prisma.trade.update({
        where: { id: trade.id },
        data: {
          initialStopPrice: r.initialStopPrice,
          initialTargetPrice: r.initialTargetPrice,
          closingStopPrice: r.closingStopPrice,
          initialRiskPoints: r.initialRiskPoints,
          initialRiskUsd: r.initialRiskUsd,
          rMultiple: r.rMultiple,
          riskSource: r.riskSource,
          stopWidened: r.stopWidened,
          maxRiskPoints: r.maxRiskPoints,
          exitType: r.exitType,
        },
      });
    }

    // Attribution has just rewritten `riskSource` from scratch, clearing any estimate it
    // didn't replace with a real stop. Re-derive estimates over whatever it left
    // unattributed. This reads MAE, so on a first import (where excursions run afterwards)
    // it is the excursion pass's own call that fills them in.
    await this.estimateRiskFor({ accountId, ...(tradeIds ? { id: { in: tradeIds } } : {}) });
  }

  /**
   * The broker order id (ServiceOrderID) a fill belongs to: the externalId when the
   * source mapped one, else recovered from the shared `oid:{orderId}:{fillId}` dedup
   * key. Null for synthesized keys (no order linkage available).
   */
  private orderIdOf(e: { externalId: string | null; dedupKey: string }): string | null {
    if (e.externalId) return e.externalId;
    const m = /^oid:(.+):[^:]+$/.exec(e.dedupKey);
    return m ? m[1]! : null;
  }

  /**
   * Recompute MFE/MAE for an account's closed trades against fetched bars.
   * Trades without market data get null excursions (chart-less but
   * still visible). Re-running the engine per trade re-derives its position
   * segments — no need to persist them.
   */
  async computeExcursionsForAccount(accountId: string): Promise<void> {
    await this.computeExcursionsFor({ accountId, status: 'closed' });
  }

  /**
   * Compute MFE/MAE for specific closed trades. The live-fills path calls this after a
   * position goes flat so excursions fill in for just the trades that closed, without
   * recomputing the whole account on every fill. Trades without market data stay null.
   */
  async computeExcursionsForTrades(tradeIds: string[]): Promise<void> {
    if (tradeIds.length === 0) return;
    // Also include any immediately preceding closed trade on the same (account, instrument)
    // whose post-exit window extended past one of these trades' entry time, so its
    // post-exit MFE/MAE is automatically trimmed to stop at the new entry.
    const seeds = await this.prisma.trade.findMany({
      where: { id: { in: tradeIds } },
      select: { id: true, accountId: true, instrumentId: true, openedAtUtc: true },
    });
    const expanded = new Set(tradeIds);
    for (const s of seeds) {
      const prev = await this.prisma.trade.findFirst({
        where: {
          accountId: s.accountId,
          instrumentId: s.instrumentId,
          status: 'closed',
          id: { not: s.id },
          closedAtUtc: { lte: s.openedAtUtc },
          postExitCutoffUtc: { gt: s.openedAtUtc },
        },
        select: { id: true },
        orderBy: { closedAtUtc: 'desc' },
      });
      if (prev) expanded.add(prev.id);
    }
    await this.computeExcursionsFor({ id: { in: [...expanded] }, status: 'closed' });
  }

  /** Recompute in-trade and post-exit excursions across all closed trades (e.g. after cutoff change). */
  async computeExcursionsForAllClosed(): Promise<number> {
    return this.computeExcursionsFor({ status: 'closed' });
  }

  private async computeExcursionsFor(where: Prisma.TradeWhereInput): Promise<number> {
    const trades = await this.prisma.trade.findMany({
      where,
      include: {
        instrument: true,
        executionLinks: { include: { execution: true }, orderBy: { ordinal: 'asc' } },
      },
    });
    if (trades.length === 0) return 0;

    // Preload sorted open timestamps (both open & closed trades) per (accountId, instrumentId)
    // so each closed trade's post-exit MFE/MAE window is capped at the next trade's entry.
    const accountIds = [...new Set(trades.map((t) => t.accountId))];
    const instrumentIds = [...new Set(trades.map((t) => t.instrumentId))];
    const peerOpens = await this.prisma.trade.findMany({
      where: { accountId: { in: accountIds }, instrumentId: { in: instrumentIds } },
      select: { id: true, accountId: true, instrumentId: true, openedAtUtc: true },
      orderBy: { openedAtUtc: 'asc' },
    });
    const opensByPair = new Map<string, Array<{ id: string; openedMs: number }>>();
    for (const p of peerOpens) {
      const key = `${p.accountId}|${p.instrumentId}`;
      const list = opensByPair.get(key);
      const item = { id: p.id, openedMs: p.openedAtUtc.getTime() };
      if (list) list.push(item);
      else opensByPair.set(key, [item]);
    }
    const nextTradeOpenMs = (trade: { id: string; accountId: string; instrumentId: string; closedAtUtc: Date }): number | null => {
      const list = opensByPair.get(`${trade.accountId}|${trade.instrumentId}`);
      if (!list) return null;
      const closeMs = trade.closedAtUtc.getTime();
      for (const item of list) {
        if (item.id === trade.id) continue;
        if (item.openedMs >= closeMs) return item.openedMs;
      }
      return null;
    };

    const mdCfg = await this.marketDataSettings();
    const cutoffRules = {
      rth: mdCfg.postExitCutoffRth,
      globex: mdCfg.postExitCutoffGlobex,
    };
    const exchangeTz = DEFAULT_DISPLAY_TIMEZONE;
    let processed = 0;

    for (const trade of trades) {
      const engineExecs: EngineExecution[] = trade.executionLinks.map((link) => ({
        id: link.execution.id,
        accountId: link.execution.accountId,
        contractSymbol: link.execution.contractSymbol,
        symbolRoot: trade.instrument.symbolRoot,
        side: link.execution.side,
        qty: link.execution.qty,
        price: link.execution.price.toNumber(),
        execTimeUtc: link.execution.execTimeUtc.toISOString(),
        seq: link.execution.seq,
        pointValue: trade.instrument.pointValue.toNumber(),
        tickSize: trade.instrument.tickSize.toNumber(),
      }));

      const [rt] = reconstructTrades(engineExecs);
      if (!rt) continue;

      const pointValue = trade.instrument.pointValue.toNumber();
      const bars = await this.marketData.readBarsForTrade(
        trade.contractSymbol,
        trade.openedAtUtc,
        trade.closedAtUtc,
      );
      // initialRiskUsd (from the R-attribution pass, which runs earlier in recompute)
      // widens the best-exit trail; null falls back to the actual MAE inside the engine.
      //
      // ATTRIBUTED risk only. An estimated risk is a modelled stand-in, and the best-exit
      // trail is a discipline analytic — what a real protective stop would have let this
      // trade give back. Widening it by a number no order ever expressed would quietly
      // change bestExit for every mental-stop trade; they keep trailing on their actual
      // MAE, exactly as they did before the estimator existed.
      const attributedRiskUsd =
        trade.riskSource === 'estimated' ? null : (trade.initialRiskUsd?.toNumber() ?? null);
      const exc = computeExcursion(rt, bars, pointValue, attributedRiskUsd);

      const hasData = exc.barsConsidered > 0;
      // Holding-time excursion curve, stored per-contract (÷ peak size) so the
      // E-ratio aggregator normalizes by ATR alone and copy-fleet merges reduce cleanly. Same
      // per-contract approximation the Sweeney MAE analytic documents for scale-ins.
      const size = trade.qtyTotal > 0 ? trade.qtyTotal : 1;
      const rawCurve = computeExcursionCurve(rt, bars, E_RATIO_HORIZONS_SEC);
      const excursionCurve =
        rawCurve.length > 0
          ? rawCurve.map((p) => ({
              h: p.horizonSec,
              mfe: round6(p.mfePoints / size),
              mae: round6(p.maePoints / size),
            }))
          : Prisma.DbNull;

      // Post-exit continuation excursion: measured from the final flattening exit price
      // scaled by the contracts held at final exit (lastExitQty), stopping if price hits
      // the effective protective stop before the configured session cutoff.
      let postExitData: {
        postExitMfePoints: number | null;
        postExitMaePoints: number | null;
        postExitMfeUsd: number | null;
        postExitMaeUsd: number | null;
        postExitMfeAtUtc: Date | null;
        postExitCutoffUtc: Date | null;
        postExitStopPrice: number | null;
        postExitStoppedOut: boolean | null;
        postExitStoppedAtUtc: Date | null;
      } = {
        postExitMfePoints: null,
        postExitMaePoints: null,
        postExitMfeUsd: null,
        postExitMaeUsd: null,
        postExitMfeAtUtc: null,
        postExitCutoffUtc: null,
        postExitStopPrice: null,
        postExitStoppedOut: null,
        postExitStoppedAtUtc: null,
      };

      if (trade.closedAtUtc) {
        const closedAtMs = trade.closedAtUtc.getTime();
        const nextOpenMs = nextTradeOpenMs({
          id: trade.id,
          accountId: trade.accountId,
          instrumentId: trade.instrumentId,
          closedAtUtc: trade.closedAtUtc,
        });
        const cutoffUtcMs = resolvePostExitCutoffUtc(closedAtMs, cutoffRules, exchangeTz, nextOpenMs);
        const { lastExitPrice, lastExitQty } = this.computeFinalExit(rt, engineExecs, trade);
        const postExitStopPrice = this.resolvePostExitStop(trade);
        const post = computePostExitExcursion(
          {
            direction: trade.direction,
            closedAtMs,
            cutoffUtcMs,
            lastExitPrice,
            lastExitQty,
            stopPrice: postExitStopPrice,
            exitedViaStop: trade.exitType === 'stop_out',
          },
          bars,
          pointValue,
        );
        postExitData = {
          postExitMfePoints: post.postExitMfePoints,
          postExitMaePoints: post.postExitMaePoints,
          postExitMfeUsd: post.postExitMfeUsd,
          postExitMaeUsd: post.postExitMaeUsd,
          postExitMfeAtUtc: post.postExitMfeAtUtcMs !== null ? new Date(post.postExitMfeAtUtcMs) : null,
          postExitCutoffUtc: new Date(cutoffUtcMs),
          postExitStopPrice,
          postExitStoppedOut: post.postExitStoppedOut,
          postExitStoppedAtUtc: post.postExitStoppedAtUtcMs !== null ? new Date(post.postExitStoppedAtUtcMs) : null,
        };
      }

      await this.prisma.trade.update({
        where: { id: trade.id },
        data: {
          mfePoints: hasData ? exc.mfePoints : null,
          maePoints: hasData ? exc.maePoints : null,
          mfeUsd: hasData ? exc.mfeUsd : null,
          maeUsd: hasData ? exc.maeUsd : null,
          mfeEfficiency: hasData ? exc.mfeEfficiency : null,
          bestExitPoints: hasData ? exc.bestExitPoints : null,
          bestExitUsd: hasData ? exc.bestExitUsd : null,
          excursionCurve,
          ...postExitData,
        },
      });
      processed += 1;
    }
    return processed;
  }

  /**
   * Extract the final flattening exit's contract count and volume-weighted price.
   * For a 4-lot trade that scaled out 2 early and closed the remaining 2 at 5910,
   * returns `{ lastExitQty: 2, lastExitPrice: 5910 }`.
   */
  private computeFinalExit(
    rt: ReconstructedTrade,
    engineExecs: readonly EngineExecution[],
    trade: { direction: 'long' | 'short'; qtyTotal: number; avgExit: Prisma.Decimal | null; avgEntry: Prisma.Decimal },
  ): { lastExitPrice: number; lastExitQty: number } {
    const lastSeg = rt.positionSegments.at(-1);
    const lastExitQty = lastSeg && Math.abs(lastSeg.position) > 0 ? Math.abs(lastSeg.position) : trade.qtyTotal;
    const exitSide = trade.direction === 'long' ? 'sell' : 'buy';

    // Walk backwards across exit-side fills until we account for `lastExitQty` contracts.
    let remaining = lastExitQty;
    let weightedSum = 0;
    let filled = 0;
    for (let i = engineExecs.length - 1; i >= 0 && remaining > 0; i -= 1) {
      const ex = engineExecs[i]!;
      if (ex.side !== exitSide) continue;
      const take = Math.min(remaining, ex.qty);
      weightedSum += ex.price * take;
      filled += take;
      remaining -= take;
    }

    const fallbackPrice = decToNum(trade.avgExit) ?? decToNumReq(trade.avgEntry);
    const lastExitPrice = filled > 0 ? weightedSum / filled : fallbackPrice;
    return { lastExitPrice, lastExitQty };
  }

  /**
   * Effective stop boundary for post-exit runner survival:
   * 1. `closingStopPrice` (actual active/trailed stop order at close)
   * 2. `manualStopPrice ?? initialStopPrice`
   * 3. Implied stop from estimated reference risk (`avgEntry ∓ initialRiskPoints`)
   * 4. `null` (no stop inferred ⇒ scan to cutoff unstopped)
   */
  private resolvePostExitStop(trade: {
    direction: 'long' | 'short';
    avgEntry: Prisma.Decimal;
    closingStopPrice: Prisma.Decimal | null;
    manualStopPrice: Prisma.Decimal | null;
    initialStopPrice: Prisma.Decimal | null;
    initialRiskPoints: Prisma.Decimal | null;
  }): number | null {
    const direct =
      decToNum(trade.closingStopPrice) ??
      decToNum(trade.manualStopPrice) ??
      decToNum(trade.initialStopPrice);
    if (direct !== null) return direct;

    const riskPts = decToNum(trade.initialRiskPoints);
    if (riskPts !== null && riskPts > 0) {
      const entry = decToNumReq(trade.avgEntry);
      return trade.direction === 'long' ? entry - riskPts : entry + riskPts;
    }
    return null;
  }

  /**
   * Fill in an MAE-derived risk estimate for closed trades that have no attributable
   * stop — the fourth rung of the ladder, for this journal's mental-stop style
   * ("optional quiet fallbacks for fuller R coverage").
   *
   * Needs no market data — the denominator comes from the symbol's reference risk and the
   * size taken, never from the trade's own excursions — so it has no ordering constraint
   * beyond running after attribution, which every flow already does via `recomputeAccount`.
   *
   * The target set is trades with no usable DENOMINATOR (`initialRiskUsd` null), not
   * merely those with no `riskSource`. Attribution sets a source whenever it finds a stop
   * OR a target, and a target-only match yields no risk at all — on this data that is
   * ~1000 trades that would otherwise be silently skipped despite having exactly the
   * problem the estimator exists to solve. A real stop always wins (it has a denominator,
   * so it is never selected here), and re-running never overwrites attributed risk.
   *
   * A trade that can no longer be estimated (market data withdrawn, cap gone, estimator
   * disabled) has its estimate cleared rather than left stale. Clearing resets
   * `riskSource` to null even if attribution had labelled it `inferred` off a target;
   * `initialTargetPrice` is untouched and the next attribution pass restores the label.
   */
  async estimateRiskFor(where: Prisma.TradeWhereInput): Promise<void> {
    const risk = await this.riskSettings();

    const trades = await this.prisma.trade.findMany({
      where: { ...where, status: 'closed', OR: [{ initialRiskUsd: null }, { riskSource: 'estimated' }] },
      include: { instrument: true },
    });
    if (trades.length === 0) return;

    const roots = [...new Set(trades.map((t) => t.instrument.symbolRoot))];
    const referenceByRoot = risk.estimateEnabled
      ? await this.referenceRiskByRoot(roots, risk.referenceMinSamples)
      : new Map<string, number>();

    for (const trade of trades) {
      const root = trade.instrument.symbolRoot;

      const estimate = risk.estimateEnabled
        ? estimateRisk(
            {
              status: 'closed',
              pnl: decToNum(trade.netPnl) ?? decToNum(trade.grossPnl),
              qtyTotal: trade.qtyTotal,
              pointValue: decToNumReq(trade.instrument.pointValue),
            },
            { referenceRiskPoints: referenceByRoot.get(root) ?? null },
          )
        : null;

      // Nothing to write, and no estimate of ours left behind to clear — skip the
      // round-trip. (Guarded on `estimated` specifically: a target-only `inferred` row
      // we never wrote to must be left exactly as attribution set it.)
      if (!estimate && trade.riskSource !== 'estimated') continue;

      await this.prisma.trade.update({
        where: { id: trade.id },
        data: {
          initialRiskPoints: estimate?.initialRiskPoints ?? null,
          initialRiskUsd: estimate?.initialRiskUsd ?? null,
          rMultiple: estimate?.rMultiple ?? null,
          riskSource: estimate ? 'estimated' : null,
        },
      });
    }
  }

  /**
   * Each symbol's reference risk per contract, in POINTS — the cap the estimate is held
   * to. The instrument's explicit `referenceRiskTicks` is the trader's own statement and
   * wins; otherwise it's the median per-contract risk of their stop-attributed trades on
   * that symbol, which needs `minSamples` of them to mean anything. Symbols with neither
   * are absent from the map, and their trades get no estimate at all — an uncapped
   * estimate is the degenerate ≈−1R number the cap exists to prevent.
   */
  private async referenceRiskByRoot(roots: string[], minSamples: number): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (roots.length === 0) return out;

    const instruments = await this.prisma.instrument.findMany({
      where: { symbolRoot: { in: roots } },
      select: { symbolRoot: true, tickSize: true, referenceRiskTicks: true },
    });
    const needMedian: string[] = [];
    for (const i of instruments) {
      if (i.referenceRiskTicks !== null && i.referenceRiskTicks > 0) {
        out.set(i.symbolRoot, i.referenceRiskTicks * decToNumReq(i.tickSize));
      } else {
        needMedian.push(i.symbolRoot);
      }
    }
    if (needMedian.length === 0) return out;

    // Stop-attributed trades only: the estimate is calibrated against risk the trader
    // actually demonstrated, never against other estimates (which would compound).
    const attributed = await this.prisma.trade.findMany({
      where: {
        instrument: { symbolRoot: { in: needMedian } },
        riskSource: { in: [...ATTRIBUTED_RISK_SOURCES] },
        initialRiskPoints: { not: null },
      },
      select: { initialRiskPoints: true, instrument: { select: { symbolRoot: true } } },
    });

    const byRoot = new Map<string, number[]>();
    for (const t of attributed) {
      const points = decToNum(t.initialRiskPoints);
      if (points === null || points <= 0) continue;
      const list = byRoot.get(t.instrument.symbolRoot);
      // `initialRiskPoints` is already per contract, so no size normalization here.
      if (list) list.push(points);
      else byRoot.set(t.instrument.symbolRoot, [points]);
    }
    for (const [root, values] of byRoot) {
      if (values.length < minSamples) continue;
      const m = median(values);
      if (m !== null && m > 0) out.set(root, m);
    }
    return out;
  }

  /**
   * Per-symbol commission rates for an account, from its commission profile —
   * keyed by symbol root, values per contract per side. Empty when the account has
   * no profile (or the profile has no rates), which yields gross-only trades.
   */
  private async commissionRatesByRoot(
    accountId: string,
  ): Promise<Map<string, { commission: number; fee: number }>> {
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      include: { commissionProfile: { include: { rates: true } } },
    });
    const map = new Map<string, { commission: number; fee: number }>();
    for (const r of account?.commissionProfile?.rates ?? []) {
      map.set(r.symbolRoot, { commission: r.commission.toNumber(), fee: r.fee.toNumber() });
    }
    return map;
  }

  private toTradeData(
    t: ReconstructedTrade,
    instrumentId: string,
  ): Omit<Prisma.TradeUncheckedCreateInput, 'key' | 'accountId'> {
    // Note: mfe/mae fields are intentionally omitted so excursion results survive a recompute.
    // For a still-open (live) trade the current signed net position is the last running
    // position; a closed trade is flat (0). Lets the UI show live size without scanning fills.
    const openQty = t.status === 'open' ? Math.round(t.runningPositions.at(-1) ?? 0) : 0;
    return {
      instrumentId,
      contractSymbol: t.contractSymbol,
      direction: t.direction,
      status: t.status,
      openedAtUtc: new Date(t.openedAtUtc),
      closedAtUtc: t.closedAtUtc ? new Date(t.closedAtUtc) : null,
      qtyTotal: t.qtyTotal,
      openQty,
      avgEntry: t.avgEntry,
      avgExit: t.avgExit,
      pnlPoints: t.pnlPoints,
      pnlTicks: t.pnlTicks,
      grossPnl: t.grossPnl,
      netPnl: t.netPnl,
      hasCommissionData: t.hasCommissionData,
      totalCommission: t.totalCommission,
      totalFees: t.totalFees,
      durationSec: t.durationSec,
      flipped: t.flipped,
      numExecutions: t.numExecutions,
      numEntries: t.numEntries,
      numExits: t.numExits,
    };
  }
}
