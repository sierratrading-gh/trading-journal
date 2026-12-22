import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  ASSET_CLASSES,
  RULE_CHECK_STATUSES,
  SIDES,
  TRADE_PLANNINGS,
  CONFIDENCE_UNRATED,
  type AssetClass,
  type BulkRiskOverwriteMode,
  type BulkSetTradeRiskDto,
  type BulkSetTradeRiskResultDto,
  type BulkTradeTagsDto,
  type ConfidenceFilterValue,
  type CreateManualTradeDto,
  type CreateManualTradeResultDto,
  type ManualTargetLeg,
  type MissingSetupTradeDto,
  type Side,
  type TradeConfidence,
  type TradePlanning,
  type RuleCheckStatus,
  type TagDto,
  type TradePlaybookDto,
  type TradeDetailDto,
  type TradeListItemDto,
  type TradesQuery,
} from '@trading-journal/shared';
import { TradesService } from './trades.service';
import { TagsService } from '../tags/tags.service';
import { PlaybooksService } from '../playbooks/playbooks.service';
import { LiveIngestService } from '../live/live-ingest.service';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';
import { IsISO8601, IsNotEmpty, IsPositive, MaxLength } from 'class-validator';

class ManualTradeLegBody {
  @IsIn([...SIDES]) side!: Side;
  @IsNumber() @IsPositive() qty!: number;
  @IsNumber() @IsPositive() price!: number;
  @IsISO8601() execTimeUtc!: string;
}

class CreateManualTradeBody implements CreateManualTradeDto {
  @IsString() @IsNotEmpty() @MaxLength(128) accountIdentifier!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) contractSymbol!: string;
  @IsOptional() @IsIn([...ASSET_CLASSES]) assetClass?: AssetClass;
  @IsArray() @ValidateNested({ each: true }) @Type(() => ManualTradeLegBody) legs!: ManualTradeLegBody[];
  @IsOptional() @IsString() @MaxLength(10000) notes?: string;
}

class SetTradeTagsBody {
  @IsArray() @IsString({ each: true }) tagIds!: string[];
}

class RuleCheckInput {
  @IsString() ruleId!: string;
  @IsIn([...RULE_CHECK_STATUSES]) status!: RuleCheckStatus;
}

/** Assign (playbookId) or clear (null) a trade's setup and set its manual per-rule checks. */
class SetTradePlaybookBody {
  @ValidateIf((_, v) => v !== null) @IsString() playbookId!: string | null;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => RuleCheckInput) checks?: RuleCheckInput[];
}

/** Manual stop/target override: a number sets the leg, explicit null clears it. */
class SetTradeRiskBody {
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() stopPrice?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() targetPrice?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsArray() targetLegs?: ManualTargetLeg[] | null;
}

class BulkSetTradeRiskBody implements BulkSetTradeRiskDto {
  @IsArray() @IsString({ each: true }) tradeIds!: string[];
  @IsIn(['leave', 'set', 'clear']) stopAction!: 'leave' | 'set' | 'clear';
  @IsOptional() @IsObject() stop?: BulkSetTradeRiskDto['stop'];
  @IsIn(['leave', 'set_fixed', 'set_scaled', 'clear'])
  targetAction!: 'leave' | 'set_fixed' | 'set_scaled' | 'clear';
  @IsOptional() @IsObject() target?: BulkSetTradeRiskDto['target'];
  @IsOptional() @IsArray() targetLegs?: BulkSetTradeRiskDto['targetLegs'];
  @IsOptional() @IsIn(['missing_only', 'overwrite_non_manual', 'overwrite_all'])
  overwriteMode?: BulkRiskOverwriteMode;
  @IsOptional() @IsObject() overrides?: BulkSetTradeRiskDto['overrides'];
}

class BulkTradeTagsBody implements BulkTradeTagsDto {
  @IsArray() @IsString({ each: true }) tradeIds!: string[];
  @IsString() strategyTagId!: string;
  @IsOptional() @IsBoolean() replaceStrategy?: boolean;
}

/** Planned/unplanned judgement: a member value sets it, explicit null clears it back to unset. */
class SetTradePlanningBody {
  @ValidateIf((_, v) => v !== null) @IsIn([...TRADE_PLANNINGS]) planning!: TradePlanning | null;
}

class TradesQueryDto {
  @IsOptional() @IsString() accountId?: string;
  /** Comma-separated account ids; takes precedence over `accountId`. */
  @IsOptional() @IsString() accounts?: string;
  @IsOptional() @IsString() symbolRoot?: string;
  @IsOptional() @IsString() contractSymbol?: string;
  @IsOptional() @IsIn(['opened', 'closed']) dateField?: 'opened' | 'closed';
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsString() sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
  /** Comma-separated confidence filter: levels 1–5 and/or `unrated` (e.g. `5,4,unrated`). */
  @IsOptional() @Matches(/^(?:[1-5]|unrated)(?:,(?:[1-5]|unrated))*$/) confidence?: string;
  /** Comma-separated strategy tag IDs. */
  @IsOptional() @IsString() strategyTagIds?: string;
  /** '1' ⇒ closed trades with zero strategy tags. */
  @IsOptional() @IsIn(['0', '1']) missingStrategyTag?: '0' | '1';
}

/** Conviction at entry: 1–5 sets it, explicit null clears it back to not rated. */
class SetTradeConfidenceBody {
  @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) @Max(5) confidence!: TradeConfidence | null;
}

/** Ids to check for the "rate your entry" reminder (comma-separated). */
class UnratedTradesQueryDto {
  @IsString() ids!: string;
}

/** Parse the validated `confidence` filter param into typed tokens. */
function parseConfidenceFilter(raw: string | undefined): ConfidenceFilterValue[] | undefined {
  if (!raw) return undefined;
  return raw.split(',').map((s) => (s === CONFIDENCE_UNRATED ? CONFIDENCE_UNRATED : (Number(s) as TradeConfidence)));
}

@Controller('trades')
export class TradesController {
  constructor(
    private readonly trades: TradesService,
    private readonly tags: TagsService,
    private readonly playbooks: PlaybooksService,
    private readonly liveIngest: LiveIngestService,
    private readonly prisma: PrismaService,
  ) {}

  /** Manually log a single- or multi-leg trade through the standard ingest + reconstruction pipeline. */
  @Post('manual')
  async createManual(@Body() body: CreateManualTradeBody): Promise<CreateManualTradeResultDto> {
    if (!body.legs || body.legs.length === 0) {
      throw AppException.of('error.validation', { field: 'legs' }, 422);
    }
    const accountIdentifier = body.accountIdentifier.trim();
    const contractSymbol = body.contractSymbol.trim().toUpperCase();
    const assetClass: AssetClass = body.assetClass ?? 'futures';

    const fills = body.legs.map((leg, idx) => ({
      source: 'manual',
      accountIdentifier,
      contractSymbol,
      side: leg.side,
      qty: leg.qty,
      price: leg.price,
      execTimeUtc: leg.execTimeUtc,
      assetClass,
      seq: idx + 1,
    }));

    const res = await this.liveIngest.ingestFills('manual', fills, { mode: 'backfill' });
    if (res.unknownRoots.length > 0) {
      throw AppException.of('error.instrument.unknownSymbol', { symbol: res.unknownRoots.join(', ') }, 422);
    }

    const latestTrade = await this.prisma.trade.findFirst({
      where: {
        account: { identifier: accountIdentifier },
        contractSymbol,
      },
      orderBy: { openedAtUtc: 'desc' },
      select: { id: true },
    });

    if (latestTrade && body.notes?.trim()) {
      await this.prisma.tradeNote.create({
        data: {
          tradeId: latestTrade.id,
          body: body.notes.trim(),
        },
      });
    }

    return { inserted: res.inserted, tradeId: latestTrade?.id ?? null };
  }

  @Get()
  list(@Query() query: TradesQueryDto): Promise<TradeListItemDto[]> {
    const { accounts, confidence, strategyTagIds, missingStrategyTag, ...rest } = query;
    const accountIds = accounts
      ? accounts.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    const parsedStrategyIds = strategyTagIds
      ? strategyTagIds.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
    return this.trades.list({
      ...rest,
      accountIds,
      confidence: parseConfidenceFilter(confidence),
      strategyTagIds: parsedStrategyIds,
      missingStrategyTag: missingStrategyTag === '1',
    } as TradesQuery);
  }

  /**
   * Of the given trades, which still lack a confidence rating — counting a trade as
   * rated when any member of its decision is. Backs the 10s "rate your entry" reminder.
   * Declared before `:id` so the literal path isn't captured as a trade id.
   */
  @Get('unrated')
  unrated(@Query() query: UnratedTradesQueryDto): Promise<{ unratedIds: string[] }> {
    const ids = query.ids.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
    return this.trades.unratedIds(ids).then((unratedIds) => ({ unratedIds }));
  }

  /** Closed trades among `ids` that still lack a Strategy tag (for Mandatory Setups banner). */
  @Get('missing-setup')
  missingSetup(@Query() query: UnratedTradesQueryDto): Promise<{ trades: MissingSetupTradeDto[] }> {
    const ids = query.ids.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
    return this.trades.missingSetupTrades(ids).then((trades) => ({ trades }));
  }

  /** Bulk-apply fixed or scaled bracket SL/TP levels across selected trades. */
  @Patch('bulk-risk')
  bulkRisk(@Body() body: BulkSetTradeRiskBody): Promise<BulkSetTradeRiskResultDto> {
    return this.trades.bulkSetRisk(body);
  }

  /** Bulk-assign a Strategy tag across selected trades (cascading across decision peers). */
  @Patch('bulk-tags')
  bulkTags(@Body() body: BulkTradeTagsBody): Promise<{ updatedCount: number }> {
    return this.trades.bulkSetStrategyTag(body);
  }

  /** Recompute in-trade and post-exit excursions across all closed trades (e.g. after cutoff change). */
  @Post('recompute-excursions')
  recomputeExcursions(): Promise<{ count: number }> {
    return this.trades.recomputeAllExcursions().then((count) => ({ count }));
  }

  @Get(':id')
  detail(@Param('id') id: string): Promise<TradeDetailDto> {
    return this.trades.detail(id);
  }

  /** Set/clear the manual initial stop/target (R-multiple layer) — re-attributes the trade. */
  @Patch(':id/risk')
  setRisk(@Param('id') id: string, @Body() body: SetTradeRiskBody): Promise<TradeDetailDto> {
    return this.trades.setRisk(id, body);
  }

  /**
   * Set or clear the planned-vs-unplanned judgement. Cascades across the trade's
   * decision (one entry decision, one judgement), like the reviewed flag.
   */
  @Put(':id/planning')
  async setPlanning(@Param('id') id: string, @Body() body: SetTradePlanningBody): Promise<{ ok: true }> {
    await this.trades.setPlanning(id, body.planning);
    return { ok: true };
  }

  /**
   * Set or clear the conviction-at-entry rating (1–5). Cascades across the trade's
   * decision: a copy-fleet was one entry decision, so it gets one rating.
   */
  @Put(':id/confidence')
  async setConfidence(@Param('id') id: string, @Body() body: SetTradeConfidenceBody): Promise<{ ok: true }> {
    await this.trades.setConfidence(id, body.confidence);
    return { ok: true };
  }

  /** Replace the full set of strategy/emotion tags applied to a trade. */
  @Put(':id/tags')
  setTags(@Param('id') id: string, @Body() body: SetTradeTagsBody): Promise<TagDto[]> {
    return this.tags.setTradeTags(id, body.tagIds);
  }

  /**
   * Assign (or clear) this trade's playbook + set its per-rule checks.
   * Cascades to every member of the trade's decision. Returns the resulting block, null when cleared.
   */
  @Put(':id/playbook')
  setPlaybook(@Param('id') id: string, @Body() body: SetTradePlaybookBody): Promise<TradePlaybookDto | null> {
    return this.playbooks.setTradePlaybook(id, { playbookId: body.playbookId, checks: body.checks ?? [] });
  }
}
