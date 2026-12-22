import { Controller, Get, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import {
  BREAKDOWN_DIMENSIONS,
  CONFIDENCE_UNRATED,
  type AnalyticsBreakdownDto,
  type AnalyticsQuery,
  type AnalyticsSummaryDto,
  type BreakdownDimension,
  type ConfidenceFilterValue,
  type CrossMatrixDto,
  type ExitType,
  type PlaybookEdgeAnalysis,
  type RollingTrendsResult,
  type TradeConfidence,
  type TradeDirection,
  type TradePlanning,
  type TradeScatterDto,
} from '@trading-journal/shared';
import { AnalyticsService } from './analytics.service';

/** Split a comma-separated param into a clean string list (empty ⇒ undefined). */
function splitList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

function splitNumbers(raw: string | undefined, min: number, max: number): number[] | undefined {
  const list = splitList(raw);
  if (!list) return undefined;
  const nums = list.map(Number).filter((n) => Number.isInteger(n) && n >= min && n <= max);
  return nums.length ? nums : undefined;
}

function splitConfidences(raw: string | undefined): ConfidenceFilterValue[] | undefined {
  const list = splitList(raw);
  if (!list) return undefined;
  const out: ConfidenceFilterValue[] = [];
  for (const s of list) {
    if (s === CONFIDENCE_UNRATED) out.push(CONFIDENCE_UNRATED);
    else {
      const n = Number(s);
      if (Number.isInteger(n) && n >= 1 && n <= 5) out.push(n as TradeConfidence);
    }
  }
  return out.length ? out : undefined;
}

class AnalyticsQueryDto {
  /** Comma-separated account ids; empty ⇒ all accounts. */
  @IsOptional() @IsString() accounts?: string;
  @IsOptional() @IsString() symbolRoot?: string;
  @IsOptional() @IsString() contractSymbol?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  /** '0' ⇒ gross-only P/L; anything else (default) ⇒ net-when-available. */
  @IsOptional() @IsIn(['0', '1']) net?: '0' | '1';
  /** Statistical unit: per-account trade rows (default) or copy-fleet decisions. */
  @IsOptional() @IsIn(['trade', 'decision']) unit?: 'trade' | 'decision';
  /** P/L denomination: account dollars (default), points, or ticks. */
  @IsOptional() @IsIn(['currency', 'points', 'ticks']) denom?: 'currency' | 'points' | 'ticks';
  /** Combinable page-wide dimension filters (comma-separated). */
  @IsOptional() @IsString() playbookIds?: string;
  @IsOptional() @IsString() strategyTagIds?: string;
  @IsOptional() @IsString() emotionTagIds?: string;
  @IsOptional() @IsString() directions?: string;
  @IsOptional() @IsString() sessions?: string;
  @IsOptional() @IsString() hours?: string;
  @IsOptional() @IsString() daysOfWeek?: string;
  @IsOptional() @IsString() plannings?: string;
  @IsOptional() @IsString() confidences?: string;
  @IsOptional() @IsString() exitTypes?: string;
  @IsOptional() @IsString() dayTypes?: string;
  @IsOptional() @IsString() econDays?: string;
  @IsOptional() @IsString() durationBuckets?: string;
}

class BreakdownQueryDto extends AnalyticsQueryDto {
  @IsIn([...BREAKDOWN_DIMENSIONS]) dimension!: BreakdownDimension;
  @IsOptional() @IsIn([...BREAKDOWN_DIMENSIONS]) secondaryDimension?: BreakdownDimension;
}

class CrossMatrixQueryDto extends AnalyticsQueryDto {
  @IsIn([...BREAKDOWN_DIMENSIONS]) rowDimension!: BreakdownDimension;
  @IsIn([...BREAKDOWN_DIMENSIONS]) colDimension!: BreakdownDimension;
}

class RollingTrendsQueryDto extends AnalyticsQueryDto {
  @IsOptional() @IsString() window?: string;
}

/** Map a validated query DTO to the service's filter shape. */
function toQuery(q: AnalyticsQueryDto): AnalyticsQuery {
  return {
    accountIds: splitList(q.accounts) ?? [],
    symbolRoot: q.symbolRoot,
    contractSymbol: q.contractSymbol,
    from: q.from,
    to: q.to,
    net: q.net !== '0',
    unit: q.unit ?? 'trade',
    denom: q.denom ?? 'currency',
    playbookIds: splitList(q.playbookIds),
    strategyTagIds: splitList(q.strategyTagIds),
    emotionTagIds: splitList(q.emotionTagIds),
    directions: splitList(q.directions) as TradeDirection[] | undefined,
    sessions: splitList(q.sessions) as ('premarket' | 'rth' | 'overnight')[] | undefined,
    hours: splitNumbers(q.hours, 0, 23),
    daysOfWeek: splitNumbers(q.daysOfWeek, 0, 6),
    plannings: splitList(q.plannings) as (TradePlanning | '__untagged__')[] | undefined,
    confidences: splitConfidences(q.confidences),
    exitTypes: splitList(q.exitTypes) as (ExitType | '__untagged__')[] | undefined,
    dayTypes: splitList(q.dayTypes),
    econDays: splitList(q.econDays),
    durationBuckets: splitList(q.durationBuckets),
  };
}

@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('summary')
  summary(@Query() q: AnalyticsQueryDto): Promise<AnalyticsSummaryDto> {
    return this.analytics.summary(toQuery(q));
  }

  @Get('breakdown')
  breakdown(@Query() q: BreakdownQueryDto): Promise<AnalyticsBreakdownDto> {
    return this.analytics.breakdown(q.dimension, toQuery(q), q.secondaryDimension);
  }

  /** Followed-vs-broken expectancy split per playbook rule. */
  @Get('playbook-edge')
  playbookEdge(@Query() q: AnalyticsQueryDto): Promise<PlaybookEdgeAnalysis> {
    return this.analytics.playbookEdge(toQuery(q));
  }

  /** Two-way cross-analysis matrix (`rowDimension × colDimension`). */
  @Get('cross-matrix')
  crossMatrix(@Query() q: CrossMatrixQueryDto): Promise<CrossMatrixDto> {
    return this.analytics.crossMatrix(q.rowDimension, q.colDimension, toQuery(q));
  }

  /** Individual closed trades for the interactive Trade Explorer scatter plot. */
  @Get('scatter')
  scatter(@Query() q: AnalyticsQueryDto): Promise<TradeScatterDto> {
    return this.analytics.tradeScatter(toQuery(q));
  }

  /** Rolling N-trade performance trends (win rate, expectancy, profit factor). */
  @Get('rolling-trends')
  rollingTrends(@Query() q: RollingTrendsQueryDto): Promise<RollingTrendsResult> {
    const parsed = q.window ? Number.parseInt(q.window, 10) : 20;
    const windowSize = Number.isFinite(parsed) ? parsed : 20;
    return this.analytics.rollingTrends(toQuery(q), windowSize);
  }
}
