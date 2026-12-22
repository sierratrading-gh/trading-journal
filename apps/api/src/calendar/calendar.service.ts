import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  computeCalendarDay,
  dayBoundsUtc,
  monthGridDates,
  tradingDateInTz,
  DAY_PERIODS,
  type CalendarContractWindowDto,
  type CalendarDayCellDto,
  type CalendarDayDto,
  type CalendarDayTradeInput,
  type CalendarMonthDto,
  type ChartMarkerDto,
  type DayNoteDto,
  type DayPeriod,
  type DayPlanDto,
  type Side,
  type TagDto,
} from '@trading-journal/shared';
import type { DayNote, DayPlan, Tag } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { MarketDataService } from '../market-data/market-data.service';
import { AppException } from '../common/app-error';
import { buildAccountDayStates } from '../common/account-day-state';
import { decToNum, decToNumReq } from '../common/decimal';

/** Round money to whole cents, killing float-summation noise. */
function r2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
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

function toDayNoteDto(n: DayNote): DayNoteDto {
  return { id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), updatedAt: n.updatedAt.toISOString() };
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

/** Empty per-period emotion map ({ premarket: [], midday: [], endofday: [] }). */
function emptyEmotions(): Record<DayPeriod, TagDto[]> {
  return DAY_PERIODS.reduce(
    (acc, p) => ({ ...acc, [p]: [] }),
    {} as Record<DayPeriod, TagDto[]>,
  );
}

/** A trade's realized P/L: net when commission data is present, else gross. */
function realizedPnl(netPnl: Prisma.Decimal | null, grossPnl: Prisma.Decimal | null): number {
  return decToNum(netPnl) ?? decToNum(grossPnl) ?? 0;
}

type LinkRow = { execution: { side: Side; qty: number; price: Prisma.Decimal; execTimeUtc: Date } };

@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly marketData: MarketDataService,
  ) {}

  /** The user's configured display timezone (DB setting, env fallback). */
  private async timeZone(): Promise<string> {
    return (await this.settings.get()).displayTimezone;
  }

  /**
   * Per-day realized P/L for the visible month grid (incl. adjacent-month days),
   * aggregated by close-day in the display timezone. Returns only days that have
   * at least one closed trade in the selected accounts.
   */
  async month(month: string, accountIds: string[], weekStartsOn: 0 | 1): Promise<CalendarMonthDto> {
    const timeZone = await this.timeZone();
    const dates = monthGridDates(month, weekStartsOn);
    const gridStart = dates[0]!;
    const gridEnd = dates[dates.length - 1]!;

    const fromMs = dayBoundsUtc(gridStart, timeZone).fromMs;
    const toMs = dayBoundsUtc(gridEnd, timeZone).toMs;

    const trades = await this.prisma.trade.findMany({
      where: {
        // Empty selection ⇒ no account filter ⇒ all accounts (matches the trades
        // list). The UI treats "nothing selected" as "all accounts" by default.
        ...(accountIds.length ? { accountId: { in: accountIds } } : {}),
        status: 'closed',
        closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) },
      },
      select: {
        closedAtUtc: true,
        netPnl: true,
        grossPnl: true,
        qtyTotal: true,
        rMultiple: true,
        riskSource: true,
        instrument: { select: { currency: true } },
      },
    });

    const cells = new Map<string, CalendarDayCellDto>();
    let currency: string | null = null;
    for (const t of trades) {
      if (!t.closedAtUtc) continue;
      currency ??= t.instrument.currency;
      const date = tradingDateInTz(t.closedAtUtc.getTime(), timeZone);
      let cell = cells.get(date);
      if (!cell) {
        cell = { date, netPnl: 0, grossPnl: 0, tradeCount: 0, wins: 0, losses: 0, profitSum: 0, lossSum: 0, volume: 0, openTradeCount: 0, netR: null, ratedTrades: 0, estimatedTrades: 0 };
        cells.set(date, cell);
      }
      const net = realizedPnl(t.netPnl, t.grossPnl);
      cell.netPnl += net;
      cell.grossPnl += decToNum(t.grossPnl) ?? 0;
      cell.tradeCount += 1;
      cell.volume += t.qtyTotal;
      if (net > 0) {
        cell.wins += 1;
        cell.profitSum += net;
      } else if (net < 0) {
        cell.losses += 1;
        cell.lossSum += -net;
      }
      // Trades with no risk denominator have no R, so they sit out the day's total rather
      // than counting as 0R — `ratedTrades` carries that coverage to the UI. Size-weighted
      // (× qtyTotal): a day total has to move with the dollars, and per-trade R divides
      // size out. See the note on computeCalendarDay.
      const r = decToNum(t.rMultiple);
      if (r !== null) {
        cell.netR = (cell.netR ?? 0) + r * t.qtyTotal;
        cell.ratedTrades += 1;
        // A modelled denominator still counts toward the day's R, but it's counted
        // separately so the grid can mark a total that leans on a counterfactual.
        if (t.riskSource === 'estimated') cell.estimatedTrades += 1;
      }
    }

    // Live/open positions opened within the grid — surfaced as a per-day "N open"
    // marker (esp. today), bucketed by opened-day. A day with only open trades still
    // gets a cell (zero realized P/L).
    const openTrades = await this.prisma.trade.findMany({
      where: {
        ...(accountIds.length ? { accountId: { in: accountIds } } : {}),
        status: 'open',
        openedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) },
      },
      select: { openedAtUtc: true, instrument: { select: { currency: true } } },
    });
    for (const t of openTrades) {
      currency ??= t.instrument.currency;
      const date = tradingDateInTz(t.openedAtUtc.getTime(), timeZone);
      let cell = cells.get(date);
      if (!cell) {
        cell = { date, netPnl: 0, grossPnl: 0, tradeCount: 0, wins: 0, losses: 0, profitSum: 0, lossSum: 0, volume: 0, openTradeCount: 0, netR: null, ratedTrades: 0, estimatedTrades: 0 };
        cells.set(date, cell);
      }
      cell.openTradeCount += 1;
    }

    const days = [...cells.values()]
      .map((c) => ({
        ...c,
        netPnl: r2(c.netPnl),
        grossPnl: r2(c.grossPnl),
        profitSum: r2(c.profitSum),
        lossSum: r2(c.lossSum),
        netR: c.netR === null ? null : r2(c.netR),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    // The grid includes leading/trailing days from adjacent months (shown dimmed). The
    // header total is "this month", so sum only the in-month days — not the whole grid.
    const inMonth = days.filter((d) => d.date.slice(0, 7) === month);
    const ratedInMonth = inMonth.reduce((s, d) => s + d.ratedTrades, 0);

    return {
      month,
      timeZone,
      gridStart,
      gridEnd,
      days,
      totalNetPnl: r2(inMonth.reduce((s, d) => s + d.netPnl, 0)),
      totalTrades: inMonth.reduce((s, d) => s + d.tradeCount, 0),
      totalR: ratedInMonth > 0 ? r2(inMonth.reduce((s, d) => s + (d.netR ?? 0), 0)) : null,
      totalEstimatedTrades: inMonth.reduce((s, d) => s + d.estimatedTrades, 0),
      currency,
    };
  }

  /**
   * Day-detail payload: stats + cumulative realized-P/L curve (run-up/run-down)
   * over the day's closed trades, plus one chart window per contract traded.
   * Returns the half-open day bounds so the client trades table filters on the
   * identical window the stats describe.
   */
  async day(date: string, accountIds: string[]): Promise<CalendarDayDto> {
    // The whole settings object, not just the timezone: the account cards resolve their
    // daily stop against the Cockpit's global default.
    const settings = await this.settings.get();
    const timeZone = settings.displayTimezone;
    const { fromMs, toMs } = dayBoundsUtc(date, timeZone);
    const fromUtc = new Date(fromMs).toISOString();
    const toUtc = new Date(toMs).toISOString();

    // Emotions, notes and the readiness gate are journalled per calendar day
    // regardless of trades (e.g. pre-market).
    const emotions = await this.loadDayEmotions(date);
    const notes = await this.loadDayNotes(date);
    const readiness = await this.loadDayReadiness(date);
    const planRow = await this.prisma.dayPlan.findUnique({ where: { tradingDate: date } });
    const plan = planRow ? toDayPlanDto(planRow) : null;

    const base: CalendarDayDto = {
      date,
      timeZone,
      fromUtc,
      toUtc,
      stats: { ...computeCalendarDay([]).stats, currency: null },
      pnlCurve: [],
      contracts: [],
      accounts: [],
      emotions,
      notes,
      readiness,
      plan,
    };
    const trades = await this.prisma.trade.findMany({
      where: {
        // Empty selection ⇒ all accounts (the day view defaults to all accounts).
        ...(accountIds.length ? { accountId: { in: accountIds } } : {}),
        status: 'closed',
        closedAtUtc: { gte: new Date(fromMs), lt: new Date(toMs) },
      },
      include: {
        instrument: true,
        executionLinks: { include: { execution: true }, orderBy: { ordinal: 'asc' } },
      },
      orderBy: { closedAtUtc: 'asc' },
    });
    if (trades.length === 0) return base;

    const currency = trades[0]!.instrument.currency;

    const inputs: CalendarDayTradeInput[] = trades.map((t) => ({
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
    }));
    const { stats, curve } = computeCalendarDay(inputs);

    // Per-account cards, built by the same helper the Cockpit rail uses: realized P/L, the
    // day's P/L peak with the open position counted (the trailing-drawdown high-water mark),
    // and the daily-stop lockout. Only accounts that traded appear — the trades query is
    // already narrowed to the selected ones.
    const accountRows = await this.prisma.account.findMany({
      select: { id: true, identifier: true, dailyMaxLossUsd: true },
    });
    const defaultStop = settings.cockpit.defaultDailyMaxLossUsd;
    const stopByAccount = new Map<string, number | null>(
      accountRows.map((a) => [a.id, decToNum(a.dailyMaxLossUsd) ?? defaultStop]),
    );
    const accounts = buildAccountDayStates(accountRows, trades, stopByAccount);

    // Group by contract; bars per contract span the day (extended back for overnight entries).
    const byContract = new Map<string, typeof trades>();
    for (const t of trades) {
      const group = byContract.get(t.contractSymbol);
      if (group) group.push(t);
      else byContract.set(t.contractSymbol, [t]);
    }

    const contracts: CalendarContractWindowDto[] = [];
    for (const [contractSymbol, group] of byContract) {
      const markers = group
        .flatMap((t) => this.markersFromLinks(t.executionLinks))
        .sort((a, b) => a.time - b.time);
      const minOpen = Math.min(...group.map((t) => t.openedAtUtc.getTime()));
      const rangeFrom = Math.min(fromMs, minOpen);
      const market = await this.marketData.buildRangeWindowDto(contractSymbol, rangeFrom, toMs);
      contracts.push({
        contractSymbol,
        symbolRoot: group[0]!.instrument.symbolRoot,
        tickSize: decToNumReq(group[0]!.instrument.tickSize),
        tradeCount: group.length,
        markers,
        market,
      });
    }
    contracts.sort((a, b) => b.tradeCount - a.tradeCount);

    return { date, timeZone, fromUtc, toUtc, stats: { ...stats, currency }, pnlCurve: curve, contracts, accounts, emotions, notes, readiness, plan };
  }

  /** Emotion tags logged for a day, grouped by period (alphabetical within each). */
  private async loadDayEmotions(date: string): Promise<Record<DayPeriod, TagDto[]>> {
    const rows = await this.prisma.dayEmotion.findMany({
      where: { tradingDate: date },
      include: { tag: true },
    });
    const out = emptyEmotions();
    for (const r of rows) out[r.period as DayPeriod].push(toTagDto(r.tag));
    for (const p of DAY_PERIODS) out[p].sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /**
   * Replace the emotion tags logged for one (day, period). Validates every id
   * exists and is an emotion tag; mirrors TagsService.setTradeTags. Returns the
   * period's tags, alphabetized.
   */
  async setDayEmotions(date: string, period: DayPeriod, tagIds: string[]): Promise<TagDto[]> {
    const unique = [...new Set(tagIds)];
    if (unique.length > 0) {
      const tags = await this.prisma.tag.findMany({ where: { id: { in: unique } } });
      if (tags.length !== unique.length) throw AppException.of('error.notFound', { resource: 'tag' }, 404);
      if (tags.some((t) => t.type !== 'emotion'))
        throw AppException.of('error.validation', { field: 'tagId' }, 422);
    }

    await this.prisma.$transaction([
      this.prisma.dayEmotion.deleteMany({ where: { tradingDate: date, period } }),
      ...(unique.length > 0
        ? [this.prisma.dayEmotion.createMany({ data: unique.map((tagId) => ({ tradingDate: date, period, tagId })) })]
        : []),
    ]);

    const links = await this.prisma.dayEmotion.findMany({
      where: { tradingDate: date, period },
      include: { tag: true },
    });
    return links.map((l) => toTagDto(l.tag)).sort((a, b) => a.name.localeCompare(b.name));
  }

  // --- Mental readiness gate (per-day go/no-go checklist state) --------------

  /** Ids of the readiness checks marked done for a day (the list itself is served by ReadinessService). */
  private async loadDayReadiness(date: string): Promise<string[]> {
    const rows = await this.prisma.dayReadinessCheck.findMany({
      where: { tradingDate: date },
      select: { checkId: true },
    });
    return rows.map((r) => r.checkId);
  }

  /**
   * Replace the set of readiness checks marked done for a day (atomic, mirrors
   * setDayEmotions). Validates every id is a real check. Returns the checked ids.
   */
  async setDayReadiness(date: string, checkIds: string[]): Promise<string[]> {
    const unique = [...new Set(checkIds)];
    if (unique.length > 0) {
      const found = await this.prisma.readinessCheck.count({ where: { id: { in: unique } } });
      if (found !== unique.length) throw AppException.of('error.notFound', { resource: 'readinessCheck' }, 404);
    }

    await this.prisma.$transaction([
      this.prisma.dayReadinessCheck.deleteMany({ where: { tradingDate: date } }),
      ...(unique.length > 0
        ? [this.prisma.dayReadinessCheck.createMany({ data: unique.map((checkId) => ({ tradingDate: date, checkId })) })]
        : []),
    ]);

    return this.loadDayReadiness(date);
  }

  // --- Day notes (per-day journal log, shared across accounts) --------------

  /** Notes logged for a day, newest first (the card reverses to read top-to-bottom). */
  private async loadDayNotes(date: string): Promise<DayNoteDto[]> {
    const rows = await this.prisma.dayNote.findMany({
      where: { tradingDate: date },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toDayNoteDto);
  }

  async addDayNote(date: string, body: string): Promise<DayNoteDto> {
    const text = body.trim();
    if (!text) throw AppException.of('error.validation', { field: 'body' }, 422);
    const note = await this.prisma.dayNote.create({ data: { tradingDate: date, body: text } });
    return toDayNoteDto(note);
  }

  async updateDayNote(date: string, noteId: string, body: string): Promise<DayNoteDto> {
    const note = await this.prisma.dayNote.findUnique({ where: { id: noteId } });
    if (!note || note.tradingDate !== date) throw AppException.of('error.notFound', { resource: 'note' }, 404);
    const text = body.trim();
    if (!text) throw AppException.of('error.validation', { field: 'body' }, 422);
    const updated = await this.prisma.dayNote.update({ where: { id: noteId }, data: { body: text } });
    return toDayNoteDto(updated);
  }

  async deleteDayNote(date: string, noteId: string): Promise<void> {
    const note = await this.prisma.dayNote.findUnique({ where: { id: noteId } });
    if (!note || note.tradingDate !== date) throw AppException.of('error.notFound', { resource: 'note' }, 404);
    await this.prisma.dayNote.delete({ where: { id: noteId } });
  }

  /**
   * Entry/exit markers for one flat-to-flat trade. The running position starts
   * flat within a single trade, so a fill that grows |position| is an entry and a
   * fill that shrinks it is an exit (mirrors TradesService.detail). Computed per
   * trade — never across concatenated trades — so kinds are labelled correctly.
   */
  private markersFromLinks(links: LinkRow[]): ChartMarkerDto[] {
    let position = 0;
    const markers: ChartMarkerDto[] = [];
    for (const link of links) {
      const e = link.execution;
      const signed = e.side === 'buy' ? e.qty : -e.qty;
      const prevAbs = Math.abs(position);
      position += signed;
      const kind: 'entry' | 'exit' = Math.abs(position) >= prevAbs ? 'entry' : 'exit';
      markers.push({
        time: Math.floor(e.execTimeUtc.getTime() / 1000),
        side: e.side,
        kind,
        qty: e.qty,
        price: decToNumReq(e.price),
      });
    }
    return markers;
  }
}
