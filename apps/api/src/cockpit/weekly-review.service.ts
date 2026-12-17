import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  addDaysYmd,
  cockpitSessionBounds,
  cockpitSessionBoundsForDate,
  startOfWeekYmd,
  GOAL_OUTCOMES,
  type AnalyticsQuery,
  type GoalOutcome,
  type GroupStat,
  type StatBlock,
  type UpsertWeeklyReviewDto,
  type WeeklyMetricsDto,
  type WeeklyReviewDto,
  type WeeklySetupDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { CockpitService } from './cockpit.service';
import { AppException } from '../common/app-error';

/** The "no strategy tag" bucket key the analytics breakdown emits (mirrors analytics.service). */
const UNTAGGED_KEY = '__untagged__';

/** A week's session days plus its half-open [from, to) UTC window. */
interface WeekWindow {
  fromMs: number;
  toMs: number;
  /** The 7 session-day labels (YYYY-MM-DD) the week spans, in order. */
  days: string[];
}

/**
 * The weekly review ritual. Everything shown is COMPUTED on read —
 * this-week-vs-last-week deltas (reusing {@link AnalyticsService}), the daily goal-grade
 * tally (from each day's SessionReview), the best/worst setup, and the average daily
 * process score (reusing {@link CockpitService.executionScore}). Only the focus / grade /
 * notes / closed stamp are stored (in WeeklyReview). The AI weekly digest reuses this
 * same compute so it grounds on the exact figures the page shows.
 */
@Injectable()
export class WeeklyReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
    private readonly cockpit: CockpitService,
  ) {}

  /** The weekly review for the week containing `date` (or the current week when omitted). */
  async review(date?: string): Promise<WeeklyReviewDto> {
    const settings = await this.settings.get();
    const tz = settings.displayTimezone;
    const resetHour = settings.cockpit.sessionResetHour;
    const base = date ?? cockpitSessionBounds(Date.now(), tz, resetHour).tradingDate;
    const weekStart = startOfWeekYmd(base);
    const priorWeekStart = addDaysYmd(weekStart, -7);
    const win = this.weekWindow(weekStart, tz, resetHour);
    const priorWin = this.weekWindow(priorWeekStart, tz, resetHour);
    const query = (w: WeekWindow): AnalyticsQuery => ({
      from: new Date(w.fromMs).toISOString(),
      to: new Date(w.toMs).toISOString(),
      net: true,
    });

    const [thisSummary, lastSummary, breakdown, tally, thisExec, lastExec, weekTrades, stored, priorStored] =
      await Promise.all([
        this.analytics.summary(query(win)),
        this.analytics.summary(query(priorWin)),
        this.analytics.breakdown('strategyTag', query(win)),
        this.goalTally(win.days),
        this.avgExecutionScore(win.days),
        this.avgExecutionScore(priorWin.days),
        this.prisma.trade.findMany({
          where: { status: 'closed', closedAtUtc: { gte: new Date(win.fromMs), lt: new Date(win.toMs) } },
          select: { closedAtUtc: true },
        }),
        this.prisma.weeklyReview.findUnique({ where: { weekStart } }),
        this.prisma.weeklyReview.findUnique({ where: { weekStart: priorWeekStart }, select: { focus: true } }),
      ]);

    // Distinct session days that had ≥1 closed trade — bucket each close into its session day.
    const tradingDays = new Set(
      weekTrades.map((t) => cockpitSessionBounds(t.closedAtUtc!.getTime(), tz, resetHour).tradingDate),
    ).size;
    const { best, worst } = this.pickSetups(breakdown.groups);

    return {
      weekStart,
      fromUtc: new Date(win.fromMs).toISOString(),
      toUtc: new Date(win.toMs).toISOString(),
      currency: thisSummary.currency ?? lastSummary.currency ?? null,
      thisWeek: this.toMetrics(thisSummary.stats, thisExec),
      lastWeek: this.toMetrics(lastSummary.stats, lastExec),
      tradingDays,
      goalTally: tally,
      bestSetup: best,
      worstSetup: worst,
      priorFocus: priorStored?.focus ?? null,
      focus: stored?.focus ?? null,
      focusGrade: (stored?.focusGrade as GoalOutcome | null) ?? null,
      notes: stored?.notes ?? null,
      closedAt: stored?.closedAt ? stored.closedAt.toISOString() : null,
    };
  }

  /**
   * Partial create/update of the stored weekly fields (focus / focusGrade / notes). Same
   * semantics as the session-review upsert; `week` is normalized to its week-start key.
   */
  async upsert(week: string, dto: UpsertWeeklyReviewDto): Promise<WeeklyReviewDto> {
    const weekStart = startOfWeekYmd(week);
    const clean = (s: string | null | undefined): string | null => {
      const t = (s ?? '').trim();
      return t === '' ? null : t;
    };
    const data: Prisma.WeeklyReviewUncheckedCreateInput | Prisma.WeeklyReviewUpdateInput = { weekStart };
    if (dto.focus !== undefined) data.focus = clean(dto.focus);
    if (dto.focusGrade !== undefined) {
      if (dto.focusGrade != null && !GOAL_OUTCOMES.includes(dto.focusGrade)) {
        throw AppException.of('error.validation', { field: 'focusGrade' }, 422);
      }
      data.focusGrade = dto.focusGrade ?? null;
    }
    if (dto.notes !== undefined) data.notes = clean(dto.notes);
    await this.prisma.weeklyReview.upsert({
      where: { weekStart },
      create: data as Prisma.WeeklyReviewUncheckedCreateInput,
      update: data,
    });
    return this.review(weekStart);
  }

  /** Close (or reopen) the week — the deliberate weekly sign-off. */
  async setClosed(week: string, closed: boolean): Promise<WeeklyReviewDto> {
    const weekStart = startOfWeekYmd(week);
    const closedAt = closed ? new Date() : null;
    await this.prisma.weeklyReview.upsert({
      where: { weekStart },
      create: { weekStart, closedAt },
      update: { closedAt },
    });
    return this.review(weekStart);
  }

  // --- internals -------------------------------------------------------------

  /** The [day0.from, day6.to) window + the 7 session-day labels for a week-start date. */
  private weekWindow(weekStart: string, tz: string, resetHour: number): WeekWindow {
    const days = Array.from({ length: 7 }, (_, i) => addDaysYmd(weekStart, i));
    const first = cockpitSessionBoundsForDate(days[0]!, tz, resetHour);
    const last = cockpitSessionBoundsForDate(days[6]!, tz, resetHour);
    return { fromMs: first.fromMs, toMs: last.toMs, days };
  }

  private toMetrics(stats: StatBlock, avgExecutionScore: number | null): WeeklyMetricsDto {
    return {
      netPnl: stats.netPnl,
      tradeCount: stats.tradeCount,
      winRate: stats.winRate,
      profitFactor: stats.profitFactor,
      expectancy: stats.expectancy,
      avgExecutionScore,
    };
  }

  /** Mean of the week's daily process scores (days without a score are skipped). */
  private async avgExecutionScore(days: string[]): Promise<number | null> {
    const scores = (await Promise.all(days.map((d) => this.cockpit.executionScore(d))))
      .filter((s): s is NonNullable<typeof s> => s != null)
      .map((s) => s.score);
    return scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  }

  /** Tally how the week's daily focus grades landed, from each day's SessionReview.goalMet. */
  private async goalTally(days: string[]): Promise<{ met: number; partial: number; missed: number }> {
    const reviews = await this.prisma.sessionReview.findMany({
      where: { tradingDate: { in: days } },
      select: { goalMet: true },
    });
    const tally = { met: 0, partial: 0, missed: 0 };
    for (const r of reviews) {
      const g = r.goalMet as GoalOutcome | null;
      if (g && GOAL_OUTCOMES.includes(g)) tally[g] += 1;
    }
    return tally;
  }

  /** Best/worst strategy-tag setup by expectancy (untagged excluded; worst null when <2). */
  private pickSetups(groups: GroupStat[]): { best: WeeklySetupDto | null; worst: WeeklySetupDto | null } {
    const tagged = groups.filter((g) => g.key !== UNTAGGED_KEY && g.stats.tradeCount > 0);
    if (tagged.length === 0) return { best: null, worst: null };
    const sorted = [...tagged].sort((a, b) => b.stats.expectancy - a.stats.expectancy);
    const toSetup = (g: GroupStat): WeeklySetupDto => ({
      label: g.label,
      netPnl: g.stats.netPnl,
      expectancy: g.stats.expectancy,
      tradeCount: g.stats.tradeCount,
    });
    return {
      best: toSetup(sorted[0]!),
      worst: sorted.length > 1 ? toSetup(sorted[sorted.length - 1]!) : null,
    };
  }
}
