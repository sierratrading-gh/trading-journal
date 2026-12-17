import { Controller, Get, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import {
  BREAKDOWN_DIMENSIONS,
  type AnalyticsBreakdownDto,
  type AnalyticsQuery,
  type AnalyticsSummaryDto,
  type BreakdownDimension,
  type PlaybookEdgeAnalysis,
} from '@trading-journal/shared';
import { AnalyticsService } from './analytics.service';

/** Split a comma-separated `accounts` param into a clean id list (empty ⇒ all). */
function splitIds(accounts: string | undefined): string[] {
  return accounts ? accounts.split(',').map((s) => s.trim()).filter(Boolean) : [];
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
}

class BreakdownQueryDto extends AnalyticsQueryDto {
  @IsIn([...BREAKDOWN_DIMENSIONS]) dimension!: BreakdownDimension;
}

/** Map a validated query DTO to the service's filter shape. */
function toQuery(q: AnalyticsQueryDto): AnalyticsQuery {
  return {
    accountIds: splitIds(q.accounts),
    symbolRoot: q.symbolRoot,
    contractSymbol: q.contractSymbol,
    from: q.from,
    to: q.to,
    net: q.net !== '0',
    unit: q.unit ?? 'trade',
    denom: q.denom ?? 'currency',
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
    return this.analytics.breakdown(q.dimension, toQuery(q));
  }

  /** Followed-vs-broken expectancy split per playbook rule. */
  @Get('playbook-edge')
  playbookEdge(@Query() q: AnalyticsQueryDto): Promise<PlaybookEdgeAnalysis> {
    return this.analytics.playbookEdge(toQuery(q));
  }
}
