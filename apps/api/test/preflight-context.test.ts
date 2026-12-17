import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { StatBlock } from '@trading-journal/shared';
import { AiContextService } from '../src/ai/context/ai-context.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { TradesService } from '../src/trades/trades.service';
import type { CalendarService } from '../src/calendar/calendar.service';
import type { AnalyticsService } from '../src/analytics/analytics.service';
import type { AnnotationsService } from '../src/annotations/annotations.service';
import type { ReadinessService } from '../src/readiness/readiness.service';
import type { WeeklyReviewService } from '../src/cockpit/weekly-review.service';
import type { CockpitService } from '../src/cockpit/cockpit.service';
import type { LeaksService } from '../src/leaks/leaks.service';

/**
 * Unit tests for the PRE-MARKET BRIEFING context (`buildPreflight`). The briefing's whole
 * problem was that it led with 30-day aggregates that barely move day to day, so what is
 * under test here is the freshness ordering: the last session actually traded, the trader's
 * own words quoted verbatim, and the guard rails (no invented reflection, no repeated
 * briefing). Every collaborator is mocked — only the assembled text is the subject.
 */

const TZ = 'America/New_York';
const DATE = '2026-09-04';

/** A zeroed StatBlock; tests override only the fields they assert on. */
function statBlock(over: Partial<StatBlock> = {}): StatBlock {
  return {
    netPnl: 0, grossPnl: 0, tradeCount: 0, wins: 0, losses: 0, scratches: 0, winRate: 0,
    grossProfit: 0, grossLoss: 0, profitFactor: null, largestWin: 0, largestLoss: 0,
    avgWin: 0, avgLoss: 0, payoffRatio: null, expectancy: 0, maxRunUp: 0, maxRunDown: 0,
    totalVolume: 0, totalCommission: 0, totalFees: 0, avgDurationSec: null,
    avgMfeUsd: null, avgMaeUsd: null, avgMfeEfficiency: null, avgGiveBackUsd: null,
    avgHeatRatio: null, bestExitUpliftUsd: null, rCount: 0, rCoverage: null, avgR: null,
    avgWinR: null, avgLossR: null, maxWinStreak: 0, maxLossStreak: 0,
    winnerHoldMedianSec: null, loserHoldMedianSec: null, dispositionRatio: null,
    ...over,
  };
}

/** A closed trade as `buildPreflight` selects it, closing inside `ymd`'s New York session. */
const tradeOn = (ymd: string, netPnl: number) => ({
  closedAtUtc: new Date(`${ymd}T18:00:00Z`),
  netPnl: new Prisma.Decimal(netPnl),
  grossPnl: new Prisma.Decimal(netPnl),
});

interface Opts {
  trades?: { closedAtUtc: Date; netPnl: Prisma.Decimal; grossPnl: Prisma.Decimal }[];
  reviews?: Record<string, unknown>[];
  analyses?: { scopeKey: string; content: string | null }[];
  alerts?: { type: string; _count: { type: number } }[];
  execScore?: { score: number; grade: string; components: [] } | null;
  summaryStats?: StatBlock;
  groups?: { label: string; stats: StatBlock }[];
}

function makeService(opts: Opts = {}) {
  const reviews = opts.reviews ?? [];
  const prisma = {
    sessionReview: {
      // The legacy "most recent carry-forward from any prior day" lookup.
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => reviews),
    },
    weeklyReview: { findUnique: vi.fn(async () => null) },
    ifThenPlan: { findMany: vi.fn(async () => []) },
    cockpitAlert: { groupBy: vi.fn(async () => opts.alerts ?? []) },
    econEvent: { findMany: vi.fn(async () => []) },
    trade: { findMany: vi.fn(async () => opts.trades ?? []) },
    aiAnalysis: { findMany: vi.fn(async () => opts.analyses ?? []) },
  } as unknown as PrismaService;

  const calendar = {
    day: vi.fn(async () => ({ timeZone: TZ, stats: { currency: 'USD' }, plan: null })),
  } as unknown as CalendarService;
  const analytics = {
    summary: vi.fn(async () => ({ stats: opts.summaryStats ?? statBlock() })),
    breakdown: vi.fn(async () => ({ groups: opts.groups ?? [] })),
  } as unknown as AnalyticsService;
  const cockpit = {
    executionScore: vi.fn(async () => opts.execScore ?? null),
  } as unknown as CockpitService;
  const leaks = { list: vi.fn(async () => []) } as unknown as LeaksService;

  const service = new AiContextService(
    prisma,
    {} as AppConfigService,
    {} as TradesService,
    calendar,
    analytics,
    {} as AnnotationsService,
    {} as ReadinessService,
    {} as WeeklyReviewService,
    cockpit,
    leaks,
  );
  return { service, prisma, cockpit };
}

const build = async (opts: Opts = {}): Promise<string> => {
  const { service } = makeService(opts);
  const ctx = await service.build('preflight', { scopeKey: DATE, query: { accountIds: [] }, accountIds: [] });
  return ctx.text;
};

describe('buildPreflight — the last session is the lede', () => {
  it('resolves the last session to the most recent day TRADED, not date - 1', async () => {
    // Nothing on 09-03 or 09-02; the last real session is 08-28, a week back.
    const text = await build({ trades: [tradeOn('2026-08-28', -500), tradeOn('2026-08-27', 120)] });
    // The weekday is spelled out: given a bare date a model guesses it, and guesses wrong.
    expect(text).toContain('LAST SESSION Friday 2026-08-28 (7 calendar days ago)');
    expect(text).not.toContain('LAST SESSION Thursday 2026-09-03');
  });

  it('quotes the trader own review verbatim', async () => {
    const text = await build({
      trades: [tradeOn('2026-09-03', -8849.74)],
      reviews: [
        {
          tradingDate: '2026-09-03',
          grade: 'F',
          goalMet: 'missed',
          premortemHit: 'missed',
          goalNote: 'I averaged down on losers and lost 2 accounts.',
          toImprove: 'I have got to stop averaging down those losers.',
          worstTradeNote: 'I did not want to take a few hundred dollar loss.',
          carryForward: 'Focused. No FOMO.',
          wentWell: null,
          followedPlan: null,
        },
      ],
    });
    expect(text).toContain('I averaged down on losers and lost 2 accounts.');
    expect(text).toContain('I have got to stop averaging down those losers.');
    expect(text).toContain('I did not want to take a few hundred dollar loss.');
    expect(text).toContain('self-graded F');
    expect(text).toContain("the day's focus was MISSED");
    // A missed premortem is the sharpest coaching hook there is — spell it out, don't code it.
    expect(text).toContain('the failure they predicted in their premortem is exactly what happened');
  });

  it('says plainly that no review exists rather than leaving silence to be filled', async () => {
    const text = await build({ trades: [tradeOn('2026-09-03', -500)] });
    expect(text).toContain('No self-review was logged for that session');
    expect(text).toContain('do NOT invent a reflection');
  });

  it('carries the process score and the session tilt alerts', async () => {
    const text = await build({
      trades: [tradeOn('2026-09-03', -500)],
      execScore: { score: 34, grade: 'F', components: [] },
      alerts: [
        { type: 'revenge', _count: { type: 4 } },
        { type: 'daily_stop', _count: { type: 1 } },
      ],
    });
    expect(text).toContain('Process (execution) score: 34/100, grade F.');
    expect(text).toContain('revenge ×4, daily_stop ×1');
  });

  it('handles a trader who has not traded in the window', async () => {
    const text = await build();
    expect(text).toContain('has not traded recently');
    expect(text).not.toContain('LAST SESSION');
  });
});

describe('buildPreflight — the recent-sessions trend', () => {
  it('lists the last five sessions newest first and counts the losing streak', async () => {
    const text = await build({
      trades: [
        tradeOn('2026-09-03', -500),
        tradeOn('2026-09-02', -200),
        tradeOn('2026-09-01', 300),
        tradeOn('2026-08-31', 150),
        tradeOn('2026-08-28', 90),
        tradeOn('2026-08-27', 60),
      ],
    });
    const block = text.slice(text.indexOf('LAST 5 SESSIONS'));
    const days = [...block.matchAll(/^ {2}(2026-\d\d-\d\d) \(/gm)].map((m) => m[1]);
    expect(days).toEqual(['2026-09-03', '2026-09-02', '2026-09-01', '2026-08-31', '2026-08-28']);
    // 08-27 is the sixth session — outside the block.
    expect(days).not.toContain('2026-08-27');
    expect(block).toContain('2026-09-03 (Thursday):');
    expect(text).toContain('Losing sessions in a row, right now: 2.');
  });

  it('omits the streak line when the last session was green', async () => {
    const text = await build({ trades: [tradeOn('2026-09-03', 400), tradeOn('2026-09-02', -200)] });
    expect(text).not.toContain('Losing sessions in a row');
  });
});

describe('buildPreflight — repetition guard and background framing', () => {
  it('quotes recent briefings, newest per day only, skipping blank ones', async () => {
    const text = await build({
      analyses: [
        { scopeKey: '2026-09-03', content: 'newest for 09-03' },
        { scopeKey: '2026-09-03', content: 'older for 09-03' },
        { scopeKey: '2026-09-02', content: '   ' },
        { scopeKey: '2026-09-01', content: null },
        { scopeKey: '2026-08-31', content: 'the 08-31 note' },
      ],
    });
    expect(text).toContain('newest for 09-03');
    expect(text).not.toContain('older for 09-03');
    // A blank body was a failed generation, not advice the coach actually gave.
    expect(text).not.toContain('2026-09-02:');
    expect(text).not.toContain('2026-09-01:');
    expect(text).toContain('the 08-31 note');
    expect(text).toContain('do NOT repeat these');
  });

  it('marks the 30-day aggregates as background and keeps only each breakdown extremes', async () => {
    const text = await build({
      summaryStats: statBlock({ tradeCount: 780, netPnl: 8762.05 }),
      groups: [
        { label: 'long', stats: statBlock({ netPnl: 22025.56, tradeCount: 447 }) },
        { label: 'flat', stats: statBlock({ netPnl: 10, tradeCount: 2 }) },
        { label: 'short', stats: statBlock({ netPnl: -13263.51, tradeCount: 333 }) },
      ],
    });
    expect(text).toContain('Do NOT restate them');
    expect(text).toMatch(/BY direction — best: long .*\| {2}worst: short .*\(3 groups total\)/);
    // The middle group is noise in a 110-word note.
    expect(text).not.toContain('flat');
  });

  it('orders the blocks freshest-first: last session before today before background', async () => {
    const text = await build({ trades: [tradeOn('2026-09-03', -500)] });
    expect(text.indexOf('SINCE YOU LAST TRADED')).toBeLessThan(text.indexOf('=== TODAY ==='));
    expect(text.indexOf('=== TODAY ===')).toBeLessThan(text.indexOf('=== BACKGROUND'));
  });
});
