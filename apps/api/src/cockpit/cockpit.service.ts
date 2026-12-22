import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { Prisma } from '@prisma/client';
import {
  cockpitSessionBounds,
  cockpitSessionBoundsForDate,
  computeCalendarDay,
  startOfWeekYmd,
  DAY_PERIODS,
  type CockpitAccountStateDto,
  type CockpitAlertDto,
  type CockpitAlertType,
  type CockpitAlertSeverity,
  type CockpitSessionDto,
  type CockpitTradeDto,
  type CooldownReason,
  type DayNoteDto,
  type DayPlanDto,
  type DayPeriod,
  type EnforcementAccountDto,
  type EnforcementConfigDto,
  type ExecutionScoreDto,
  type GoalOutcome,
  type ManualCooldownDto,
  type PreviousWorstTradeDto,
  type ReadinessCheckDto,
  type SessionGrade,
  type SessionReviewDto,
  type SettingsDto,
  type TagDto,
  type TradeDirection,
  type TradeScreenshotDto,
  type TranslatableMessage,
  type UpsertDayPlanDto,
  type UpsertSessionReviewDto,
  GOAL_OUTCOMES,
  SESSION_GRADES,
  type TradeConfidence,
} from '@trading-journal/shared';
import type {
  CockpitAlert,
  CockpitCooldown,
  DayNote,
  DayPlan,
  SessionReview,
  Tag,
  TradeNote,
  TradeScreenshot,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { EventsService } from '../events/events.service';
import { AppException } from '../common/app-error';
import { buildAccountDayStates } from '../common/account-day-state';
import { decToNum, decToNumReq } from '../common/decimal';
import {
  evaluateTiltRules,
  loudestAlertType,
  resolveActiveCooldown,
  type TiltConfig,
  type TiltTrade,
} from './tilt-engine';
import {
  computeExecutionScore,
  type ExecutionScoreConfig,
  type ExecutionScoreInput,
  type ExecutionScoreTrade,
} from './execution-score';
import { ifThenResponseMap, ifThenToDto } from './if-then.service';
import { ExceptionService } from './exception.service';

/** Round money to whole cents, killing float-summation noise. */
function r2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** A day-plan bias reduced to a directional side for scoring, or null (neutral/free text). */
function directionalBias(bias: string | null | undefined): 'long' | 'short' | null {
  const b = bias?.trim().toLowerCase();
  return b === 'long' || b === 'short' ? b : null;
}

/** The minimal trade shape the lockout computation reads (a FeedTrade or a lean select). */
interface LockoutTrade {
  accountId: string;
  closedAtUtc: Date | null;
  netPnl: Prisma.Decimal | null;
  grossPnl: Prisma.Decimal | null;
}

/**
 * The instant each account first crossed its daily stop this session — cumulative realized
 * P/L (net-when-available) over its closes in time order. Entries opened after this moment
 * are violations. Accounts without a positive stop never lock out (absent from the map).
 * Shared by the live session feed and the on-demand execution score so both agree.
 */
function lockoutMomentByAccount(
  closed: readonly LockoutTrade[],
  stopByAccount: Map<string, number | null>,
): Map<string, number> {
  const byAccount = new Map<string, LockoutTrade[]>();
  for (const t of closed) {
    const list = byAccount.get(t.accountId);
    if (list) list.push(t);
    else byAccount.set(t.accountId, [t]);
  }
  const out = new Map<string, number>();
  for (const [accountId, list] of byAccount) {
    const stop = stopByAccount.get(accountId);
    if (stop == null || stop <= 0) continue;
    const ordered = [...list].sort((a, b) => (a.closedAtUtc?.getTime() ?? 0) - (b.closedAtUtc?.getTime() ?? 0));
    let cum = 0;
    for (const t of ordered) {
      cum += realizedPnl(t.netPnl, t.grossPnl);
      if (cum <= -stop) {
        out.set(accountId, t.closedAtUtc?.getTime() ?? 0);
        break;
      }
    }
  }
  return out;
}

/** A trade's realized P/L: net when commission data is present, else gross. */
function realizedPnl(netPnl: Prisma.Decimal | null, grossPnl: Prisma.Decimal | null): number {
  return decToNum(netPnl) ?? decToNum(grossPnl) ?? 0;
}

/**
 * The trade account name SierraChart itself uses, given a journal identifier.
 *
 * Simulated fills are ingested under `"<account> (sim)"` (see the SierraChart
 * trade-activity tailer) so a sim session doesn't merge into the live account of
 * the same name. That suffix is a journal-side namespace only — SierraChart's
 * account is plain `Sim1`. Anything addressing SierraChart by name (the enforcer
 * study's position lookup and its flatten call) must strip it.
 */
function sierraChartAccountId(identifier: string): string {
  return identifier.replace(/\s*\(sim\)$/i, '');
}

/**
 * Merge two enforcement rows that resolve to the same SierraChart account, taking
 * the tighter of each limit. `null` means "no limit", so it always loses to a
 * number.
 */
function strictestOf(a: EnforcementAccountDto, b: EnforcementAccountDto): EnforcementAccountDto {
  const tighter = (x: number | null, y: number | null): number | null =>
    x == null ? y : y == null ? x : Math.min(x, y);
  return {
    identifier: a.identifier,
    dailyMaxLossUsd: tighter(a.dailyMaxLossUsd, b.dailyMaxLossUsd),
    maxOpenPositionRiskUsd: tighter(a.maxOpenPositionRiskUsd, b.maxOpenPositionRiskUsd),
    maxContracts: tighter(a.maxContracts, b.maxContracts),
    lockedOut: a.lockedOut || b.lockedOut,
    muted: a.muted && b.muted,
  };
}

function toTagDto(tag: Tag): TagDto {
  return {
    id: tag.id,
    type: tag.type,
    name: tag.name,
    color: tag.color,
    valence: tag.valence,
    sortOrder: tag.sortOrder,
  };
}

function toShotDto(s: TradeScreenshot): TradeScreenshotDto {
  return {
    id: s.id,
    originalName: s.originalName,
    mimeType: s.mimeType,
    sizeBytes: s.sizeBytes,
    caption: s.caption,
    createdAt: s.createdAt.toISOString(),
  };
}

function toDayNoteDto(n: DayNote): DayNoteDto {
  return { id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), updatedAt: n.updatedAt.toISOString() };
}

function toManualCooldownDto(c: CockpitCooldown): ManualCooldownDto {
  return {
    startedAtUtc: c.startedAtUtc.toISOString(),
    endsAtUtc: c.endsAtUtc.toISOString(),
    seconds: c.seconds,
    // No attributed alert ⇒ nothing was firing when Start was pressed: a deliberate break.
    reason: c.reasonAlertType ?? 'manual_break',
  };
}

function toSessionReviewDto(r: SessionReview): SessionReviewDto {
  return {
    tradingDate: r.tradingDate,
    reflection: r.reflection,
    wentWell: r.wentWell,
    toImprove: r.toImprove,
    followedPlan: r.followedPlan,
    grade: (r.grade as SessionGrade | null) ?? null,
    goalMet: (r.goalMet as GoalOutcome | null) ?? null,
    goalNote: r.goalNote,
    premortemHit: (r.premortemHit as GoalOutcome | null) ?? null,
    carryForward: r.carryForward,
    bestTradeId: r.bestTradeId,
    worstTradeId: r.worstTradeId,
    worstTradeNote: r.worstTradeNote,
    closedAt: r.closedAt ? r.closedAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/**
 * Row shape of the "worst trade of the last closed session" lookup in {@link
 * CockpitService.getSession} — kept next to the query it mirrors so the two stay in step.
 */
type PrevWorstRow = {
  tradingDate: string;
  worstTradeNote: string | null;
  worstTrade: {
    id: string;
    contractSymbol: string;
    direction: string;
    closedAtUtc: Date | null;
    netPnl: Prisma.Decimal | null;
    grossPnl: Prisma.Decimal | null;
    rMultiple: Prisma.Decimal | null;
    instrument: { symbolRoot: string; currency: string };
    notes: TradeNote[];
  } | null;
};

/**
 * Shape the previous session's worst trade for the pre-flight replay. The trade may be
 * gone (deleted ⇒ the FK was set null) while the lesson survives, so `trade` is
 * independently nullable; the row itself is only selected when at least one of the two exists.
 */
function toPreviousWorstTradeDto(row: PrevWorstRow | null): PreviousWorstTradeDto | null {
  if (!row) return null;
  const t = row.worstTrade;
  return {
    tradingDate: row.tradingDate,
    note: row.worstTradeNote,
    trade: t
      ? {
          id: t.id,
          contractSymbol: t.contractSymbol,
          symbolRoot: t.instrument.symbolRoot,
          direction: t.direction as TradeDirection,
          closedAtUtc: t.closedAtUtc ? t.closedAtUtc.toISOString() : null,
          netPnl: decToNum(t.netPnl),
          grossPnl: decToNum(t.grossPnl),
          rMultiple: decToNum(t.rMultiple),
          currency: t.instrument.currency,
        }
      : null,
    tradeNotes: (t?.notes ?? []).map((n) => ({
      id: n.id,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
    })),
  };
}

function toDayPlanDto(p: DayPlan): DayPlanDto {
  return {
    tradingDate: p.tradingDate,
    bias: p.bias,
    maxTrades: p.maxTrades,
    focusNotes: p.focusNotes,
    intention: p.intention,
    premortem: p.premortem,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/** Trade row shape pulled for the feed (with account, instrument, tags joined). */
type FeedTrade = Prisma.TradeGetPayload<{
  include: {
    instrument: { select: { currency: true; symbolRoot: true } };
    account: { select: { identifier: true } };
    tags: { include: { tag: true } };
    screenshots: true;
    _count: { select: { notes: true } };
  };
}>;

const FEED_INCLUDE = {
  instrument: { select: { currency: true, symbolRoot: true } },
  account: { select: { identifier: true } },
  tags: { include: { tag: true } },
  // Screenshots render as inline thumbnails in the feed row; note count is a lightweight indicator.
  screenshots: { orderBy: { createdAt: 'asc' } },
  _count: { select: { notes: true } },
} as const;

function toTradeDto(t: FeedTrade, violation: boolean): CockpitTradeDto {
  return {
    id: t.id,
    accountId: t.accountId,
    accountIdentifier: t.account.identifier,
    decisionId: t.decisionId,
    contractSymbol: t.contractSymbol,
    symbolRoot: t.instrument.symbolRoot,
    direction: t.direction,
    status: t.status,
    openedAtUtc: t.openedAtUtc.toISOString(),
    closedAtUtc: t.closedAtUtc ? t.closedAtUtc.toISOString() : null,
    qtyTotal: t.qtyTotal,
    openQty: t.openQty,
    netPnl: decToNum(t.netPnl),
    grossPnl: decToNum(t.grossPnl),
    rMultiple: decToNum(t.rMultiple),
    riskSource: t.riskSource,
    mfeUsd: decToNum(t.mfeUsd),
    maeUsd: decToNum(t.maeUsd),
    mfeEfficiency: decToNum(t.mfeEfficiency),
    postExitMfeUsd: decToNum(t.postExitMfeUsd),
    postExitMaeUsd: decToNum(t.postExitMaeUsd),
    postExitStoppedOut: t.postExitStoppedOut,
    hasCommissionData: t.hasCommissionData,
    currency: t.instrument.currency,
    reviewed: t.reviewedAt != null,
    planning: t.planning,
    confidence: t.confidence as TradeConfidence | null,
    violation,
    tags: t.tags
      .map((tt) => toTagDto(tt.tag))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
    screenshots: t.screenshots.map(toShotDto),
    noteCount: t._count.notes,
  };
}

type AlertRow = CockpitAlert & {
  account: { identifier: string } | null;
  trade: { decisionId: string | null } | null;
};

function toAlertDto(a: AlertRow, ifThenResponse: string | null): CockpitAlertDto {
  return {
    id: a.id,
    tradingDate: a.tradingDate,
    accountId: a.accountId,
    accountIdentifier: a.account?.identifier ?? null,
    type: a.type as CockpitAlertType,
    severity: a.severity as CockpitAlertSeverity,
    message: a.message as unknown as TranslatableMessage,
    tradeId: a.tradeId,
    decisionId: a.trade?.decisionId ?? null,
    createdAt: a.createdAt.toISOString(),
    acknowledgedAt: a.acknowledgedAt ? a.acknowledgedAt.toISOString() : null,
    ifThenResponse,
  };
}

@Injectable()
export class CockpitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly events: EventsService,
    private readonly exceptions: ExceptionService,
  ) {}

  /**
   * Fires whenever something that changes the SierraChart enforcement config
   * happens (manual cooldown start/stop, and any other mutation that wants an
   * immediate push). The enforcement WebSocket gateway subscribes and broadcasts
   * a fresh {@link enforcementConfig} snapshot so a cooldown reaches SierraChart
   * in ~one network hop rather than waiting for the next heartbeat.
   */
  private readonly enforcementChanged = new Subject<void>();

  get enforcementChanges$(): Observable<void> {
    return this.enforcementChanged.asObservable();
  }

  /** Signal the enforcement gateway to push a fresh config snapshot now. */
  emitEnforcementChanged(): void {
    this.enforcementChanged.next();
  }

  /**
   * The full live-session payload: the [reset, next-reset) window, the pre-flight
   * journal (plan/readiness/emotions), the trade feed (closed-in-window + live
   * opens), running stats, and per-account risk state. `date` selects a past
   * session by its start date; omitted ⇒ the session that contains now.
   */
  async session(date?: string): Promise<CockpitSessionDto> {
    const settings = await this.settings.get();
    const timeZone = settings.displayTimezone;
    const resetHour = settings.cockpit.sessionResetHour;
    const { tradingDate, fromMs, toMs } = date
      ? cockpitSessionBoundsForDate(date, timeZone, resetHour)
      : cockpitSessionBounds(Date.now(), timeZone, resetHour);

    // Pre-flight journal — plan, readiness checklist + done set, emotions — keyed by
    // the session date (reusing the per-day journal the Calendar view writes).
    const [
      planRow,
      readinessChecks,
      doneRows,
      emotionRows,
      noteRows,
      closed,
      open,
      accounts,
      alertRows,
      reviewRow,
      sessionTagRows,
      prevReview,
      prevWorstRow,
      cooldownRow,
      weekReviewRow,
      activeIfThens,
    ] = await Promise.all([
        this.prisma.dayPlan.findUnique({ where: { tradingDate } }),
        this.prisma.readinessCheck.findMany({ orderBy: { sortOrder: 'asc' } }),
        this.prisma.dayReadinessCheck.findMany({ where: { tradingDate }, select: { checkId: true } }),
        this.prisma.dayEmotion.findMany({ where: { tradingDate }, include: { tag: true } }),
        // Day notes (newest first; the card reverses to read top-to-bottom), like the Calendar view.
        this.prisma.dayNote.findMany({ where: { tradingDate }, orderBy: { createdAt: 'desc' } }),
        this.prisma.trade.findMany({
          where: { status: 'closed', closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) } },
          include: FEED_INCLUDE,
          orderBy: { closedAtUtc: 'desc' },
        }),
        // Currently-open positions are live regardless of when they opened — always shown.
        this.prisma.trade.findMany({
          where: { status: 'open' },
          include: FEED_INCLUDE,
          orderBy: { openedAtUtc: 'desc' },
        }),
        this.prisma.account.findMany({
          select: { id: true, identifier: true, dailyMaxLossUsd: true, cockpitAlertsMuted: true },
        }),
        this.prisma.cockpitAlert.findMany({
          where: { tradingDate },
          include: {
            account: { select: { identifier: true } },
            trade: { select: { decisionId: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
        this.prisma.sessionReview.findUnique({ where: { tradingDate } }),
        this.prisma.sessionTag.findMany({ where: { tradingDate }, include: { tag: true } }),
        // The latest earlier CLOSED review with a carry-forward — surfaced in pre-flight
        // as "carry-over from last session" (lexicographic order works for YYYY-MM-DD).
        this.prisma.sessionReview.findFirst({
          where: { tradingDate: { lt: tradingDate }, closedAt: { not: null }, carryForward: { not: null } },
          orderBy: { tradingDate: 'desc' },
          select: { carryForward: true },
        }),
        // The latest earlier CLOSED review that named a worst trade (or wrote the lesson
        // without one) — replayed as a pre-flight step. Same "most recent closed session"
        // rule as the carry-forward above, and the trade's OWN notes ride along so the
        // in-the-moment record is read back next to the after-the-fact lesson.
        this.prisma.sessionReview.findFirst({
          where: {
            tradingDate: { lt: tradingDate },
            closedAt: { not: null },
            OR: [{ worstTradeId: { not: null } }, { worstTradeNote: { not: null } }],
          },
          orderBy: { tradingDate: 'desc' },
          select: {
            tradingDate: true,
            worstTradeNote: true,
            worstTrade: {
              select: {
                id: true,
                contractSymbol: true,
                direction: true,
                closedAtUtc: true,
                netPnl: true,
                grossPnl: true,
                rMultiple: true,
                instrument: { select: { symbolRoot: true, currency: true } },
                notes: { orderBy: { createdAt: 'desc' } },
              },
            },
          },
        }),
        this.prisma.cockpitCooldown.findUnique({ where: { id: 'active' } }),
        // This session's WEEKLY focus (if the week was reviewed) — pre-flight offers it
        // as a "use as intention" hint, so the week's one focus pre-populates each day.
        this.prisma.weeklyReview.findUnique({
          where: { weekStart: startOfWeekYmd(tradingDate) },
          select: { focus: true },
        }),
        // Active implementation intentions — rehearsed in pre-flight and fired into matching
        // alerts. Newest-updated first so responseMap picks the latest per trigger.
        this.prisma.ifThenPlan.findMany({ where: { active: true }, orderBy: { updatedAt: 'desc' } }),
      ]);
    const ifThenByTrigger = ifThenResponseMap(activeIfThens);

    // Effective daily stop per account (override ?? global default), for lockout/violation.
    const defaultStop = settings.cockpit.defaultDailyMaxLossUsd;
    const stopByAccount = new Map<string, number | null>(
      accounts.map((a) => [a.id, decToNum(a.dailyMaxLossUsd) ?? defaultStop]),
    );

    // Entries opened after an account crossed its daily stop this session are violations.
    const lockoutMsByAccount = lockoutMomentByAccount(closed, stopByAccount);
    const isViolation = (t: FeedTrade): boolean => {
      const lm = lockoutMsByAccount.get(t.accountId);
      return lm != null && t.openedAtUtc.getTime() > lm;
    };

    // Running stats over the session's closed trades (reuses the calendar-day block).
    const { stats } = computeCalendarDay(
      closed.map((t) => ({
        pnl: realizedPnl(t.netPnl, t.grossPnl),
        grossPnl: decToNum(t.grossPnl) ?? 0,
        qty: t.qtyTotal,
        commission: decToNumReq(t.totalCommission),
        fees: decToNumReq(t.totalFees),
        closedAtSec: Math.floor((t.closedAtUtc ?? t.openedAtUtc).getTime() / 1000),
        mfeUsd: decToNum(t.mfeUsd),
        maeUsd: decToNum(t.maeUsd),
        postExitMfeUsd: decToNum(t.postExitMfeUsd),
        rMultiple: decToNum(t.rMultiple),
        riskEstimated: t.riskSource === 'estimated',
      })),
    );
    const currency = closed[0]?.instrument.currency ?? open[0]?.instrument.currency ?? null;

    // Per-account risk state for accounts active this session (traded or live). The shared
    // builder (worst account first) also supplies the day's P/L peak incl. open position;
    // the live-only flags are layered on here.
    const openByAcct = new Map<string, number>();
    for (const t of open) openByAcct.set(t.accountId, (openByAcct.get(t.accountId) ?? 0) + 1);
    const mutedByAcct = new Map(accounts.map((a) => [a.id, a.cockpitAlertsMuted]));
    const accountState: CockpitAccountStateDto[] = buildAccountDayStates(
      accounts,
      closed,
      stopByAccount,
      // An account holding a live position belongs on the rail even before its first close.
      new Set(openByAcct.keys()),
    ).map((a) => ({
      ...a,
      muted: mutedByAcct.get(a.accountId) ?? false,
      openPositions: openByAcct.get(a.accountId) ?? 0,
    }));

    // Feed: live opens first (most current), then the session's closes newest-first.
    const trades: CockpitTradeDto[] = [
      ...open.map((t) => toTradeDto(t, isViolation(t))),
      ...closed.map((t) => toTradeDto(t, isViolation(t))),
    ];

    // Objective process score over the CLOSED trades — computed from data already
    // fetched above (no extra queries), via the same builder the on-demand
    // executionScore(date) uses so the two never diverge.
    const executionScore = computeExecutionScore(
      this.executionInput(closed, alertRows, planRow, stopByAccount, lockoutMsByAccount, settings),
    );

    // A historically-frequent tilt pattern the trader AVOIDED today despite the setup — the
    // close wizard asks what they did instead (solution-focused journaling). Only worth the
    // extra queries once the session has closed trades.
    const exceptionPrompt =
      closed.length > 0
        ? await this.exceptions.detect(tradingDate, {
            lossCount: closed.filter((t) => realizedPnl(t.netPnl, t.grossPnl) < 0).length,
            tradeCount: closed.length,
            maxTrades: planRow?.maxTrades ?? null,
            firedTypes: new Set(alertRows.map((a) => a.type as CockpitAlertType)),
          })
        : null;

    const emotions = DAY_PERIODS.reduce(
      (acc, p) => ({ ...acc, [p]: [] as TagDto[] }),
      {} as Record<DayPeriod, TagDto[]>,
    );
    for (const r of emotionRows) emotions[r.period as DayPeriod].push(toTagDto(r.tag));
    for (const p of DAY_PERIODS) emotions[p].sort((a, b) => a.name.localeCompare(b.name));

    const readiness: ReadinessCheckDto[] = readinessChecks.map((c) => ({
      id: c.id,
      label: c.label,
      sortOrder: c.sortOrder,
    }));

    return {
      tradingDate,
      timeZone,
      fromUtc: new Date(fromMs).toISOString(),
      toUtc: new Date(toMs).toISOString(),
      resetHour,
      plan: planRow ? toDayPlanDto(planRow) : null,
      readinessChecks: readiness,
      readinessDone: doneRows.map((r) => r.checkId),
      emotions,
      notes: noteRows.map(toDayNoteDto),
      trades,
      stats: { ...stats, currency },
      accounts: accountState,
      alerts: alertRows.map((a) => toAlertDto(a, ifThenByTrigger.get(a.type as CockpitAlertType) ?? null)),
      cooldownSec: settings.cockpit.cooldownSec,
      cooldownMinTrades: settings.cockpit.cooldownMinTrades,
      cooldownResetBreakMin: settings.cockpit.cooldownResetBreakMin,
      middayCheckTime: settings.cockpit.middayCheckTime,
      currency,
      // Only a still-running timer is surfaced — an expired row is dead weight the
      // next start will overwrite.
      manualCooldown:
        cooldownRow && cooldownRow.endsAtUtc.getTime() > Date.now() ? toManualCooldownDto(cooldownRow) : null,
      review: reviewRow ? toSessionReviewDto(reviewRow) : null,
      sessionTags: sessionTagRows
        .map((st) => toTagDto(st.tag))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
      previousCarryForward: prevReview?.carryForward ?? null,
      previousWorstTrade: toPreviousWorstTradeDto(prevWorstRow),
      weeklyFocus: weekReviewRow?.focus ?? null,
      ifThens: activeIfThens.map(ifThenToDto),
      exceptionPrompt,
      executionScore,
    };
  }

  /**
   * Assemble the execution-score input from already-fetched rows (no I/O). Shared by the
   * live session feed and {@link executionScore} so both compute the score identically.
   * Missing stops are a style — the pure engine only scores stopRespected over trades that
   * had a stop; here we simply flag whether each trade had one.
   */
  private executionInput(
    closed: ReadonlyArray<{
      id: string;
      accountId: string;
      direction: 'long' | 'short';
      openedAtUtc: Date;
      initialStopPrice: Prisma.Decimal | null;
      manualStopPrice: Prisma.Decimal | null;
      stopWidened: boolean;
    }>,
    alerts: ReadonlyArray<{ type: CockpitAlertType; tradeId: string | null }>,
    plan: { bias: string | null; maxTrades: number | null } | null | undefined,
    stopByAccount: Map<string, number | null>,
    lockoutMs: Map<string, number>,
    settings: SettingsDto,
  ): ExecutionScoreInput {
    const tilt = settings.cockpit.tilt;
    const config: ExecutionScoreConfig = {
      bias: directionalBias(plan?.bias),
      maxTrades: plan?.maxTrades ?? null,
      cooldownActive: settings.cockpit.cooldownSec > 0,
      revengeEnabled: tilt.revengeEnabled,
      sizeEscalationEnabled: tilt.sizeEscalationEnabled,
      // A violation is only possible when a daily stop was in force somewhere this session.
      dailyStopActive: tilt.dailyStopEnabled && [...stopByAccount.values()].some((s) => s != null && s > 0),
    };
    const trades: ExecutionScoreTrade[] = closed.map((t) => {
      const lm = lockoutMs.get(t.accountId);
      return {
        id: t.id,
        direction: t.direction,
        hasStop: t.initialStopPrice != null || t.manualStopPrice != null,
        stopWidened: t.stopWidened,
        violation: lm != null && t.openedAtUtc.getTime() > lm,
      };
    });
    return { trades, alerts: alerts.map((a) => ({ type: a.type, tradeId: a.tradeId })), config };
  }

  /**
   * The execution (process) score for one session day, computed on demand from its own
   * fetch of the day's closed trades + tilt alerts + plan + account stops. Null when there
   * isn't enough activity to judge. Reused by the weekly review (per-day averaging) and the
   * AI weekly digest — the live {@link session} path computes the same thing inline.
   */
  async executionScore(date: string): Promise<ExecutionScoreDto | null> {
    const settings = await this.settings.get();
    const { tradingDate, fromMs, toMs } = cockpitSessionBoundsForDate(
      date,
      settings.displayTimezone,
      settings.cockpit.sessionResetHour,
    );
    const [closed, accounts, alerts, plan] = await Promise.all([
      this.prisma.trade.findMany({
        where: { status: 'closed', closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) } },
        select: {
          id: true,
          accountId: true,
          direction: true,
          openedAtUtc: true,
          closedAtUtc: true,
          netPnl: true,
          grossPnl: true,
          initialStopPrice: true,
          manualStopPrice: true,
          stopWidened: true,
        },
      }),
      this.prisma.account.findMany({ select: { id: true, dailyMaxLossUsd: true } }),
      this.prisma.cockpitAlert.findMany({ where: { tradingDate }, select: { type: true, tradeId: true } }),
      this.prisma.dayPlan.findUnique({ where: { tradingDate }, select: { bias: true, maxTrades: true } }),
    ]);
    const defaultStop = settings.cockpit.defaultDailyMaxLossUsd;
    const stopByAccount = new Map<string, number | null>(
      accounts.map((a) => [a.id, decToNum(a.dailyMaxLossUsd) ?? defaultStop]),
    );
    const lockoutMs = lockoutMomentByAccount(closed, stopByAccount);
    return computeExecutionScore(this.executionInput(closed, alerts, plan, stopByAccount, lockoutMs, settings));
  }

  /**
   * Run the tilt engine for the given accounts over the CURRENT session and persist +
   * push any newly-fired alerts (deduped against this session's existing alerts). Called
   * from the live-fill path after each batch is reconstructed. Muted accounts are skipped
   * entirely (no persist, no notify). Best-effort — never throws into the ingest path.
   */
  async evaluateTilt(accountIds: string[]): Promise<void> {
    const unique = [...new Set(accountIds)];
    if (unique.length === 0) return;
    const settings = await this.settings.get();
    const { tradingDate, fromMs, toMs } = cockpitSessionBounds(
      Date.now(),
      settings.displayTimezone,
      settings.cockpit.sessionResetHour,
    );
    const config: TiltConfig = {
      cooldownSec: settings.cockpit.cooldownSec,
      cooldownMinTrades: settings.cockpit.cooldownMinTrades,
      cooldownResetBreakMin: settings.cockpit.cooldownResetBreakMin,
      ...settings.cockpit.tilt,
    };
    const plan = await this.prisma.dayPlan.findUnique({ where: { tradingDate }, select: { maxTrades: true } });
    // The manually-started cooldown window (if any) — session-wide, so fetched once
    // and applied to every account's evaluation.
    const cooldown = await this.prisma.cockpitCooldown.findUnique({ where: { id: 'active' } });
    const manualWindow = cooldown
      ? { startMs: cooldown.startedAtUtc.getTime(), endMs: cooldown.endsAtUtc.getTime() }
      : null;
    // Active if-then intentions — so a fired alert can carry the trader's own response.
    const ifThenByTrigger = ifThenResponseMap(
      await this.prisma.ifThenPlan.findMany({ where: { active: true }, orderBy: { updatedAt: 'desc' } }),
    );
    // Session-wide existing alerts (with decisionId) so a late-arriving copied sibling in
    // an already-dismissed decision is persisted as acknowledged and never resurrects the banner.
    const sessionAlerts = await this.prisma.cockpitAlert.findMany({
      where: { tradingDate },
      select: {
        accountId: true,
        type: true,
        tradeId: true,
        acknowledgedAt: true,
        trade: { select: { decisionId: true } },
      },
    });
    const ackedByDecisionType = new Set<string>();
    const seenByAccount = new Map<string, Set<string>>();
    for (const e of sessionAlerts) {
      if (e.accountId) {
        let s = seenByAccount.get(e.accountId);
        if (!s) {
          s = new Set<string>();
          seenByAccount.set(e.accountId, s);
        }
        s.add(e.tradeId ? `${e.type}:${e.tradeId}` : e.type);
      }
      if (e.acknowledgedAt && e.trade?.decisionId) {
        ackedByDecisionType.add(`${e.trade.decisionId}:${e.type}`);
      }
    }

    for (const accountId of unique) {
      const account = await this.prisma.account.findUnique({
        where: { id: accountId },
        select: { id: true, identifier: true, dailyMaxLossUsd: true, cockpitAlertsMuted: true },
      });
      if (!account || account.cockpitAlertsMuted) continue; // unmuted ⇒ alerts on

      const rows = await this.prisma.trade.findMany({
        where: {
          accountId,
          OR: [
            { status: 'closed', closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) } },
            { status: 'open' },
          ],
        },
        select: {
          id: true,
          decisionId: true,
          openedAtUtc: true,
          closedAtUtc: true,
          status: true,
          qtyTotal: true,
          netPnl: true,
          grossPnl: true,
          // Feeds the revenge rule's scratch test — the price result, on the
          // instrument's own tick band.
          pnlTicks: true,
          instrument: { select: { scratchTicks: true } },
        },
      });
      const decisionByTradeId = new Map(rows.map((r) => [r.id, r.decisionId]));
      const trades: TiltTrade[] = rows.map((t) => {
        // Trade.pnlTicks is aggregate (point-contracts / tickSize); the scratch band is
        // a per-contract price distance, so divide by the size that produced it.
        const ticks = decToNum(t.pnlTicks);
        return {
          id: t.id,
          openedAtMs: t.openedAtUtc.getTime(),
          closedAtMs: t.closedAtUtc ? t.closedAtUtc.getTime() : null,
          status: t.status,
          qty: t.qtyTotal,
          realizedPnl: t.status === 'closed' ? (decToNum(t.netPnl) ?? decToNum(t.grossPnl) ?? 0) : 0,
          pnlTicksPerContract: ticks != null && t.qtyTotal > 0 ? ticks / t.qtyTotal : null,
          scratchTicks: t.instrument.scratchTicks,
        };
      });

      const candidates = evaluateTiltRules({
        account: account.identifier,
        trades,
        config,
        dailyMaxLossUsd: decToNum(account.dailyMaxLossUsd) ?? settings.cockpit.defaultDailyMaxLossUsd,
        maxTrades: plan?.maxTrades ?? null,
        manualWindow,
      });
      if (candidates.length === 0) continue;

      // Dedup against alerts already raised for this (session, account).
      const seen = seenByAccount.get(accountId) ?? new Set<string>();

      for (const c of candidates) {
        if (seen.has(c.dedupKey)) continue;
        seen.add(c.dedupKey);
        const decisionId = c.tradeId ? (decisionByTradeId.get(c.tradeId) ?? null) : null;
        const alreadyDismissedForDecision =
          decisionId != null && ackedByDecisionType.has(`${decisionId}:${c.type}`);
        await this.prisma.cockpitAlert.create({
          data: {
            tradingDate,
            accountId,
            type: c.type,
            severity: c.severity,
            message: c.message as unknown as Prisma.InputJsonValue,
            tradeId: c.tradeId,
            acknowledgedAt: alreadyDismissedForDecision ? new Date() : null,
          },
        });
        if (alreadyDismissedForDecision) continue;
        this.events.emit({
          kind: 'cockpit.alert',
          accountId,
          accountIdentifier: account.identifier,
          tradeId: c.tradeId ?? undefined,
          decisionId: decisionId ?? undefined,
          alertType: c.type,
          severity: c.severity,
          message: c.message,
          ifThenResponse: ifThenByTrigger.get(c.type) ?? undefined,
          triggeredAt: new Date(c.triggeredAtMs).toISOString(),
        });
      }
    }
  }

  /**
   * The config feed for the SierraChart ACSIL enforcer study (polled ~1/min). The
   * study caches it and enforces locally between polls: per-position risk against
   * live SC unrealized P/L, flatten-and-keep-flat for locked-out accounts, and the
   * global trading lock derived from the cooldown window (so a cooldown that ends
   * between polls unlocks immediately study-side — `lockTrading` is the state at
   * generation time, not a promise about the future).
   *
   * `cooldownEndsAtUtc` resolves BOTH Cockpit cooldown clocks — the manual timer
   * and the automatic post-close window — into the single instant the study locks
   * against. The automatic one used to exist only in the browser, which is why the
   * study never locked for it.
   *
   * `lockedOut` mirrors the account rail's definition: session realized P/L
   * (net-when-available) at or past the effective daily stop.
   *
   * Identifiers are emitted as SIERRACHART knows them, not as the journal stores
   * them: simulated fills are ingested under a `"<account> (sim)"` identifier so
   * they don't collide with the live account of the same name, but SierraChart's
   * trade account is plain `<account>`. Shipping the decorated name made every
   * rule a silent no-op in simulation — the study's position lookup and its
   * flatten call both address accounts by SierraChart's name, so they matched
   * nothing and no rule ever fired. See {@link sierraChartAccountId}.
   */
  async enforcementConfig(): Promise<EnforcementConfigDto> {
    const settings = await this.settings.get();
    const { fromMs, toMs } = cockpitSessionBounds(
      Date.now(),
      settings.displayTimezone,
      settings.cockpit.sessionResetHour,
    );

    const [accounts, cooldownRow, closed] = await Promise.all([
      this.prisma.account.findMany({
        select: {
          identifier: true,
          dailyMaxLossUsd: true,
          maxOpenPositionRiskUsd: true,
          maxContracts: true,
          cockpitAlertsMuted: true,
          id: true,
        },
        orderBy: { identifier: 'asc' },
      }),
      this.prisma.cockpitCooldown.findUnique({ where: { id: 'active' } }),
      this.prisma.trade.findMany({
        // openedAt/closedAt are needed for the AUTOMATIC cooldown window below, not
        // just the realized-P/L roll-up.
        where: { status: 'closed', closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) } },
        select: { accountId: true, netPnl: true, grossPnl: true, openedAtUtc: true, closedAtUtc: true },
      }),
    ]);

    const realizedByAcct = new Map<string, number>();
    for (const t of closed) {
      realizedByAcct.set(t.accountId, (realizedByAcct.get(t.accountId) ?? 0) + realizedPnl(t.netPnl, t.grossPnl));
    }

    const defaults = settings.cockpit;

    // Keyed by the SierraChart account name, so a live `Sim1` and a journal-side
    // `Sim1 (sim)` collapse onto the one account the study can actually act on.
    // A collision merges to the STRICTEST rule (tightest caps, locked out if
    // either is, muted only if both are) — the enforcer must never end up laxer
    // than the account rail shows.
    const byScAccount = new Map<string, EnforcementAccountDto>();
    for (const a of accounts) {
      const stop = decToNum(a.dailyMaxLossUsd) ?? defaults.defaultDailyMaxLossUsd;
      const realized = r2(realizedByAcct.get(a.id) ?? 0);
      const dto: EnforcementAccountDto = {
        identifier: sierraChartAccountId(a.identifier),
        dailyMaxLossUsd: stop,
        maxOpenPositionRiskUsd:
          decToNum(a.maxOpenPositionRiskUsd) ?? defaults.defaultMaxOpenPositionRiskUsd,
        maxContracts: a.maxContracts ?? defaults.defaultMaxContracts,
        lockedOut: stop != null && stop > 0 && realized <= -stop,
        muted: a.cockpitAlertsMuted,
      };
      const prior = byScAccount.get(dto.identifier);
      byScAccount.set(dto.identifier, prior ? strictestOf(prior, dto) : dto);
    }
    const accountDtos: EnforcementAccountDto[] = [...byScAccount.values()];

    const nowMs = Date.now();

    // BOTH cooldown clocks, resolved to the one instant the study locks against —
    // the manual timer and the automatic post-close window. The automatic one was
    // previously derived in the Cockpit page only, so it never reached the study.
    const cooldown = resolveActiveCooldown({
      nowMs,
      manualEndsAtMs: cooldownRow?.endsAtUtc.getTime() ?? null,
      closedTrades: closed
        .filter((t): t is typeof t & { closedAtUtc: Date } => t.closedAtUtc != null)
        .map((t) => ({ openedAtMs: t.openedAtUtc.getTime(), closedAtMs: t.closedAtUtc.getTime() })),
      cooldownSec: defaults.cooldownSec,
      cooldownMinTrades: defaults.cooldownMinTrades,
      cooldownResetBreakMin: defaults.cooldownResetBreakMin,
    });
    const anyLockedOut = accountDtos.some((a) => !a.muted && a.lockedOut);

    // The automatic window's cause is the close that started it; a manual timer
    // carries the alert attributed when it was started.
    const cooldownReason: CooldownReason | null =
      cooldown == null
        ? null
        : cooldown.source === 'auto'
          ? 'post_close'
          : (cooldownRow?.reasonAlertType ?? 'manual_break');

    return {
      enabled: defaults.enforcementEnabled,
      pollSeconds: 60,
      generatedAtUtc: new Date(nowMs).toISOString(),
      cooldownEndsAtUtc: cooldown ? new Date(cooldown.endsAtMs).toISOString() : null,
      cooldownSource: cooldown?.source ?? null,
      cooldownReason,
      manualCooldown: cooldown?.source === 'manual' && cooldownRow ? toManualCooldownDto(cooldownRow) : null,
      lockTrading: defaults.enforcementEnabled && (cooldown != null || anyLockedOut),
      accounts: accountDtos,
    };
  }

  /**
   * Start (or replace) the manual cooldown timer: "no trading for the next N seconds".
   * A single fixed-id row, so starting over a running timer simply overwrites it.
   *
   * The reason is attributed automatically — see {@link loudestLiveAlertType} — so the
   * trader is never asked to classify their own tilt mid-session, and the Cockpit card
   * and SierraChart status block can both say WHY trading is locked.
   */
  async startCooldown(seconds: number): Promise<ManualCooldownDto> {
    const s = Math.floor(seconds);
    if (!Number.isFinite(s) || s <= 0 || s > 24 * 3600) {
      throw AppException.of('error.validation', { field: 'seconds' }, 422);
    }
    const now = new Date();
    const endsAtUtc = new Date(now.getTime() + s * 1000);
    const reasonAlertType = await this.loudestLiveAlertType(now.getTime());
    const row = await this.prisma.cockpitCooldown.upsert({
      where: { id: 'active' },
      create: { id: 'active', startedAtUtc: now, endsAtUtc, seconds: s, reasonAlertType },
      // Restarting re-attributes: the reason belongs to THIS timer, and what's firing
      // now is what the trader is reacting to now. Never carry the old one forward.
      update: { startedAtUtc: now, endsAtUtc, seconds: s, reasonAlertType },
    });
    // Push the new cooldown to the SierraChart enforcer immediately.
    this.emitEnforcementChanged();
    return toManualCooldownDto(row);
  }

  /**
   * The tilt alert to blame a manual cooldown on: the LOUDEST still-unacknowledged
   * alert of the current session, newest breaking ties. Null ⇒ nothing was firing,
   * so the trader is simply taking a break.
   *
   * Unacknowledged is the point — an alert the trader already dismissed is not what
   * they're reacting to when they hit Start. Severity outranks recency so a critical
   * `daily_stop` isn't hidden behind an `info` that happened to fire a second later.
   */
  private async loudestLiveAlertType(nowMs: number): Promise<CockpitAlertType | null> {
    const settings = await this.settings.get();
    const { tradingDate } = cockpitSessionBounds(nowMs, settings.displayTimezone, settings.cockpit.sessionResetHour);
    const live = await this.prisma.cockpitAlert.findMany({
      where: { tradingDate, acknowledgedAt: null },
      select: { type: true, severity: true, createdAt: true },
    });
    return loudestAlertType(live.map((a) => ({ ...a, createdAtMs: a.createdAt.getTime() })));
  }

  /** Stop the manual cooldown timer (no-op when none is running). */
  async stopCooldown(): Promise<void> {
    await this.prisma.cockpitCooldown.deleteMany({ where: { id: 'active' } });
    this.emitEnforcementChanged();
  }

  /**
   * Acknowledge (dismiss) an alert so it leaves the active banner. Cascades across all
   * unacknowledged alerts belonging to the same trade decision so dismissing one copy
   * clears the whole fleet decision in one click.
   */
  async acknowledgeAlert(id: string): Promise<void> {
    const alert = await this.prisma.cockpitAlert.findUnique({
      where: { id },
      select: { id: true, tradingDate: true, trade: { select: { decisionId: true } } },
    });
    if (!alert) throw AppException.of('error.notFound', { resource: 'alert' }, 404);
    const now = new Date();
    const decisionId = alert.trade?.decisionId ?? null;
    if (decisionId) {
      await this.prisma.cockpitAlert.updateMany({
        where: {
          tradingDate: alert.tradingDate,
          acknowledgedAt: null,
          OR: [{ id }, { trade: { decisionId } }],
        },
        data: { acknowledgedAt: now },
      });
    } else {
      await this.prisma.cockpitAlert.update({ where: { id }, data: { acknowledgedAt: now } });
    }
  }

  /**
   * Batch-acknowledge a set of alerts in one call (used by grouped Cockpit alert banners
   * and "Dismiss all"). Also cascades across any sibling alerts sharing a referenced
   * trade decision so latecomers that arrived just before the click are cleared too.
   */
  async acknowledgeAlerts(ids: string[]): Promise<void> {
    const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return;
    const rows = await this.prisma.cockpitAlert.findMany({
      where: { id: { in: unique } },
      select: { id: true, tradingDate: true, trade: { select: { decisionId: true } } },
    });
    if (rows.length === 0) return;

    const now = new Date();
    const byDateDecisions = new Map<string, Set<string>>();
    for (const r of rows) {
      const decisionId = r.trade?.decisionId;
      if (!decisionId) continue;
      let set = byDateDecisions.get(r.tradingDate);
      if (!set) {
        set = new Set<string>();
        byDateDecisions.set(r.tradingDate, set);
      }
      set.add(decisionId);
    }

    const orClauses: Prisma.CockpitAlertWhereInput[] = [{ id: { in: unique } }];
    for (const [tradingDate, decisionIds] of byDateDecisions) {
      orClauses.push({ tradingDate, trade: { decisionId: { in: [...decisionIds] } } });
    }

    await this.prisma.cockpitAlert.updateMany({
      where: { acknowledgedAt: null, OR: orClauses },
      data: { acknowledgedAt: now },
    });
  }

  /**
   * Create or update the day plan for one session date. A PARTIAL update: only fields
   * present in `dto` are written (an explicit null / blank string clears that field;
   * an omitted field is left untouched). This lets the intention banner / day-view card
   * save just `intention` without wiping the bias/levels/cap the pre-flight set, and
   * vice-versa.
   */
  async upsertPlan(date: string, dto: UpsertDayPlanDto): Promise<DayPlanDto> {
    const clean = (s: string | null | undefined): string | null => {
      const t = (s ?? '').trim();
      return t === '' ? null : t;
    };
    const data: Prisma.DayPlanUncheckedCreateInput | Prisma.DayPlanUpdateInput = { tradingDate: date };
    if (dto.bias !== undefined) data.bias = clean(dto.bias);
    if (dto.maxTrades !== undefined) data.maxTrades = dto.maxTrades != null ? Math.max(0, Math.floor(dto.maxTrades)) : null;
    if (dto.focusNotes !== undefined) data.focusNotes = clean(dto.focusNotes);
    if (dto.intention !== undefined) data.intention = clean(dto.intention);
    if (dto.premortem !== undefined) data.premortem = clean(dto.premortem);
    const plan = await this.prisma.dayPlan.upsert({
      where: { tradingDate: date },
      create: data as Prisma.DayPlanUncheckedCreateInput,
      update: data,
    });
    return toDayPlanDto(plan);
  }

  /**
   * Create or update the end-of-day session review for one session date. Same PARTIAL
   * semantics as {@link upsertPlan}: only fields present in `dto` are written (explicit
   * null / blank clears; omitted is untouched) — so each wizard step saves just its slice.
   */
  async upsertReview(date: string, dto: UpsertSessionReviewDto): Promise<SessionReviewDto> {
    const clean = (s: string | null | undefined): string | null => {
      const t = (s ?? '').trim();
      return t === '' ? null : t;
    };
    const data: Prisma.SessionReviewUncheckedCreateInput | Prisma.SessionReviewUncheckedUpdateInput = {
      tradingDate: date,
    };
    if (dto.reflection !== undefined) data.reflection = clean(dto.reflection);
    if (dto.wentWell !== undefined) data.wentWell = clean(dto.wentWell);
    if (dto.toImprove !== undefined) data.toImprove = clean(dto.toImprove);
    if (dto.followedPlan !== undefined) data.followedPlan = clean(dto.followedPlan);
    if (dto.grade !== undefined) {
      if (dto.grade != null && !SESSION_GRADES.includes(dto.grade)) {
        throw AppException.of('error.validation', { field: 'grade' }, 422);
      }
      data.grade = dto.grade ?? null;
    }
    if (dto.goalMet !== undefined) {
      if (dto.goalMet != null && !GOAL_OUTCOMES.includes(dto.goalMet)) {
        throw AppException.of('error.validation', { field: 'goalMet' }, 422);
      }
      data.goalMet = dto.goalMet ?? null;
    }
    if (dto.goalNote !== undefined) data.goalNote = clean(dto.goalNote);
    if (dto.premortemHit !== undefined) {
      if (dto.premortemHit != null && !GOAL_OUTCOMES.includes(dto.premortemHit)) {
        throw AppException.of('error.validation', { field: 'premortemHit' }, 422);
      }
      data.premortemHit = dto.premortemHit ?? null;
    }
    if (dto.carryForward !== undefined) data.carryForward = clean(dto.carryForward);
    if (dto.bestTradeId !== undefined) {
      if (dto.bestTradeId != null) await this.assertTradeInSession(dto.bestTradeId, date, 'bestTradeId');
      data.bestTradeId = dto.bestTradeId ?? null;
    }
    if (dto.worstTradeId !== undefined) {
      if (dto.worstTradeId != null) await this.assertTradeInSession(dto.worstTradeId, date, 'worstTradeId');
      data.worstTradeId = dto.worstTradeId ?? null;
    }
    // Kept independent of worstTradeId: the note is the lesson and outlives the link
    // (a deleted trade nulls the FK but leaves what the trader learned standing).
    if (dto.worstTradeNote !== undefined) data.worstTradeNote = clean(dto.worstTradeNote);
    const review = await this.prisma.sessionReview.upsert({
      where: { tradingDate: date },
      create: data as Prisma.SessionReviewUncheckedCreateInput,
      update: data,
    });
    return toSessionReviewDto(review);
  }

  /**
   * The display-tz session day a closed trade belongs to: the Cockpit
   * session window that contains its close time, honoring the configured reset hour.
   */
  private async sessionDayForTrade(tradeId: string): Promise<{ tradingDate: string; closed: boolean }> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      select: { closedAtUtc: true, status: true },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    const settings = await this.settings.get();
    const when = trade.closedAtUtc ?? new Date();
    const { tradingDate } = cockpitSessionBounds(
      when.getTime(),
      settings.displayTimezone,
      settings.cockpit.sessionResetHour,
    );
    return { tradingDate, closed: trade.status === 'closed' };
  }

  /**
   * Reject a best/worst-trade pick that isn't a CLOSED trade of the given session day.
   * `field` names the offending DTO key so the client can point at the right control.
   */
  private async assertTradeInSession(
    tradeId: string,
    date: string,
    field: 'bestTradeId' | 'worstTradeId',
  ): Promise<void> {
    const { tradingDate, closed } = await this.sessionDayForTrade(tradeId);
    if (!closed || tradingDate !== date) {
      throw AppException.of('error.validation', { field }, 422);
    }
  }

  /**
   * Toggle a trade as its session day's best trade from the trade card.
   * `best` true nominates it (replacing any prior pick that day); false clears the pick
   * only when it currently points at THIS trade (so un-starring never wipes another).
   */
  async setBestTradeOfDay(tradeId: string, best: boolean): Promise<{ bestOfDay: boolean }> {
    const { tradingDate, closed } = await this.sessionDayForTrade(tradeId);
    if (!closed) throw AppException.of('error.validation', { field: 'bestTradeId' }, 422);
    if (best) {
      await this.prisma.sessionReview.upsert({
        where: { tradingDate },
        create: { tradingDate, bestTradeId: tradeId },
        update: { bestTradeId: tradeId },
      });
      return { bestOfDay: true };
    }
    await this.prisma.sessionReview.updateMany({
      where: { tradingDate, bestTradeId: tradeId },
      data: { bestTradeId: null },
    });
    return { bestOfDay: false };
  }

  /**
   * Close (or reopen) the session for one date. Closing upserts so a bare "close" with
   * no draft still records the moment; reopening clears `closedAt` for further edits.
   */
  async setReviewClosed(date: string, closed: boolean): Promise<SessionReviewDto> {
    const closedAt = closed ? new Date() : null;
    const review = await this.prisma.sessionReview.upsert({
      where: { tradingDate: date },
      create: { tradingDate: date, closedAt },
      update: { closedAt },
    });
    return toSessionReviewDto(review);
  }

  /**
   * Replace the session day's full tag set (close-session wizard). Only `session`-type
   * tags are accepted — strategy/emotion tags belong to trades, not the day.
   */
  async setSessionTags(date: string, tagIds: string[]): Promise<TagDto[]> {
    const unique = [...new Set(tagIds)];
    if (unique.length > 0) {
      const found = await this.prisma.tag.count({ where: { id: { in: unique }, type: 'session' } });
      if (found !== unique.length) throw AppException.of('error.notFound', { resource: 'tag' }, 404);
    }
    await this.prisma.$transaction([
      this.prisma.sessionTag.deleteMany({ where: { tradingDate: date } }),
      ...(unique.length > 0
        ? [this.prisma.sessionTag.createMany({ data: unique.map((tagId) => ({ tradingDate: date, tagId })) })]
        : []),
    ]);
    const links = await this.prisma.sessionTag.findMany({ where: { tradingDate: date }, include: { tag: true } });
    return links
      .map((l) => toTagDto(l.tag))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }

  /**
   * Mark a trade reviewed (or clear it). Survives recompute (anchored on the trade row).
   * Cascades across the trade's decision: reviewing one copy of a fleet decision reviews
   * them all — the decision is the unit of review, and a 36-copy fleet should never need
   * 36 clicks (decision-level cascade).
   */
  async setReviewed(tradeId: string, reviewed: boolean): Promise<void> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      select: { id: true, decisionId: true },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    const reviewedAt = reviewed ? new Date() : null;
    if (trade.decisionId) {
      await this.prisma.trade.updateMany({
        where: { decisionId: trade.decisionId },
        data: { reviewedAt },
      });
    } else {
      await this.prisma.trade.update({ where: { id: tradeId }, data: { reviewedAt } });
    }
  }
}
