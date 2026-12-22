import { Injectable } from '@nestjs/common';
import { Prisma, type Instrument, type Tag, type Trade } from '@prisma/client';
import {
  cockpitSessionBounds,
  computeBracketPrices,
  type BulkSetTradeRiskDto,
  type BulkSetTradeRiskResultDto,
  type BulkTradeTagsDto,
  type ChartMarkerDto,
  type DecisionAnnotationsDto,
  type ExecutionDto,
  type ManualTargetLeg,
  type MissingSetupTradeDto,
  type PlaybookDto,
  type TagDto,
  type TradeDetailDto,
  type TradeListItemDto,
  type TradePlanning,
  type TradeConfidence,
  CONFIDENCE_UNRATED,
  type SetTradeRiskDto,
  type TradeStatsDto,
  type TradesQuery,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MarketDataService } from '../market-data/market-data.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { PlaybooksService, buildTradePlaybookDto, toPlaybookDto } from '../playbooks/playbooks.service';
import { SettingsService } from '../settings/settings.service';
import { AppException } from '../common/app-error';
import { decToNum, decToNumReq } from '../common/decimal';

/** Columns the list can sort on directly in the database. */
const SORTABLE = new Set<string>([
  'openedAtUtc',
  'closedAtUtc',
  'contractSymbol',
  'direction',
  'status',
  'qtyTotal',
  'avgEntry',
  'avgExit',
  'netPnl',
  'grossPnl',
  'pnlPoints',
  'pnlTicks',
  'durationSec',
  'mfePoints',
  'maePoints',
  'postExitMfePoints',
  'rMultiple',
  'confidence',
]);

type TradeWithInstrument = Trade & {
  instrument: Instrument;
  account: { identifier: string };
  tags?: Array<{ tag: Tag }>;
};

/** Round money to whole cents (per-fill commission display). */
function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

@Injectable()
export class TradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marketData: MarketDataService,
    private readonly reconstruction: ReconstructionService,
    private readonly playbooks: PlaybooksService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Set or clear the manual stop/target override (R-multiple layer). Omitted legs
   * stay as they are; explicit null clears a leg back to automatic attribution.
   * Manual values are user state anchored on the trade's stable key (reconstruction
   * never writes them), then the attribution pass re-derives the effective risk
   * fields for just this trade.
   */
  async setRisk(id: string, body: SetTradeRiskDto): Promise<TradeDetailDto> {
    const trade = await this.prisma.trade.findUnique({ where: { id }, select: { accountId: true } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    await this.prisma.trade.update({
      where: { id },
      data: {
        ...(body.stopPrice !== undefined ? { manualStopPrice: body.stopPrice } : {}),
        ...(body.targetPrice !== undefined ? { manualTargetPrice: body.targetPrice } : {}),
        ...(body.targetLegs !== undefined
          ? {
              manualTargetLegs:
                body.targetLegs === null
                  ? Prisma.DbNull
                  : (body.targetLegs as unknown as Prisma.InputJsonValue),
            }
          : {}),
      },
    });
    await this.reconstruction.attributeRiskForAccount(trade.accountId, [id]);
    await this.reconstruction.computeExcursionsForTrades([id]);
    return this.detail(id);
  }

  /**
   * Bulk-apply fixed or scaled bracket SL/TP levels across selected trades.
   * Respects `overwriteMode` per leg and per-trade `overrides`, then re-attributes
   * risk and recomputes post-exit excursions for affected trades.
   */
  async bulkSetRisk(body: BulkSetTradeRiskDto): Promise<BulkSetTradeRiskResultDto> {
    const uniqueIds = [...new Set(body.tradeIds)].filter(Boolean);
    if (uniqueIds.length === 0) return { updatedCount: 0, skippedCount: 0 };

    const trades = await this.prisma.trade.findMany({
      where: { id: { in: uniqueIds } },
      include: { instrument: true },
    });
    const mode = body.overwriteMode ?? 'missing_only';
    const overrides = body.overrides ?? {};

    const canWriteLeg = (existingEffective: Prisma.Decimal | null, existingManual: Prisma.Decimal | null): boolean => {
      if (mode === 'overwrite_all') return true;
      if (mode === 'overwrite_non_manual') return existingManual === null;
      return existingEffective === null && existingManual === null;
    };

    const updates: Array<{ id: string; accountId: string; data: Prisma.TradeUpdateInput }> = [];
    let skippedCount = 0;

    for (const trade of trades) {
      const avgEntry = decToNumReq(trade.avgEntry);
      const tickSize = decToNumReq(trade.instrument.tickSize);
      const pointValue = decToNumReq(trade.instrument.pointValue);
      const existingStopDist = decToNum(trade.initialRiskPoints);

      const computed = computeBracketPrices({
        avgEntry,
        direction: trade.direction,
        tickSize,
        pointValue,
        stop: body.stopAction === 'set' ? (body.stop ?? null) : null,
        existingStopDistancePoints: existingStopDist,
        target: body.targetAction === 'set_fixed' ? (body.target ?? null) : null,
        scaledTargets: body.targetAction === 'set_scaled' ? (body.targetLegs ?? null) : null,
      });

      const override = overrides[trade.id];
      const data: Prisma.TradeUpdateInput = {};
      let touched = false;

      // Stop leg
      if (override && override.stopPrice !== undefined) {
        data.manualStopPrice = override.stopPrice;
        touched = true;
      } else if (body.stopAction === 'clear') {
        data.manualStopPrice = null;
        touched = true;
      } else if (body.stopAction === 'set' && computed.stopPrice !== null) {
        if (canWriteLeg(trade.initialStopPrice, trade.manualStopPrice)) {
          data.manualStopPrice = computed.stopPrice;
          touched = true;
        }
      }

      // Target leg
      if (override && override.targetPrice !== undefined) {
        data.manualTargetPrice = override.targetPrice;
        data.manualTargetLegs = Prisma.DbNull;
        touched = true;
      } else if (body.targetAction === 'clear') {
        data.manualTargetPrice = null;
        data.manualTargetLegs = Prisma.DbNull;
        touched = true;
      } else if (
        (body.targetAction === 'set_fixed' || body.targetAction === 'set_scaled') &&
        computed.targetPrice !== null
      ) {
        if (canWriteLeg(trade.initialTargetPrice, trade.manualTargetPrice)) {
          data.manualTargetPrice = computed.targetPrice;
          data.manualTargetLegs = computed.targetLegs
            ? (computed.targetLegs as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull;
          touched = true;
        }
      }

      if (touched) {
        updates.push({ id: trade.id, accountId: trade.accountId, data });
      } else {
        skippedCount += 1;
      }
    }

    if (updates.length > 0) {
      await this.prisma.$transaction(
        updates.map((u) => this.prisma.trade.update({ where: { id: u.id }, data: u.data })),
      );
      const byAccount = new Map<string, string[]>();
      for (const u of updates) {
        const list = byAccount.get(u.accountId) ?? [];
        list.push(u.id);
        byAccount.set(u.accountId, list);
      }
      for (const [accountId, ids] of byAccount) {
        await this.reconstruction.attributeRiskForAccount(accountId, ids);
      }
      await this.reconstruction.computeExcursionsForTrades(updates.map((u) => u.id));
    }

    return { updatedCount: updates.length, skippedCount };
  }

  /**
   * Bulk-assign a Strategy tag across selected trades (expanding to decision peers so
   * copy-fleet decisions stay consistent).
   */
  async bulkSetStrategyTag(body: BulkTradeTagsDto): Promise<{ updatedCount: number }> {
    const uniqueIds = [...new Set(body.tradeIds)].filter(Boolean);
    if (uniqueIds.length === 0) return { updatedCount: 0 };

    const tag = await this.prisma.tag.findUnique({ where: { id: body.strategyTagId } });
    if (!tag || tag.type !== 'strategy') {
      throw AppException.of('error.notFound', { resource: 'tag' }, 404);
    }

    const selected = await this.prisma.trade.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, decisionId: true },
    });
    const decisionIds = [...new Set(selected.map((t) => t.decisionId).filter((d): d is string => d !== null))];
    const peers = decisionIds.length
      ? await this.prisma.trade.findMany({
          where: { decisionId: { in: decisionIds } },
          select: { id: true },
        })
      : [];
    const targetIds = [...new Set([...selected.map((t) => t.id), ...peers.map((p) => p.id)])];
    if (targetIds.length === 0) return { updatedCount: 0 };

    const replace = body.replaceStrategy !== false;
    await this.prisma.$transaction(async (tx) => {
      if (replace) {
        const strategyTags = await tx.tag.findMany({ where: { type: 'strategy' }, select: { id: true } });
        const stratIds = strategyTags.map((s) => s.id);
        if (stratIds.length > 0) {
          await tx.tradeTag.deleteMany({
            where: { tradeId: { in: targetIds }, tagId: { in: stratIds } },
          });
        }
      }
      await tx.tradeTag.createMany({
        data: targetIds.map((tradeId) => ({ tradeId, tagId: tag.id })),
        skipDuplicates: true,
      });
    });

    return { updatedCount: targetIds.length };
  }

  /** Closed trades among `ids` that still lack a Strategy tag (decision-aware). */
  async missingSetupTrades(ids: string[]): Promise<MissingSetupTradeDto[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.trade.findMany({
      where: { id: { in: ids }, status: 'closed' },
      include: {
        account: { select: { identifier: true } },
        instrument: { select: { currency: true } },
        tags: { include: { tag: { select: { type: true } } } },
      },
    });
    const missingOwn = rows.filter((r) => !r.tags.some((t) => t.tag.type === 'strategy'));
    const decisionIds = [...new Set(missingOwn.map((r) => r.decisionId).filter((d): d is string => d !== null))];
    const taggedDecisions = new Set(
      decisionIds.length
        ? (
            await this.prisma.trade.findMany({
              where: {
                decisionId: { in: decisionIds },
                tags: { some: { tag: { type: 'strategy' } } },
              },
              select: { decisionId: true },
              distinct: ['decisionId'],
            })
          ).map((r) => r.decisionId)
        : [],
    );

    return missingOwn
      .filter((r) => !(r.decisionId && taggedDecisions.has(r.decisionId)))
      .map((r) => ({
        id: r.id,
        accountId: r.accountId,
        accountIdentifier: r.account.identifier,
        contractSymbol: r.contractSymbol,
        direction: r.direction,
        closedAtUtc: (r.closedAtUtc ?? r.openedAtUtc).toISOString(),
        netPnl: decToNum(r.netPnl),
        grossPnl: decToNum(r.grossPnl),
        currency: r.instrument.currency,
      }));
  }

  async recomputeAllExcursions(): Promise<number> {
    return this.reconstruction.computeExcursionsForAllClosed();
  }

  /**
   * Set (or clear, with null) the planned/unplanned judgement on a trade. Cascades
   * across the trade's decision like the reviewed flag: a decision mirrored over a
   * 36-account fleet was ONE decision to enter, so it was planned (or not) exactly once.
   */
  async setPlanning(id: string, planning: TradePlanning | null): Promise<void> {
    const trade = await this.prisma.trade.findUnique({ where: { id }, select: { decisionId: true } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    if (trade.decisionId) {
      await this.prisma.trade.updateMany({ where: { decisionId: trade.decisionId }, data: { planning } });
    } else {
      await this.prisma.trade.update({ where: { id }, data: { planning } });
    }
  }

  /**
   * Set (or clear, with null) the conviction-at-entry rating (1–5). Cascades across
   * the trade's decision exactly like planning: one entry decision, one rating.
   */
  async setConfidence(id: string, confidence: TradeConfidence | null): Promise<void> {
    const trade = await this.prisma.trade.findUnique({ where: { id }, select: { decisionId: true } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    if (trade.decisionId) {
      await this.prisma.trade.updateMany({ where: { decisionId: trade.decisionId }, data: { confidence } });
    } else {
      await this.prisma.trade.update({ where: { id }, data: { confidence } });
    }
  }

  /**
   * Of `ids`, the trades still without a confidence rating. A trade whose decision has
   * ANY rated member counts as rated, so rating one copy silences the whole fleet even
   * if a sibling was grouped after the cascade ran. Unknown ids are simply dropped.
   */
  async unratedIds(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.prisma.trade.findMany({
      where: { id: { in: ids } },
      select: { id: true, decisionId: true, confidence: true },
    });
    const decisionIds = [...new Set(rows.filter((r) => r.confidence === null && r.decisionId).map((r) => r.decisionId!))];
    const ratedDecisions = new Set(
      decisionIds.length
        ? (
            await this.prisma.trade.findMany({
              where: { decisionId: { in: decisionIds }, confidence: { not: null } },
              select: { decisionId: true },
              distinct: ['decisionId'],
            })
          ).map((r) => r.decisionId)
        : [],
    );
    return rows
      .filter((r) => r.confidence === null && !(r.decisionId && ratedDecisions.has(r.decisionId)))
      .map((r) => r.id);
  }

  async list(query: TradesQuery): Promise<TradeListItemDto[]> {
    const where: Prisma.TradeWhereInput = {};
    if (query.accountIds?.length) where.accountId = { in: query.accountIds };
    else if (query.accountId) where.accountId = query.accountId;
    if (query.contractSymbol) where.contractSymbol = query.contractSymbol;
    if (query.symbolRoot) where.instrument = { symbolRoot: query.symbolRoot };
    if (query.dateField === 'closed') {
      // Realized-P/L view (calendar): closed trades only, half-open [from, to) on close.
      where.status = 'closed';
      if (query.from || query.to) {
        where.closedAtUtc = {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lt: new Date(query.to) } : {}),
        };
      }
    } else if (query.from || query.to) {
      // Legacy open-time range — inclusive upper bound, unchanged for the trades page.
      where.openedAtUtc = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }
    if (query.confidence?.length) {
      // Selected levels, plus unrated (null) trades when 'unrated' is part of the filter.
      const levels = query.confidence.filter((c): c is TradeConfidence => c !== CONFIDENCE_UNRATED);
      const or: Prisma.TradeWhereInput[] = [];
      if (levels.length) or.push({ confidence: { in: levels } });
      if (query.confidence.includes(CONFIDENCE_UNRATED)) or.push({ confidence: null });
      where.OR = or;
    }
    if (query.missingStrategyTag) {
      where.status = 'closed';
      where.tags = { none: { tag: { type: 'strategy' } } };
    } else if (query.strategyTagIds?.length) {
      where.tags = { some: { tagId: { in: query.strategyTagIds } } };
    }

    const sortBy = query.sortBy && SORTABLE.has(query.sortBy) ? query.sortBy : 'openedAtUtc';
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    // Nullable columns: keep nulls at the bottom in both directions.
    const orderBy: Prisma.TradeOrderByWithRelationInput =
      sortBy === 'confidence' || sortBy === 'postExitMfePoints'
        ? { [sortBy]: { sort: sortDir, nulls: 'last' } }
        : { [sortBy]: sortDir };

    const trades = await this.prisma.trade.findMany({
      where,
      include: {
        instrument: true,
        account: { select: { identifier: true } },
        tags: { include: { tag: true } },
      },
      orderBy,
    });

    // "Has chart data" must be resolved exactly as the detail view resolves its chart
    // (canonical contract + Globex session-day), or the flag never matches the registry
    // rows and every trade shows the "no chart" hint despite having a chart.
    const readyIds = await this.marketData.readyTradeIds(
      trades.map((t) => ({ id: t.id, contractSymbol: t.contractSymbol, openedAtUtc: t.openedAtUtc })),
    );

    return trades.map((t) => this.toListItem(t, readyIds.has(t.id)));
  }

  /** Every open position, newest first — the reconciliation worklist (Settings → Reconcile). */
  async listOpen(): Promise<TradeListItemDto[]> {
    const trades = await this.prisma.trade.findMany({
      where: { status: 'open' },
      include: { instrument: true, account: { select: { identifier: true } } },
      orderBy: { openedAtUtc: 'desc' },
    });
    const readyIds = await this.marketData.readyTradeIds(
      trades.map((t) => ({ id: t.id, contractSymbol: t.contractSymbol, openedAtUtc: t.openedAtUtc })),
    );
    return trades.map((t) => this.toListItem(t, readyIds.has(t.id)));
  }

  async detail(id: string): Promise<TradeDetailDto> {
    const trade = await this.prisma.trade.findUnique({
      where: { id },
      include: {
        instrument: true,
        account: { select: { identifier: true } },
        executionLinks: { include: { execution: true }, orderBy: { ordinal: 'asc' } },
        tags: { include: { tag: true } },
        notes: { orderBy: { createdAt: 'desc' } },
        screenshots: { orderBy: { createdAt: 'asc' } },
        playbook: { include: { rules: { orderBy: { sortOrder: 'asc' } } } },
        ruleChecks: { select: { ruleId: true, status: true, auto: true } },
      },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);

    // Commission/fees are derived from the account's profile rate for this symbol
    // (per contract per side), not stored per fill — so the detail table shows the
    // same numbers the engine summed into the trade's net P/L. Null when unconfigured.
    const rate = await this.commissionRateFor(trade.accountId, trade.instrument.symbolRoot);

    // Within a single flat-to-flat trade the running position is the cumulative
    // signed quantity (it starts flat), so no engine replay is needed here.
    let position = 0;
    const executions: ExecutionDto[] = [];
    const markers: ChartMarkerDto[] = [];
    for (const link of trade.executionLinks) {
      const e = link.execution;
      const signed = e.side === 'buy' ? e.qty : -e.qty;
      const prevAbs = Math.abs(position);
      position += signed;
      const kind: 'entry' | 'exit' = Math.abs(position) >= prevAbs ? 'entry' : 'exit';

      executions.push({
        id: e.id,
        execTimeUtc: e.execTimeUtc.toISOString(),
        side: e.side,
        qty: e.qty,
        price: decToNumReq(e.price),
        runningPosition: position,
        commission: rate ? round2(e.qty * rate.commission) : null,
        fees: rate ? round2(e.qty * rate.fee) : null,
      });
      markers.push({
        time: Math.floor(e.execTimeUtc.getTime() / 1000),
        side: e.side,
        kind,
        qty: e.qty,
        price: decToNumReq(e.price),
      });
    }

    const marketData = await this.marketData.buildWindowDto(
      trade.contractSymbol,
      trade.openedAtUtc,
      trade.closedAtUtc,
    );

    const playbook = buildTradePlaybookDto(trade);
    // Only offer a `.twconfig` suggestion when the trade is untagged (avoids a needless scan).
    const suggestedPlaybook = playbook ? null : await this.playbooks.suggestedPlaybookFor(trade);

    // SMB "one good trade a day": is this the best trade of its session day?
    const settings = await this.settings.get();
    const { tradingDate } = cockpitSessionBounds(
      (trade.closedAtUtc ?? trade.openedAtUtc).getTime(),
      settings.displayTimezone,
      settings.cockpit.sessionResetHour,
    );
    const dayReview = await this.prisma.sessionReview.findUnique({
      where: { tradingDate },
      select: { bestTradeId: true },
    });
    const bestOfDay = dayReview?.bestTradeId === trade.id;

    const decisionAnnotations = await this.buildDecisionAnnotations(
      trade.id,
      trade.decisionId,
      trade.tags,
      trade.playbookId,
    );

    return {
      id: trade.id,
      accountId: trade.accountId,
      accountIdentifier: trade.account.identifier,
      contractSymbol: trade.contractSymbol,
      symbolRoot: trade.instrument.symbolRoot,
      stats: this.toStats(trade as TradeWithInstrument),
      executions,
      markers,
      marketData,
      tags: trade.tags
        .map((tt) => ({
          id: tt.tag.id,
          type: tt.tag.type,
          name: tt.tag.name,
          color: tt.tag.color,
          valence: tt.tag.valence,
          sortOrder: tt.tag.sortOrder,
        }))
        .sort(
          (a, b) =>
            a.type.localeCompare(b.type) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
        ),
      notes: trade.notes.map((n) => ({
        id: n.id,
        body: n.body,
        createdAt: n.createdAt.toISOString(),
        updatedAt: n.updatedAt.toISOString(),
      })),
      screenshots: trade.screenshots.map((s) => ({
        id: s.id,
        originalName: s.originalName,
        mimeType: s.mimeType,
        sizeBytes: s.sizeBytes,
        caption: s.caption,
        createdAt: s.createdAt.toISOString(),
      })),
      playbook,
      suggestedPlaybook,
      bestOfDay,
      planning: trade.planning,
      confidence: trade.confidence as TradeConfidence | null,
      decisionAnnotations,
    };
  }

  /**
   * Sibling-member annotations for the copy-fleet read-through: notes, screenshots,
   * and not-yet-applied tags from the OTHER members of this trade's decision, each
   * labelled with its account. Null for singletons/ungrouped trades — the section
   * simply doesn't exist for a solo trade, matching "no copying is implied".
   */
  private async buildDecisionAnnotations(
    tradeId: string,
    decisionId: string | null,
    ownTags: Array<{ tag: { id: string } }>,
    ownPlaybookId: string | null,
  ): Promise<DecisionAnnotationsDto | null> {
    if (!decisionId) return null;
    const siblings = await this.prisma.trade.findMany({
      where: { decisionId, id: { not: tradeId } },
      include: {
        account: { select: { identifier: true } },
        notes: { orderBy: { createdAt: 'desc' } },
        screenshots: { orderBy: { createdAt: 'asc' } },
        tags: { include: { tag: true } },
        playbook: { include: { rules: { orderBy: { sortOrder: 'asc' } } } },
      },
      orderBy: { openedAtUtc: 'asc' },
    });
    if (siblings.length === 0) return null;

    // A setup assigned on a sibling but not here → one-click apply (only when we're untagged).
    let siblingPlaybook: PlaybookDto | null = null;
    if (!ownPlaybookId) {
      const withPlaybook = siblings.find((s) => s.playbook != null);
      if (withPlaybook?.playbook) siblingPlaybook = toPlaybookDto(withPlaybook.playbook);
    }

    const ownTagIds = new Set(ownTags.map((t) => t.tag.id));
    const siblingTags = new Map<string, TagDto>();
    for (const sib of siblings) {
      for (const tt of sib.tags) {
        if (!ownTagIds.has(tt.tag.id) && !siblingTags.has(tt.tag.id)) {
          siblingTags.set(tt.tag.id, {
            id: tt.tag.id,
            type: tt.tag.type,
            name: tt.tag.name,
            color: tt.tag.color,
            valence: tt.tag.valence,
            sortOrder: tt.tag.sortOrder,
          });
        }
      }
    }

    return {
      decisionId,
      memberCount: siblings.length + 1,
      notes: siblings.flatMap((sib) =>
        sib.notes.map((n) => ({
          id: n.id,
          tradeId: sib.id,
          accountIdentifier: sib.account.identifier,
          body: n.body,
          createdAt: n.createdAt.toISOString(),
          updatedAt: n.updatedAt.toISOString(),
        })),
      ),
      tags: [...siblingTags.values()].sort(
        (a, b) => a.type.localeCompare(b.type) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      ),
      screenshots: siblings.flatMap((sib) =>
        sib.screenshots.map((sc) => ({
          id: sc.id,
          tradeId: sib.id,
          accountIdentifier: sib.account.identifier,
          originalName: sc.originalName,
          mimeType: sc.mimeType,
          sizeBytes: sc.sizeBytes,
          caption: sc.caption,
          createdAt: sc.createdAt.toISOString(),
        })),
      ),
      playbook: siblingPlaybook,
    };
  }

  /**
   * The account's commission rate for one symbol root (per contract per side), via
   * its commission profile — or null when the account has no profile or the profile
   * has no row for the symbol (gross-only).
   */
  private async commissionRateFor(
    accountId: string,
    symbolRoot: string,
  ): Promise<{ commission: number; fee: number } | null> {
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { commissionProfile: { select: { rates: { where: { symbolRoot } } } } },
    });
    const r = account?.commissionProfile?.rates[0];
    return r ? { commission: r.commission.toNumber(), fee: r.fee.toNumber() } : null;
  }

  private toListItem(t: TradeWithInstrument, hasMarketData: boolean): TradeListItemDto {
    return {
      id: t.id,
      accountId: t.accountId,
      accountIdentifier: t.account.identifier,
      contractSymbol: t.contractSymbol,
      symbolRoot: t.instrument.symbolRoot,
      direction: t.direction,
      status: t.status,
      openedAtUtc: t.openedAtUtc.toISOString(),
      closedAtUtc: t.closedAtUtc ? t.closedAtUtc.toISOString() : null,
      qtyTotal: t.qtyTotal,
      openQty: t.openQty,
      avgEntry: decToNumReq(t.avgEntry),
      avgExit: decToNum(t.avgExit),
      netPnl: decToNum(t.netPnl),
      grossPnl: decToNum(t.grossPnl),
      hasCommissionData: t.hasCommissionData,
      pnlPoints: decToNum(t.pnlPoints),
      pnlTicks: decToNum(t.pnlTicks),
      durationSec: t.durationSec,
      currency: t.instrument.currency,
      mfePoints: decToNum(t.mfePoints),
      maePoints: decToNum(t.maePoints),
      postExitMfePoints: decToNum(t.postExitMfePoints),
      postExitMaePoints: decToNum(t.postExitMaePoints),
      postExitMfeUsd: decToNum(t.postExitMfeUsd),
      postExitStoppedOut: t.postExitStoppedOut,
      hasMarketData,
      tags: (t.tags ?? []).map(({ tag }) => ({
        id: tag.id,
        type: tag.type,
        name: tag.name,
        color: tag.color,
        valence: tag.valence,
        sortOrder: tag.sortOrder,
      })),
      tickSize: decToNumReq(t.instrument.tickSize),
      pointValue: decToNumReq(t.instrument.pointValue),
      initialStopPrice: decToNum(t.initialStopPrice),
      initialTargetPrice: decToNum(t.initialTargetPrice),
      decisionId: t.decisionId,
      decisionManual: t.decisionOverrideKey !== null,
      rMultiple: decToNum(t.rMultiple),
      riskSource: t.riskSource,
      exitType: t.exitType,
      stopWidened: t.stopWidened,
      planning: t.planning,
      confidence: t.confidence as TradeConfidence | null,
    };
  }

  private toStats(t: TradeWithInstrument): TradeStatsDto {
    // Exit quality (§4.1). Give-back and heat are derived from the stored excursions;
    // best-exit is its own persisted column. All null-safe: no market data ⇒ null.
    const mfePoints = decToNum(t.mfePoints);
    const maePoints = decToNum(t.maePoints);
    const mfeUsd = decToNum(t.mfeUsd);
    const pnlPoints = decToNum(t.pnlPoints);
    const grossPnl = decToNum(t.grossPnl);
    const giveBackPoints =
      mfePoints !== null && pnlPoints !== null ? Math.max(0, mfePoints - pnlPoints) : null;
    const giveBackUsd =
      mfeUsd !== null && grossPnl !== null ? Math.max(0, mfeUsd - grossPnl) : null;
    const heatRatio =
      mfePoints !== null && mfePoints > 0 && maePoints !== null ? maePoints / mfePoints : null;
    return {
      direction: t.direction,
      status: t.status,
      qtyTotal: t.qtyTotal,
      openQty: t.openQty,
      numExecutions: t.numExecutions,
      numEntries: t.numEntries,
      numExits: t.numExits,
      flipped: t.flipped,
      avgEntry: decToNumReq(t.avgEntry),
      avgExit: decToNum(t.avgExit),
      grossPnl: decToNum(t.grossPnl),
      netPnl: decToNum(t.netPnl),
      hasCommissionData: t.hasCommissionData,
      totalCommission: decToNumReq(t.totalCommission),
      totalFees: decToNumReq(t.totalFees),
      pnlPoints: decToNum(t.pnlPoints),
      pnlTicks: decToNum(t.pnlTicks),
      durationSec: t.durationSec,
      mfePoints: decToNum(t.mfePoints),
      maePoints: decToNum(t.maePoints),
      mfeUsd: decToNum(t.mfeUsd),
      maeUsd: decToNum(t.maeUsd),
      mfeEfficiency: decToNum(t.mfeEfficiency),
      giveBackPoints,
      giveBackUsd,
      heatRatio,
      bestExitPoints: decToNum(t.bestExitPoints),
      bestExitUsd: decToNum(t.bestExitUsd),
      initialStopPrice: decToNum(t.initialStopPrice),
      initialTargetPrice: decToNum(t.initialTargetPrice),
      initialRiskPoints: decToNum(t.initialRiskPoints),
      initialRiskUsd: decToNum(t.initialRiskUsd),
      rMultiple: decToNum(t.rMultiple),
      riskSource: t.riskSource,
      stopWidened: t.stopWidened,
      maxRiskPoints: decToNum(t.maxRiskPoints),
      exitType: t.exitType,
      manualStopPrice: decToNum(t.manualStopPrice),
      manualTargetPrice: decToNum(t.manualTargetPrice),
      manualTargetLegs: Array.isArray(t.manualTargetLegs)
        ? (t.manualTargetLegs as unknown as ManualTargetLeg[])
        : null,
      closingStopPrice: decToNum(t.closingStopPrice),
      postExitMfePoints: decToNum(t.postExitMfePoints),
      postExitMaePoints: decToNum(t.postExitMaePoints),
      postExitMfeUsd: decToNum(t.postExitMfeUsd),
      postExitMaeUsd: decToNum(t.postExitMaeUsd),
      postExitMfeAtUtc: t.postExitMfeAtUtc ? t.postExitMfeAtUtc.toISOString() : null,
      postExitCutoffUtc: t.postExitCutoffUtc ? t.postExitCutoffUtc.toISOString() : null,
      postExitStopPrice: decToNum(t.postExitStopPrice),
      postExitStoppedOut: t.postExitStoppedOut,
      postExitStoppedAtUtc: t.postExitStoppedAtUtc ? t.postExitStoppedAtUtc.toISOString() : null,
      currency: t.instrument.currency,
      pointValue: decToNumReq(t.instrument.pointValue),
      tickSize: decToNumReq(t.instrument.tickSize),
    };
  }
}
