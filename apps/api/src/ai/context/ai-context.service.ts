import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  addDaysYmd,
  startOfWeekYmd,
  localPartsInTz,
  type AiScopeType,
  type AnalyticsQuery,
  type BreakdownDimension,
  type CalendarDayStatsDto,
  type CockpitAlertType,
  type LeakDto,
  type StatBlock,
  type TagDto,
  type TradePlanning,
  type TradeDetailDto,
  type TradeListItemDto,
  type WeeklyMetricsDto,
} from '@trading-journal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AppConfigService } from '../../config/app-config.service';
import { decToNum } from '../../common/decimal';
import { TradesService } from '../../trades/trades.service';
import { CalendarService } from '../../calendar/calendar.service';
import { AnalyticsService } from '../../analytics/analytics.service';
import { AnnotationsService } from '../../annotations/annotations.service';
import { ReadinessService } from '../../readiness/readiness.service';
import { WeeklyReviewService } from '../../cockpit/weekly-review.service';
import { CockpitService } from '../../cockpit/cockpit.service';
import { LeaksService } from '../../leaks/leaks.service';
import type { AiImage } from '../providers/ai-provider.interface';

/** The curated payload for one scope: a stable key, the facts text, and any images. */
export interface BuiltContext {
  scopeKey: string;
  text: string;
  images: AiImage[];
}

// --- formatting helpers (backend stays locale-free; the model formats for users) ---
const num = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined ? 'n/a' : v.toFixed(digits);
const pct = (v: number | null | undefined): string =>
  v === null || v === undefined ? 'n/a' : `${(v * 100).toFixed(1)}%`;
const money = (v: number | null | undefined, cur: string): string =>
  v === null || v === undefined ? 'n/a' : `${v.toFixed(2)} ${cur}`;
const dur = (s: number | null | undefined): string => (s === null || s === undefined ? 'n/a' : `${s}s`);
/** Truncate to `n` chars with an ellipsis — keeps quoted prior text from dominating a context. */
const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n).trimEnd()}…`);
/**
 * Weekday name for a "YYYY-MM-DD" session day. A coach naturally says "Thursday", not
 * "2026-09-03" — and given only the date a model will happily guess the wrong weekday, so
 * spell it out. Fixed to UTC noon: the label belongs to the calendar day, not to a zone.
 */
const weekday = (ymd: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long' }).format(new Date(`${ymd}T12:00:00Z`));

/**
 * Gloss the trader's planned/unplanned judgement. It is SELF-REPORTED and optional, so
 * the unset state is spelled out as "not judged" rather than implied to be either —
 * the model must not read silence as an admission of impulsiveness.
 */
const planningLabel = (p: TradePlanning | null | undefined): string =>
  p === 'planned'
    ? 'planned (thought through before entry)'
    : p === 'unplanned'
      ? 'UNPLANNED (entered on impulse, by the trader\'s own admission)'
      : 'not judged by the trader';

/** Compact per-trade marker for list lines. */
const planningMark = (p: TradePlanning | null | undefined): string =>
  p === 'planned' ? 'planned' : p === 'unplanned' ? 'UNPLANNED' : 'unjudged';

/**
 * Gloss the trader's conviction-at-entry rating (1–5). Self-reported and optional: an
 * unrated trade is spelled out as "not rated", never implied to be low conviction.
 */
const confidenceLabel = (c: number | null | undefined): string =>
  c == null ? 'not rated by the trader' : `${c}/5 (1 = least, 5 = most confident at entry)`;

/** Compact per-trade confidence marker for list lines. */
const confidenceMark = (c: number | null | undefined): string => (c == null ? 'conf –' : `conf ${c}/5`);

/**
 * Planned-vs-impulse split for a set of trades, with the P/L each bucket produced —
 * the material for an impulse audit. Emitted only when the trader actually judged
 * something; an all-unjudged day gets one honest line instead of a fake 0/0 split.
 */
function planningTally(trades: { planning: TradePlanning | null; netPnl: number | null; grossPnl: number | null }[], cur: string): string[] {
  const bucket = (p: TradePlanning | null): { n: number; pnl: number } => {
    const rows = trades.filter((t) => t.planning === p);
    return { n: rows.length, pnl: rows.reduce((a, t) => a + (t.netPnl ?? t.grossPnl ?? 0), 0) };
  };
  const planned = bucket('planned');
  const unplanned = bucket('unplanned');
  if (planned.n === 0 && unplanned.n === 0) {
    return trades.length
      ? ['', 'ENTRY PLANNING: the trader has not judged any of these trades as planned or unplanned. Do NOT infer impulsiveness from that silence — it usually means the toggle went unused.']
      : [];
  }
  return [
    '',
    'ENTRY PLANNING (self-reported, planned = thought through pre-entry; unplanned = impulse):',
    `  Planned: ${planned.n} trade(s), ${money(planned.pnl, cur)}  |  Unplanned: ${unplanned.n} trade(s), ${money(unplanned.pnl, cur)}  |  Not judged: ${trades.length - planned.n - unplanned.n}.`,
    '  If the unplanned trades made money, say so plainly — a profitable impulse is still an unrepeatable process, and that is the point worth making.',
  ];
}

function tagNames(tags: TagDto[], type: 'strategy' | 'emotion'): string {
  const names = tags.filter((t) => t.type === type).map((t) => t.name);
  return names.length ? names.join(', ') : 'none';
}

/** Plain-English gloss of each Cockpit tilt/discipline alert type, for the AI day context. */
const ALERT_PHRASE: Record<CockpitAlertType, string> = {
  revenge: 're-entered too soon after a loss (revenge risk)',
  cooldown_violation: 'opened a trade while the post-trade cooldown was still running',
  size_escalation: 'sized up sharply following a loss',
  consecutive_losses: 'hit the consecutive-loss threshold',
  approaching_stop: 'realized loss nearing the daily stop',
  daily_stop: 'hit the daily stop — the account locked out for the day',
  overtrading: 'exceeded the day plan max-trades cap',
};

/** Salient params from a stored alert message (its `data`, minus the account), as `k=v`. */
function alertDetail(data: Record<string, unknown>): string {
  const parts = Object.entries(data)
    .filter(([k]) => k !== 'account')
    .map(([k, v]) => `${k}=${String(v)}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** Render a StatBlock as labeled lines (every figure exact, as computed). */
function statBlockText(s: StatBlock, cur: string): string {
  return [
    `Net P/L: ${money(s.netPnl, cur)}  |  Gross P/L: ${money(s.grossPnl, cur)}`,
    `Trades: ${s.tradeCount} (wins ${s.wins}, losses ${s.losses}, scratches ${s.scratches})`,
    `Win rate: ${pct(s.winRate)}  |  Profit factor: ${num(s.profitFactor)}  |  Payoff ratio: ${num(s.payoffRatio)}  |  Expectancy: ${money(s.expectancy, cur)}`,
    `Avg win: ${money(s.avgWin, cur)}  |  Avg loss: ${money(s.avgLoss, cur)}  |  Largest win: ${money(s.largestWin, cur)}  |  Largest loss: ${money(s.largestLoss, cur)}`,
    `Max run-up: ${money(s.maxRunUp, cur)}  |  Max drawdown: ${money(s.maxRunDown, cur)}  |  Max win streak: ${s.maxWinStreak}  |  Max loss streak: ${s.maxLossStreak}`,
    `Volume: ${s.totalVolume}  |  Commissions: ${money(s.totalCommission, cur)}  |  Fees: ${money(s.totalFees, cur)}  |  Avg hold: ${dur(s.avgDurationSec)}`,
    `Avg MFE: ${money(s.avgMfeUsd, cur)}  |  Avg MAE: ${money(s.avgMaeUsd, cur)}  |  Avg MFE efficiency: ${pct(s.avgMfeEfficiency)}`,
    `Avg give-back (profit left vs MFE): ${money(s.avgGiveBackUsd, cur)}  |  Avg heat ratio (MAE/MFE): ${num(s.avgHeatRatio)}  |  Risk-constrained best-exit upside vs realized: ${money(s.bestExitUpliftUsd, cur)}`,
    `Median hold — winners: ${dur(s.winnerHoldMedianSec)}  |  losers: ${dur(s.loserHoldMedianSec)}  |  Disposition ratio (loser/winner hold, >1 = holding losers longer): ${num(s.dispositionRatio)}`,
  ].join('\n');
}

/** Render a calendar-day stat block (a narrower set than the report StatBlock). */
function dayStatsText(s: CalendarDayStatsDto, cur: string): string {
  return [
    `Net P/L: ${money(s.netPnl, cur)}  |  Gross P/L: ${money(s.grossPnl, cur)}`,
    `Trades: ${s.tradeCount} (wins ${s.wins}, losses ${s.losses})  |  Win rate: ${pct(s.winRate)}  |  Profit factor: ${num(s.profitFactor)}  |  Expectancy: ${money(s.expectancy, cur)}`,
    `Avg win: ${money(s.avgWin, cur)}  |  Avg loss: ${money(s.avgLoss, cur)}  |  Largest win: ${money(s.largestWin, cur)}  |  Largest loss: ${money(s.largestLoss, cur)}`,
    `Max run-up: ${money(s.maxRunUp, cur)}  |  Max drawdown: ${money(s.maxRunDown, cur)}  |  Volume: ${s.totalVolume}  |  Commissions+fees: ${money(s.totalCommission + s.totalFees, cur)}`,
  ].join('\n');
}

@Injectable()
export class AiContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly trades: TradesService,
    private readonly calendar: CalendarService,
    private readonly analytics: AnalyticsService,
    private readonly annotations: AnnotationsService,
    private readonly readiness: ReadinessService,
    private readonly weekly: WeeklyReviewService,
    private readonly cockpit: CockpitService,
    private readonly leaks: LeaksService,
  ) {}

  /** Build the curated context for a request. Throws (via the reused services) if the scope doesn't exist. */
  async build(
    scope: AiScopeType,
    opts: { scopeKey?: string; query: AnalyticsQuery; accountIds: string[] },
  ): Promise<BuiltContext> {
    switch (scope) {
      case 'trade':
        return this.buildTrade(opts.scopeKey ?? '');
      case 'day':
        return this.buildDay(opts.scopeKey ?? '', opts.accountIds);
      case 'week':
        return this.buildWeek(opts.scopeKey);
      case 'preflight':
        return this.buildPreflight(opts.scopeKey ?? '', opts.accountIds);
      case 'account':
      case 'report':
        return this.buildAnalytics(scope, opts.query, opts.scopeKey);
      case 'global':
        // Global chat is grounded via tool-use, not a pre-built context payload.
        throw new Error('global scope uses tools, not curated context');
    }
  }

  /**
   * The weekly-review digest context — reuses {@link WeeklyReviewService.review} so the
   * model grounds on the EXACT figures the weekly page shows (deltas, goal tally, setups,
   * average process score), and gets the resulting-audit framing (process vs outcome).
   */
  private async buildWeek(week: string | undefined): Promise<BuiltContext> {
    const w = await this.weekly.review(week || undefined);
    const cur = w.currency ?? 'USD';
    const metricLine = (m: WeeklyMetricsDto, label: string): string =>
      `  ${label}: net ${money(m.netPnl, cur)}, ${m.tradeCount} trades, win rate ${pct(m.winRate)}, profit factor ${num(m.profitFactor)}, expectancy ${money(m.expectancy, cur)}, avg process score ${m.avgExecutionScore ?? 'n/a'}/100`;

    const lines: string[] = [
      `TRADING WEEK starting ${w.weekStart} (window ${w.fromUtc} → ${w.toUtc})`,
      `Session days traded this week: ${w.tradingDays}`,
      '',
      'THIS WEEK vs LAST WEEK:',
      metricLine(w.thisWeek, 'This week'),
      metricLine(w.lastWeek, 'Last week'),
      '',
      `Daily focus grades this week: met ${w.goalTally.met}, partial ${w.goalTally.partial}, missed ${w.goalTally.missed}.`,
    ];
    if (w.bestSetup)
      lines.push(
        `Best setup: "${w.bestSetup.label}" — net ${money(w.bestSetup.netPnl, cur)}, ${w.bestSetup.tradeCount} trades, expectancy ${money(w.bestSetup.expectancy, cur)}.`,
      );
    if (w.worstSetup)
      lines.push(
        `Worst setup: "${w.worstSetup.label}" — net ${money(w.worstSetup.netPnl, cur)}, ${w.worstSetup.tradeCount} trades, expectancy ${money(w.worstSetup.expectancy, cur)}.`,
      );

    // Specifics for a citation-heavy digest (§5): where P/L was made vs bled this week, and
    // the per-rule followed-vs-broken edge so the coach can cite the exact leak.
    const wq: AnalyticsQuery = { accountIds: [], from: w.fromUtc, to: w.toUtc, net: true, unit: 'decision' };
    const [bySession, byHour, byDir, ruleEdge] = await Promise.all([
      this.analytics.breakdown('session', wq),
      this.analytics.breakdown('hourOfDay', wq),
      this.analytics.breakdown('direction', wq),
      this.analytics.playbookEdge(wq),
    ]);
    const bdLine = (label: string, groups: { label: string; stats: StatBlock }[], note = ''): string | null =>
      groups.length
        ? `  ${label}${note}: ` +
          groups.map((g) => `${g.label} ${money(g.stats.netPnl, cur)}/${g.stats.tradeCount}t/exp ${money(g.stats.expectancy, cur)}`).join('  ·  ')
        : null;
    const whereLines = [
      bdLine('by session', bySession.groups),
      bdLine('by hour', byHour.groups, ' [hour of day]'),
      bdLine('by direction', byDir.groups),
    ].filter((l): l is string => l !== null);
    if (whereLines.length) lines.push('', 'WHERE P/L WAS MADE vs BLED THIS WEEK:', ...whereLines);

    if (ruleEdge.length) {
      lines.push('', 'RULE EDGE THIS WEEK (per setup, following vs breaking each rule — cite these for leaks):');
      for (const pb of ruleEdge) {
        for (const r of pb.rules) {
          const side = (s: typeof r.followed): string =>
            s ? `exp ${money(s.expectancyUsd, cur)} (n${s.n}, ${pct(s.winRate)} win)` : 'n/a';
          lines.push(
            `  ${pb.playbookName} — "${r.ruleLabel}": followed ${side(r.followed)}; broken ${side(r.broken)}${r.deltaUsd !== null ? `; edge of following ${money(r.deltaUsd, cur)}` : ''}`,
          );
        }
      }
    }

    lines.push(
      '',
      "RESULTING AUDIT — weigh process against outcome: does the week's P/L agree with the average process score and the daily focus grades, or did luck and discipline diverge?",
    );
    if (w.priorFocus)
      lines.push(
        '',
        `Last week's focus (assess whether it was actually met this week): "${w.priorFocus}"${w.focusGrade ? ` — the trader graded it: ${w.focusGrade}.` : '.'}`,
      );
    if (w.focus) lines.push(`This week's focus the trader has already set: "${w.focus}".`);
    if (w.notes?.trim()) lines.push('', `Trader's own weekly notes: "${w.notes.trim()}"`);

    return { scopeKey: w.weekStart, text: lines.join('\n'), images: [] };
  }

  private async buildTrade(tradeId: string): Promise<BuiltContext> {
    const t: TradeDetailDto = await this.trades.detail(tradeId);
    const s = t.stats;
    const cur = s.currency;
    const opened = t.executions[0]?.execTimeUtc ?? 'n/a';
    const closed = t.executions[t.executions.length - 1]?.execTimeUtc ?? 'n/a';

    const live = s.status === 'open';
    const lines: string[] = [
      live ? 'SINGLE TRADE — ⚠ LIVE / OPEN (fills still in progress; this is NOT a finished trade)' : 'SINGLE TRADE',
      `Contract: ${t.contractSymbol} (${t.symbolRoot})  |  Account: ${t.accountIdentifier}`,
      `Direction: ${s.direction}  |  Status: ${s.status}${live ? ` — current net position ${s.openQty} (no realized P/L yet)` : ''}${s.flipped ? '  |  flipped (crossed flat)' : ''}`,
      `Peak quantity: ${s.qtyTotal}  |  Executions: ${s.numExecutions} (${s.numEntries} entries, ${s.numExits} exits)`,
      `Opened: ${opened}  |  Closed: ${closed}  |  Hold: ${dur(s.durationSec)}`,
      `Avg entry: ${num(s.avgEntry, 4)}  |  Avg exit: ${s.avgExit !== null ? num(s.avgExit, 4) : 'n/a (open)'}`,
      `Gross P/L: ${money(s.grossPnl, cur)}  |  Net P/L: ${s.hasCommissionData ? money(s.netPnl, cur) : 'n/a (no commission data)'}`,
      `P/L points: ${num(s.pnlPoints)}  |  P/L ticks: ${num(s.pnlTicks)}  |  Commission: ${money(s.totalCommission, cur)}  |  Fees: ${money(s.totalFees, cur)}`,
      s.mfePoints !== null || s.maePoints !== null
        ? `MFE: ${num(s.mfePoints)} pts / ${money(s.mfeUsd, cur)}  |  MAE: ${num(s.maePoints)} pts / ${money(s.maeUsd, cur)}  |  MFE efficiency (favorable move captured): ${pct(s.mfeEfficiency)}`
        : 'Excursion metrics (MFE/MAE/efficiency): unavailable (no market data for this trade).',
      `Instrument: point value ${num(s.pointValue, 2)} ${cur}/pt, tick size ${num(s.tickSize, 4)}`,
      '',
      'EXECUTION SEQUENCE (time, side, qty, price, running position):',
      ...t.executions.map(
        (e) => `  ${e.execTimeUtc}  ${e.side} ${e.qty} @ ${num(e.price, 4)}  → position ${e.runningPosition}`,
      ),
      '',
      `Strategy tags: ${tagNames(t.tags, 'strategy')}`,
      `Emotion tags: ${tagNames(t.tags, 'emotion')}`,
      `Entry planning (self-reported): ${planningLabel(t.planning)}`,
      `Entry confidence (self-reported): ${confidenceLabel(t.confidence)}`,
    ];

    if (t.notes.length) {
      lines.push('', 'TRADER NOTES (newest first):');
      for (const note of t.notes) lines.push(`  [${note.createdAt}] ${note.body}`);
    } else {
      lines.push('', 'Trader notes: none.');
    }

    // Multimodal: attach chart screenshots (capped) and list their captions.
    const images: AiImage[] = [];
    const shots = t.screenshots.slice(0, this.config.aiMaxScreenshots);
    if (shots.length) {
      lines.push('', 'CHART SCREENSHOTS (attached as images):');
      for (const shot of shots) {
        try {
          const { buffer, mimeType } = await this.annotations.readScreenshot(t.id, shot.id);
          images.push({ mediaType: mimeType, dataBase64: buffer.toString('base64') });
          lines.push(`  - ${shot.caption ?? '(no caption)'}`);
        } catch {
          // A missing file shouldn't abort the analysis — just skip it.
        }
      }
      if (t.screenshots.length > shots.length) {
        lines.push(`  (+${t.screenshots.length - shots.length} more not shown)`);
      }
    }

    return { scopeKey: t.id, text: lines.join('\n'), images };
  }

  private async buildDay(date: string, accountIds: string[]): Promise<BuiltContext> {
    const d = await this.calendar.day(date, accountIds);
    const cur = d.stats.currency ?? 'USD';

    // Whether this analysis runs MID-SESSION (a live coach check-in from the Cockpit)
    // or after the day is over (an end-of-day review) — the day prompt adapts its
    // stance and third section to this line. Includes the current wall-clock time
    // (display tz, minute precision) so the model can reason forward ("lunch chop
    // ahead"); minute precision also means a re-click replays the cached analysis
    // only within the same minute — deliberate: a coach re-asked later should re-look.
    const nowMs = Date.now();
    const live = nowMs >= new Date(d.fromUtc).getTime() && nowMs < new Date(d.toUtc).getTime();
    const nowLabel = new Intl.DateTimeFormat('en-GB', {
      timeZone: d.timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(nowMs));
    const statusLine = live
      ? `SESSION STATUS: LIVE — this is a MID-SESSION check-in as of ${nowLabel} (${d.timeZone}). The session is still in progress.`
      : 'SESSION STATUS: COMPLETED — this is an end-of-day review of a finished session.';
    const dayTrades: TradeListItemDto[] = await this.trades.list({
      accountIds,
      dateField: 'closed',
      from: d.fromUtc,
      to: d.toUtc,
      sortBy: 'closedAtUtc',
      sortDir: 'asc',
    });

    // Pre-market readiness gate: the trader's configurable go/no-go self-check for
    // the day. Unchecked items were not confirmed before trading, so the model can
    // flag trading while not clear-headed / tilted. Omitted when no checklist is set.
    const checks = await this.readiness.list();
    const checkedSet = new Set(d.readiness);
    const cleared = checks.filter((c) => checkedSet.has(c.id)).length;
    const readinessLines: string[] = checks.length
      ? [
          "PRE-MARKET READINESS GATE (trader's go/no-go self-check; unchecked = not confirmed):",
          ...checks.map((c) => `  [${checkedSet.has(c.id) ? 'x' : ' '}] ${c.label}`),
          `  Cleared ${cleared}/${checks.length}${cleared === checks.length ? ' — all confirmed' : ' — not all confirmed before trading'}.`,
          '',
        ]
      : [];

    // The one skill/emotion/improvement the trader set out to work on today (set in
    // the pre-flight). Framed up front so the model can weigh the day's decisions
    // against the trader's own stated intention. Omitted when none was set.
    const intention = d.plan?.intention?.trim();
    const intentionLines: string[] = intention
      ? [
          "TODAY'S INTENTION (the one skill / emotion / improvement the trader set out to work on today):",
          `  "${intention}"`,
          "  Weigh whether the day's decisions actually reflected this intention.",
          '',
        ]
      : [];

    // The day plan set in the Cockpit pre-flight — the yardstick adherence is judged
    // against. Only the fields the trader actually filled in.
    const planParts: string[] = [];
    if (d.plan?.bias?.trim()) planParts.push(`  Bias: ${d.plan.bias.trim()}`);
    if (d.plan?.maxTrades != null) planParts.push(`  Self-imposed max trades: ${d.plan.maxTrades}`);
    if (d.plan?.focusNotes?.trim()) planParts.push(`  Focus / setups: ${d.plan.focusNotes.trim()}`);
    const planLines: string[] = planParts.length
      ? ['DAY PLAN (set pre-market; judge the day against it):', ...planParts, '']
      : [];

    // Journal notes the trader wrote during the day (oldest first, so they read as
    // the day unfolded).
    const dayNotes = [...d.notes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const noteLines: string[] = dayNotes.length
      ? [
          '',
          "DAY JOURNAL NOTES (written by the trader during the day, in time order):",
          ...dayNotes.map((n) => `  [${n.createdAt}] ${n.body.replace(/\s*\n\s*/g, ' — ')}`),
        ]
      : [];

    // Tilt / discipline alerts the Cockpit fired during the session (revenge, cooldown
    // breaches, size escalation, stops, overtrading). Behavioral risk signals — surface them
    // so the model weighs execution discipline, not just P/L. Omitted when none fired.
    const alerts = await this.prisma.cockpitAlert.findMany({
      where: accountIds.length
        ? { tradingDate: date, OR: [{ accountId: { in: accountIds } }, { accountId: null }] }
        : { tradingDate: date },
      orderBy: { createdAt: 'asc' },
    });
    const alertTimeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: d.timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const alertLines: string[] = alerts.length
      ? [
          '',
          'TILT / DISCIPLINE ALERTS FIRED DURING THE SESSION (behavioral risk signals from the Cockpit — weigh execution, not just P/L):',
          ...alerts.map((a) => {
            const m = (a.message ?? {}) as { data?: Record<string, unknown> };
            const acct = m.data?.account ? ` [${String(m.data.account)}]` : '';
            const ack = a.acknowledgedAt ? ' — acknowledged' : '';
            return `  [${alertTimeFmt.format(a.createdAt)}] ${a.severity.toUpperCase()} — ${ALERT_PHRASE[a.type]}${acct}${alertDetail(m.data ?? {})}${ack}`;
          }),
        ]
      : [];

    // The trader's own end-of-day wrap-up (Cockpit close-session wizard) + session
    // labels. Placed AFTER the objective data and framed as the trader's self-read:
    // the model should form its own view first, then confront the two.
    const [review, sessionTagRows] = await Promise.all([
      this.prisma.sessionReview.findUnique({ where: { tradingDate: date } }),
      this.prisma.sessionTag.findMany({ where: { tradingDate: date }, include: { tag: { select: { name: true } } } }),
    ]);
    const reviewParts: string[] = [];
    if (review?.grade) reviewParts.push(`  Self-grade on discipline/execution: ${review.grade} (A best … F worst)`);
    if (review?.goalMet)
      reviewParts.push(
        `  Did the day's focus/intention land?: ${review.goalMet}${review.goalNote?.trim() ? ` — "${review.goalNote.trim()}"` : ''}`,
      );
    if (d.plan?.premortem?.trim())
      reviewParts.push(
        `  Pre-market premortem (predicted how today could go wrong): "${d.plan.premortem.trim()}"${review?.premortemHit ? ` — did they avoid it?: ${review.premortemHit} (met = avoided)` : ''}`,
      );
    if (sessionTagRows.length)
      reviewParts.push(`  Session labels: ${sessionTagRows.map((s) => s.tag.name).join(', ')}`);
    if (review?.followedPlan?.trim()) reviewParts.push(`  Did I follow my plan?: "${review.followedPlan.trim()}"`);
    if (review?.wentWell?.trim()) reviewParts.push(`  What went well: "${review.wentWell.trim()}"`);
    if (review?.toImprove?.trim()) reviewParts.push(`  What to improve: "${review.toImprove.trim()}"`);
    if (review?.reflection?.trim()) reviewParts.push(`  Final note: "${review.reflection.trim()}"`);
    if (review?.carryForward?.trim())
      reviewParts.push(`  Carrying into next session: "${review.carryForward.trim()}"`);
    const reviewLines: string[] = reviewParts.length
      ? [
          '',
          "TRADER'S END-OF-DAY SELF-REVIEW (their own read of the session — written after the close):",
          ...reviewParts,
          '  Confront this self-assessment with the data above: where do you agree, and what is the trader not seeing?',
        ]
      : [];

    const lines: string[] = [
      `TRADING DAY ${date} (timezone ${d.timeZone})`,
      accountIds.length ? `Accounts: ${accountIds.length} selected` : 'Accounts: all',
      statusLine,
      '',
      ...intentionLines,
      ...planLines,
      'DAY STATISTICS:',
      dayStatsText(d.stats, cur),
      '',
      'LOGGED EMOTIONS BY PERIOD:',
      `  Premarket: ${d.emotions.premarket.map((t) => t.name).join(', ') || 'none'}`,
      `  Midday: ${d.emotions.midday.map((t) => t.name).join(', ') || 'none'}`,
      `  End of day: ${d.emotions.endofday.map((t) => t.name).join(', ') || 'none'}`,
      '',
      ...readinessLines,
      'TRADES IN CLOSE-TIME ORDER (closed, contract, direction, qty, net P/L, points, MFE/MAE pts, hold, entry planning, entry confidence 1–5):',
      ...dayTrades.map(
        (t) =>
          `  ${t.closedAtUtc ?? 'n/a'}  ${t.contractSymbol} ${t.direction} x${t.qtyTotal}  net ${money(t.netPnl ?? t.grossPnl, cur)}  pts ${num(t.pnlPoints)}  MFE/MAE ${num(t.mfePoints)}/${num(t.maePoints)}  hold ${dur(t.durationSec)}  entry ${planningMark(t.planning)}  ${confidenceMark(t.confidence)}`,
      ),
      // Mid-session only: the completed-day path gets a richer version (with the
      // trader's own baseline) from the EOD coach block below, so don't emit it twice.
      ...(live ? planningTally(dayTrades, cur) : []),
      ...alertLines,
      // EOD coach inputs (§5): process score for the resulting audit, a report card vs the
      // trader's own recent days, and today's playbook rule adherence. COMPLETED days only.
      ...(live ? [] : await this.buildEodCoach(date, d.timeZone, cur, d.stats.netPnl, d.fromUtc, d.toUtc)),
      ...noteLines,
      ...reviewLines,
    ];

    return { scopeKey: date, text: lines.join('\n'), images: [] };
  }

  /**
   * The pre-market briefing context. A forward-looking game plan for a session
   * that has NOT started: it fuses the trader's recent form (a trailing window, decision-unit),
   * open leaks, recurring tilt patterns, today's economic-calendar landmines, and their own
   * carry-forward / weekly focus / intention — so the coach can say where the edge has been,
   * what is most likely to trip them today, and the one thing to focus on. No trades yet.
   */
  /**
   * End-of-day coach inputs folded into the COMPLETED day context: the objective
   * PROCESS score (for the resulting audit — process vs outcome), a report card against the
   * trader's OWN recent days (best / top-decile / median P/L, where today ranks), and today's
   * playbook rule adherence (which rules were followed vs broken, so the coach can interrogate
   * the submission SMB-style). All best-effort — sections omit when there's nothing to say.
   */
  private async buildEodCoach(
    date: string,
    tz: string,
    cur: string,
    todayNet: number,
    fromUtc: string,
    toUtc: string,
  ): Promise<string[]> {
    const [execScore, trailing, tagged, impulse] = await Promise.all([
      this.cockpit.executionScore(date),
      this.prisma.trade.findMany({
        where: {
          status: 'closed',
          closedAtUtc: { gte: new Date(`${addDaysYmd(date, -90)}T00:00:00Z`), lt: new Date(`${addDaysYmd(date, 1)}T00:00:00Z`) },
        },
        select: { closedAtUtc: true, netPnl: true, grossPnl: true },
      }),
      this.prisma.trade.findMany({
        where: { status: 'closed', playbookId: { not: null }, closedAtUtc: { gte: new Date(fromUtc), lt: new Date(toUtc) } },
        select: {
          playbook: { select: { name: true } },
          ruleChecks: { select: { status: true, rule: { select: { label: true } } } },
        },
      }),
      // Impulse audit: how the trader's OWN planned/unplanned split performed today,
      // and how the unplanned rate compares to their trailing 30-day baseline.
      this.prisma.trade.findMany({
        where: {
          status: 'closed',
          closedAtUtc: { gte: new Date(`${addDaysYmd(date, -30)}T00:00:00Z`), lt: new Date(toUtc) },
        },
        select: { closedAtUtc: true, planning: true, netPnl: true, grossPnl: true },
      }),
    ]);

    const out: string[] = [];

    // Objective process grade — the resulting-audit counterpart to realized P/L.
    if (execScore) {
      const comps = execScore.components.map((c) => `${c.key} ${c.score}`).join(', ');
      out.push(
        '',
        `PROCESS (EXECUTION) SCORE — objective, separate from P/L: ${execScore.score}/100 (grade ${execScore.grade}). Components: ${comps || 'none'}.`,
        '  Do the RESULTING audit: judge process vs outcome. Green P/L on a poor process score is luck to distrust; a red day on strong process is variance to sit through.',
      );
    }

    // Report card vs the trader's own recent days (top-decile benchmark).
    const byDay = new Map<string, number>();
    for (const t of trailing) {
      if (!t.closedAtUtc) continue;
      const ymd = localPartsInTz(t.closedAtUtc.getTime(), tz).ymd;
      if (ymd === date) continue; // exclude today from the benchmark
      byDay.set(ymd, (byDay.get(ymd) ?? 0) + (decToNum(t.netPnl) ?? decToNum(t.grossPnl) ?? 0));
    }
    const totals = [...byDay.values()].sort((a, b) => a - b);
    if (totals.length >= 5) {
      const q = (p: number): number => totals[Math.min(totals.length - 1, Math.floor(p * totals.length))]!;
      const best = totals[totals.length - 1]!;
      const p90 = q(0.9);
      const median = q(0.5);
      const beaten = totals.filter((v) => v < todayNet).length;
      const pctRank = Math.round((beaten / totals.length) * 100);
      out.push(
        '',
        `YOUR OWN RECENT DAYS (last 90 days, ${totals.length} trading days) — report card vs YOURSELF:`,
        `  Best day ${money(best, cur)}  |  top-decile ${money(p90, cur)}  |  median ${money(median, cur)}.`,
        `  Today's net ${money(todayNet, cur)} ranks in your ${pctRank}th percentile of days. A top day is one at or above your top-decile line.`,
      );
    }

    // Playbook rule adherence today — the material for interrogating the submission.
    if (tagged.length) {
      const bySetup = new Map<string, { followed: string[]; broken: string[] }>();
      for (const t of tagged) {
        const name = t.playbook?.name ?? 'untitled setup';
        let e = bySetup.get(name);
        if (!e) {
          e = { followed: [], broken: [] };
          bySetup.set(name, e);
        }
        for (const c of t.ruleChecks) {
          if (c.status === 'followed') e.followed.push(c.rule.label);
          else if (c.status === 'broken') e.broken.push(c.rule.label);
        }
      }
      const lines = [...bySetup.entries()].map(([name, e]) => {
        const uniq = (xs: string[]): string => [...new Set(xs)].join('; ') || 'none';
        return `  ${name}: followed [${uniq(e.followed)}]; broke [${uniq(e.broken)}]`;
      });
      out.push(
        '',
        "TODAY'S PLAYBOOK RULE ADHERENCE (interrogate the submission — did the broken rules cost, and does the self-report hold up?):",
        ...lines,
      );
    }

    // Impulse audit — today's planned/unplanned split, benchmarked against the trader's
    // own trailing baseline so "3 impulse trades" reads as normal or alarming for THEM.
    const fromMs = new Date(fromUtc).getTime();
    const today = impulse.filter((t) => t.closedAtUtc !== null && t.closedAtUtc.getTime() >= fromMs);
    const toRow = (t: (typeof impulse)[number]) => ({
      planning: t.planning,
      netPnl: decToNum(t.netPnl),
      grossPnl: decToNum(t.grossPnl),
    });
    const tally = planningTally(today.map(toRow), cur);
    if (tally.length) {
      out.push(...tally);
      const prior = impulse.filter((t) => t.closedAtUtc !== null && t.closedAtUtc.getTime() < fromMs);
      const judged = prior.filter((t) => t.planning !== null);
      if (judged.length >= 10) {
        const rate = judged.filter((t) => t.planning === 'unplanned').length / judged.length;
        out.push(
          `  Baseline: over the prior 30 days the trader judged ${judged.length} trades, ${pct(rate)} of them unplanned. Compare today against that, not against zero.`,
        );
      }
    }

    return out;
  }

  private async buildPreflight(date: string, accountIds: string[]): Promise<BuiltContext> {
    // `date` is an ET calendar day. Reuse calendar.day for tz + today's plan/intention.
    const d = await this.calendar.day(date, accountIds);
    const tz = d.timeZone;
    const cur = d.stats.currency ?? 'USD';

    // Trailing window ending at the start of today (today has no closed trades pre-market).
    const fromYmd = addDaysYmd(date, -30);
    const q: AnalyticsQuery = {
      accountIds,
      from: `${fromYmd}T00:00:00Z`,
      to: `${date}T00:00:00Z`,
      net: true,
      unit: 'decision',
    };

    const [summary, carryRow, weeklyRow, ifThens, leaks, tiltCounts, econEvents, windowTrades, priorBriefingRows] =
      await Promise.all([
        this.analytics.summary(q),
        this.prisma.sessionReview.findFirst({
          where: { tradingDate: { lt: date }, carryForward: { not: null } },
          orderBy: { tradingDate: 'desc' },
          select: { carryForward: true, tradingDate: true },
        }),
        this.prisma.weeklyReview.findUnique({ where: { weekStart: startOfWeekYmd(date) }, select: { focus: true } }),
        this.prisma.ifThenPlan.findMany({ where: { active: true }, select: { trigger: true, response: true } }),
        this.leaks.list(fromYmd, date),
        this.prisma.cockpitAlert.groupBy({
          by: ['type'],
          where: { tradingDate: { gte: fromYmd, lt: date } },
          _count: { type: true },
        }),
        this.prisma.econEvent.findMany({
          where: { tradingDate: date, importance: { in: ['high', 'medium'] } },
          orderBy: { realDateUtc: 'asc' },
          select: { realDateUtc: true, country: true, importance: true, title: true },
        }),
        // Closed trades over the window, bucketed below into display-tz session days so the
        // "last session" is the last day actually TRADED, not `date - 1` (there are gaps).
        this.prisma.trade.findMany({
          where: {
            status: 'closed',
            closedAtUtc: { gte: new Date(`${fromYmd}T00:00:00Z`), lt: new Date(`${date}T00:00:00Z`) },
          },
          select: { closedAtUtc: true, netPnl: true, grossPnl: true },
        }),
        // Recent briefings, so the coach can hear itself repeating. Several rows can exist
        // per day (a forced refresh); ordering puts the newest of each day first.
        this.prisma.aiAnalysis.findMany({
          where: { scopeType: 'preflight', scopeKey: { lt: date } },
          orderBy: [{ scopeKey: 'desc' }, { createdAt: 'desc' }],
          take: 12,
          select: { scopeKey: true, content: true },
        }),
      ]);

    const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });

    // --- Session days actually traded, newest first (the spine of the "recent" blocks) ---
    const byDay = new Map<string, { net: number; trades: number }>();
    for (const t of windowTrades) {
      if (!t.closedAtUtc) continue;
      const ymd = localPartsInTz(t.closedAtUtc.getTime(), tz).ymd;
      if (ymd >= date) continue;
      const e = byDay.get(ymd) ?? { net: 0, trades: 0 };
      e.net += decToNum(t.netPnl) ?? decToNum(t.grossPnl) ?? 0;
      e.trades += 1;
      byDay.set(ymd, e);
    }
    const sessionDays = [...byDay.entries()]
      .map(([ymd, v]) => ({ ymd, ...v }))
      .sort((a, b) => (a.ymd < b.ymd ? 1 : -1));
    const recent = sessionDays.slice(0, 5);
    const lastDay = recent[0];

    // Per-session process scores + self-reviews for the recent block (and the last session's
    // full review, which is the lede). executionScore is the same objective grade the EOD
    // coach uses, so pre-market and post-market never disagree about how a day was executed.
    const [recentScores, recentReviews, lastAlerts] = await Promise.all([
      Promise.all(recent.map((s) => this.cockpit.executionScore(s.ymd))),
      recent.length
        ? this.prisma.sessionReview.findMany({ where: { tradingDate: { in: recent.map((s) => s.ymd) } } })
        : Promise.resolve([]),
      lastDay
        ? this.prisma.cockpitAlert.groupBy({
            by: ['type'],
            where: { tradingDate: lastDay.ymd },
            _count: { type: true },
          })
        : Promise.resolve([]),
    ]);
    const reviewByDay = new Map(recentReviews.map((r) => [r.tradingDate, r]));

    // --- Block A: the lede — what happened when they last traded, in their own words ---
    const lastLines: string[] = [];
    if (lastDay) {
      const ago = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${lastDay.ymd}T00:00:00Z`)) / 86400000);
      lastLines.push(
        `LAST SESSION ${weekday(lastDay.ymd)} ${lastDay.ymd} (${ago} calendar day${ago === 1 ? '' : 's'} ago): net ${money(lastDay.net, cur)} across ${lastDay.trades} trades.`,
      );
      const score = recentScores[0];
      if (score) lastLines.push(`  Process (execution) score: ${score.score}/100, grade ${score.grade}.`);
      if (lastAlerts.length)
        lastLines.push(
          `  Tilt alerts that fired: ${lastAlerts
            .sort((a, b) => b._count.type - a._count.type)
            .map((r) => `${r.type} ×${r._count.type}`)
            .join(', ')}.`,
        );

      const rv = reviewByDay.get(lastDay.ymd);
      if (rv) {
        const verdicts: string[] = [];
        if (rv.grade) verdicts.push(`self-graded ${rv.grade}`);
        if (rv.goalMet) verdicts.push(`the day's focus was ${rv.goalMet.toUpperCase()}`);
        if (rv.premortemHit)
          verdicts.push(
            rv.premortemHit === 'missed'
              ? 'and the failure they predicted in their premortem is exactly what happened'
              : `premortem ${rv.premortemHit}`,
          );
        if (verdicts.length) lastLines.push(`  Their own verdict: ${verdicts.join(', ')}.`);
        // Verbatim, always — these sentences are the whole reason the briefing can sound
        // like a coach who was there rather than a report generator. Quote, never paraphrase.
        const quote = (label: string, v: string | null): void => {
          const s = v?.trim();
          if (s) lastLines.push(`  In their words — ${label}: "${s}"`);
        };
        quote('how the focus went', rv.goalNote);
        quote('what went well', rv.wentWell);
        quote('what to improve', rv.toImprove);
        quote('whether they followed the plan', rv.followedPlan);
        quote('the session\'s WORST trade', rv.worstTradeNote);
        quote('the lesson carried into today', rv.carryForward);
      } else {
        lastLines.push(
          '  No self-review was logged for that session. Work from the numbers and alerts above — do NOT invent a reflection or put words in their mouth.',
        );
      }
    } else {
      lastLines.push(`No closed trades between ${fromYmd} and ${date} — the trader has not traded recently.`);
    }

    // --- Block B: the trend across recent sessions (this is what actually moves day to day) ---
    const recentLines: string[] = [];
    if (recent.length) {
      recentLines.push(
        `LAST ${recent.length} SESSION${recent.length === 1 ? '' : 'S'} (newest first) — the trend; compare it against the 30-day BACKGROUND below:`,
      );
      recent.forEach((s, i) => {
        const sc = recentScores[i];
        const rv = reviewByDay.get(s.ymd);
        const bits = [`net ${money(s.net, cur)}`, `${s.trades} trades`];
        if (sc) bits.push(`process ${sc.score}/100 (${sc.grade})`);
        if (rv?.grade) bits.push(`self-grade ${rv.grade}`);
        if (rv?.goalMet) bits.push(`focus ${rv.goalMet}`);
        recentLines.push(`  ${s.ymd} (${weekday(s.ymd)}): ${bits.join(', ')}`);
      });
      let losing = 0;
      for (const s of sessionDays) {
        if (s.net >= 0) break;
        losing += 1;
      }
      if (losing >= 2) recentLines.push(`  Losing sessions in a row, right now: ${losing}.`);
      const scored = recentScores.filter((s): s is NonNullable<typeof s> => s !== null);
      if (scored.length >= 2) {
        const avg = Math.round(scored.reduce((a, s) => a + s.score, 0) / scored.length);
        recentLines.push(`  Average process score over these sessions: ${avg}/100.`);
      }
    }

    // --- Block C: today ---
    const focus = weeklyRow?.focus?.trim();
    const intention = d.plan?.intention?.trim();
    const premortem = d.plan?.premortem?.trim();
    const carry = carryRow?.carryForward?.trim();
    const planLines: string[] = [];
    if (intention) planLines.push(`  Today's intention (already set): "${intention}"`);
    if (premortem) planLines.push(`  Today's premortem (how they predict today could go wrong): "${premortem}"`);
    if (d.plan?.bias) planLines.push(`  Planned bias: ${d.plan.bias}`);
    if (d.plan?.maxTrades !== null && d.plan?.maxTrades !== undefined)
      planLines.push(`  Self-imposed max trades: ${d.plan.maxTrades}`);
    if (focus) planLines.push(`  This week's focus: "${focus}"`);
    // Only worth repeating when it did NOT already come through the last session's review.
    if (carry && carryRow!.tradingDate !== lastDay?.ymd)
      planLines.push(`  Most recent carry-forward, from ${carryRow!.tradingDate}: "${carry}"`);
    if (ifThens.length) planLines.push(...ifThens.map((it) => `  If-then plan — ${it.trigger}: "${it.response}"`));

    const econLines: string[] = econEvents.length
      ? [
          "TODAY'S ECONOMIC CALENDAR (high/medium impact — trading into these is a risk):",
          ...econEvents.map(
            (e) => `  ${timeFmt.format(e.realDateUtc)} ${tz} — ${e.country} ${e.title} [${e.importance}]`,
          ),
        ]
      : ["TODAY'S ECONOMIC CALENDAR: no high/medium-impact events scheduled."];

    // --- Block D: background. Near-static across a 30-day window (one session moves these a
    // few percent), so it is grounding, NOT material — the prompt forbids restating it. Only
    // the extremes of each breakdown are emitted; the full group dump was pure noise here.
    const formLines: string[] = [
      `30-DAY FORM (last 30 days to ${date}, decision-level, net):`,
      summary.stats.tradeCount > 0 ? statBlockText(summary.stats, cur) : '  No closed trades in the window.',
    ];
    if (summary.stats.tradeCount > 0) {
      const dims: BreakdownDimension[] = ['playbook', 'planning', 'confidence', 'session', 'hourOfDay', 'direction'];
      for (const dim of dims) {
        const b = await this.analytics.breakdown(dim, q);
        if (!b.groups.length) continue;
        const sorted = [...b.groups].sort((x, y) => y.stats.netPnl - x.stats.netPnl);
        const fmt = (g: (typeof sorted)[number]): string =>
          `${g.label} ${money(g.stats.netPnl, cur)}/${g.stats.tradeCount}t/exp ${money(g.stats.expectancy, cur)}`;
        const best = sorted[0]!;
        const worst = sorted[sorted.length - 1]!;
        const label = `  BY ${dim}${dim === 'hourOfDay' ? ' [hour in ' + tz + ']' : ''}`;
        formLines.push(
          sorted.length === 1
            ? `${label}: ${fmt(best)}`
            : `${label} — best: ${fmt(best)}  |  worst: ${fmt(worst)}  (${sorted.length} groups total)`,
        );
      }
    }

    const openLeaks = leaks.filter((l: LeakDto) => l.status !== 'fixed');
    const leakLines: string[] = openLeaks.length
      ? [
          'OPEN LEAKS (the register — active problems to guard against; cost = net P/L of offending trades in the window):',
          ...openLeaks.map(
            (l) =>
              `  [${l.status}] ${l.title} — ${l.occurrences}× in window, cost ${money(l.costUsd, l.currency ?? cur)}${l.correction ? ` — correction: "${l.correction.trim()}"` : ''}`,
          ),
        ]
      : [];

    const tiltLines: string[] = tiltCounts.length
      ? [
          'RECURRING TILT PATTERNS (alerts fired across the 30-day window, by type):',
          ...tiltCounts
            .sort((a, b) => b._count.type - a._count.type)
            .map((r) => `  ${r.type}: ${r._count.type}`),
        ]
      : [];

    // --- Block E: what the coach already said, so it stops saying it ---
    const seen = new Set<string>();
    const priorBriefings: string[] = [];
    for (const row of priorBriefingRows) {
      const body = row.content?.trim();
      if (!body || seen.has(row.scopeKey)) continue;
      seen.add(row.scopeKey);
      priorBriefings.push(`  ${row.scopeKey}: "${clip(body.replace(/\s+/g, ' '), 400)}"`);
      if (priorBriefings.length === 3) break;
    }

    const lines: string[] = [
      `PRE-MARKET BRIEFING for ${date} (timezone ${tz})`,
      accountIds.length ? `Accounts: ${accountIds.length} selected` : 'Accounts: all',
      'SESSION STATUS: NOT STARTED — this is a forward-looking plan, not a review. No trades have been taken today.',
      '',
      '=== SINCE YOU LAST TRADED — the freshest material. Lead with this. ===',
      ...lastLines,
      ...(recentLines.length ? ['', ...recentLines] : []),
      '',
      '=== TODAY ===',
      ...econLines,
      ...(planLines.length ? ["TRADER'S PLAN FOR TODAY:", ...planLines] : []),
      '',
      '=== BACKGROUND — 30-day aggregates. The trader has read these numbers many times and they barely move from one day to the next. Do NOT restate them. Use them only to check whether something above is genuinely new, or to name a pattern the recent sessions just repeated. ===',
      ...formLines,
      ...(leakLines.length ? ['', ...leakLines] : []),
      ...(tiltLines.length ? ['', ...tiltLines] : []),
      ...(priorBriefings.length
        ? [
            '',
            '=== BRIEFINGS YOU ALREADY GAVE (up to the last 3, most recent first, each truncated) — do NOT repeat these. If a problem is still live, say plainly that it is recurring rather than presenting it as news. This is a SAMPLE, not a complete history: never count from it or date how long something has been going on ("the third morning running", "for a week now") unless a figure elsewhere in the data actually says so. ===',
            ...priorBriefings,
          ]
        : []),
    ];

    return { scopeKey: date, text: lines.join('\n'), images: [] };
  }

  private async buildAnalytics(
    scope: 'account' | 'report',
    query: AnalyticsQuery,
    providedKey?: string,
  ): Promise<BuiltContext> {
    const summary = await this.analytics.summary(query);
    const cur = summary.currency ?? 'USD';

    // The client supplies a stable scopeKey (account id, or a deterministic report
    // filter string) so history/dedupe are consistent across reloads. Fall back to a
    // server-derived key if absent.
    let scopeKey: string;
    let label: string;
    if (scope === 'account') {
      const id = query.accountIds?.[0] ?? '';
      const acc = id ? await this.prisma.account.findUnique({ where: { id }, select: { identifier: true } }) : null;
      scopeKey = providedKey || id;
      label = `ACCOUNT ${acc?.identifier ?? id}`;
    } else {
      scopeKey =
        providedKey ||
        `report:${createHash('sha256').update(JSON.stringify(this.normalizeFilter(query))).digest('hex').slice(0, 16)}`;
      label = 'REPORT';
    }

    const window = query.from || query.to ? `${query.from ?? 'beginning'} → ${query.to ?? 'now'}` : 'all time';
    const lines: string[] = [
      `${label} — ${query.net === false ? 'gross' : 'net'} basis, window ${window}${query.symbolRoot ? `, symbol ${query.symbolRoot}` : ''}`,
      '',
      'OVERVIEW:',
      statBlockText(summary.stats, cur),
    ];

    // A handful of breakdowns that drive the most useful reads.
    const dims: BreakdownDimension[] = ['symbol', 'dayOfWeek', 'hourOfDay', 'session', 'direction', 'strategyTag', 'emotionTag', 'planning', 'confidence'];
    for (const dim of dims) {
      const b = await this.analytics.breakdown(dim, query);
      if (!b.groups.length) continue;
      lines.push('', `BREAKDOWN BY ${dim} (group: net P/L, trades, win rate, profit factor, expectancy):`);
      const note =
        dim === 'dayOfWeek'
          ? ' [day index 0=Sunday]'
          : dim === 'hourOfDay'
            ? ' [hour of day in display timezone]'
            : '';
      if (note) lines.push(`  ${note.trim()}`);
      for (const g of b.groups) {
        lines.push(
          `  ${g.label}: ${money(g.stats.netPnl, cur)}, ${g.stats.tradeCount} trades, ${pct(g.stats.winRate)}, PF ${num(g.stats.profitFactor)}, exp ${money(g.stats.expectancy, cur)}`,
        );
      }
    }

    return { scopeKey, text: lines.join('\n'), images: [] };
  }

  /** Stable, order-independent representation of a report filter (for the scope key). */
  private normalizeFilter(q: AnalyticsQuery): Record<string, unknown> {
    return {
      accountIds: [...(q.accountIds ?? [])].sort(),
      symbolRoot: q.symbolRoot ?? null,
      contractSymbol: q.contractSymbol ?? null,
      from: q.from ?? null,
      to: q.to ?? null,
      net: q.net !== false,
    };
  }
}
