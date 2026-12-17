import { Injectable } from '@nestjs/common';
import {
  BREAKDOWN_DIMENSIONS,
  type AnalyticsQuery,
  type BreakdownDimension,
  type TradesQuery,
} from '@trading-journal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AnalyticsService } from '../../analytics/analytics.service';
import { TradesService } from '../../trades/trades.service';
import type { AiToolDef } from '../providers/ai-provider.interface';

/** Shared filter properties for the analytics/trade tools (JSON-schema fragment). */
const FILTER_PROPS: Record<string, unknown> = {
  accountIds: { type: 'array', items: { type: 'string' }, description: 'Account ids to include; omit for all accounts.' },
  symbolRoot: { type: 'string', description: 'Filter to one symbol root, e.g. "ES".' },
  from: { type: 'string', description: 'Start, ISO datetime or YYYY-MM-DD (inclusive).' },
  to: { type: 'string', description: 'End, ISO datetime or YYYY-MM-DD (exclusive).' },
  net: { type: 'boolean', description: 'Net P/L when true (default); gross when false.' },
};

type Args = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const ids = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length ? v.map((x) => String(x)) : undefined;

/**
 * Read-only tools the global "ask anything" chat can call to ground its answers in
 * real figures. Thin wrappers over the existing analytics/trade services; results are
 * trimmed to keep tool-result tokens small.
 */
@Injectable()
export class AiToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly trades: TradesService,
  ) {}

  definitions(): AiToolDef[] {
    return [
      {
        name: 'list_accounts',
        description: 'List the trading accounts (id + identifier). Use to resolve account names to ids.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'get_analytics_summary',
        description:
          'Aggregate stats for a filter: net/gross P/L, win rate, profit factor, expectancy, payoff, streaks, drawdown, avg MFE/MAE/efficiency.',
        parameters: { type: 'object', properties: { ...FILTER_PROPS }, additionalProperties: false },
      },
      {
        name: 'get_analytics_breakdown',
        description:
          'Stats grouped by a dimension (symbol, dayOfWeek, hourOfDay, session, direction, durationBucket, account, strategyTag, emotionTag, month, week).',
        parameters: {
          type: 'object',
          properties: { dimension: { type: 'string', enum: [...BREAKDOWN_DIMENSIONS] }, ...FILTER_PROPS },
          required: ['dimension'],
          additionalProperties: false,
        },
      },
      {
        name: 'list_trades',
        description: 'List trades matching a filter, most recent first (capped).',
        parameters: {
          type: 'object',
          properties: { ...FILTER_PROPS, limit: { type: 'number', description: 'Max trades (default 30, max 100).' } },
          additionalProperties: false,
        },
      },
      {
        name: 'get_trade',
        description: 'Full detail for one trade by id: stats, executions, tags, notes.',
        parameters: {
          type: 'object',
          properties: { tradeId: { type: 'string' } },
          required: ['tradeId'],
          additionalProperties: false,
        },
      },
    ];
  }

  async execute(name: string, args: Args): Promise<unknown> {
    switch (name) {
      case 'list_accounts':
        return this.prisma.account.findMany({ select: { id: true, identifier: true }, orderBy: { identifier: 'asc' } });
      case 'get_analytics_summary': {
        const s = await this.analytics.summary(this.toQuery(args));
        return { stats: s.stats, currency: s.currency }; // drop equity/histogram arrays
      }
      case 'get_analytics_breakdown': {
        const b = await this.analytics.breakdown(this.dimension(args), this.toQuery(args));
        return {
          dimension: b.dimension,
          currency: b.currency,
          groups: b.groups.map((g) => ({
            label: g.label,
            netPnl: g.stats.netPnl,
            trades: g.stats.tradeCount,
            winRate: g.stats.winRate,
            profitFactor: g.stats.profitFactor,
            expectancy: g.stats.expectancy,
          })),
        };
      }
      case 'list_trades':
        return this.listTrades(args);
      case 'get_trade': {
        const id = str(args.tradeId);
        if (!id) return { error: 'tradeId is required' };
        const { marketData: _drop, markers: _drop2, ...rest } = await this.trades.detail(id);
        return rest; // omit chart bars/markers (large, not useful to the model)
      }
      default:
        return { error: `unknown tool: ${name}` };
    }
  }

  private toQuery(a: Args): AnalyticsQuery {
    return {
      accountIds: ids(a.accountIds),
      symbolRoot: str(a.symbolRoot),
      from: str(a.from),
      to: str(a.to),
      net: typeof a.net === 'boolean' ? a.net : undefined,
    };
  }

  private dimension(a: Args): BreakdownDimension {
    const d = String(a.dimension ?? '');
    return (BREAKDOWN_DIMENSIONS as readonly string[]).includes(d) ? (d as BreakdownDimension) : 'symbol';
  }

  private async listTrades(a: Args) {
    const limit = Math.min(Math.max(Number(a.limit) || 30, 1), 100);
    const query: TradesQuery = {
      accountIds: ids(a.accountIds),
      symbolRoot: str(a.symbolRoot),
      from: str(a.from),
      to: str(a.to),
      dateField: a.from || a.to ? 'closed' : undefined,
      sortBy: 'openedAtUtc',
      sortDir: 'desc',
    };
    const list = await this.trades.list(query);
    return list.slice(0, limit);
  }
}
