import { existsSync } from 'node:fs';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type DayType } from '@prisma/client';
import {
  classifyDayType,
  rthSessionBoundsUtc,
  DEFAULT_DAY_TYPE_THRESHOLDS,
  type DayTypeBar,
  type DayTypeDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { decToNum, decToNumReq } from '../common/decimal';
import { readBarsFromParquet } from '../market-data/parquet-reader';

/** Trailing daily true ranges used for the vol-regime percentile + gap ATR. */
const ATR_HISTORY_DAYS = 20;

@Injectable()
export class DayTypeService {
  private readonly logger = new Logger(DayTypeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Nightly, an hour after the econ-calendar refresh so the folded-in flags are fresh. */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async scheduledSync(): Promise<void> {
    try {
      await this.computeMissing();
    } catch (err) {
      this.logger.warn(`Scheduled day-type sync failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Classify one ET trading day from its reference contract's RTH session and upsert it.
   * Returns null (and stores nothing) when there's no ready market data or too few bars
   * to say anything — a normal outcome, never a fake row. `priorClose` and the ATR
   * history come from already-computed earlier days, so a full backfill must run in
   * ascending date order.
   */
  async computeDay(tradingDate: string): Promise<DayTypeDto | null> {
    const tz = (await this.settings.get()).displayTimezone;

    // Reference contract = the most-populated ready session for the day (1s sessions
    // carry ~20k+ bars vs ~390–1,380 for 1m, so sorting by rowCount desc naturally prefers
    // the finest resolution and front-month liquidity).
    const file = await this.prisma.marketDataFile.findFirst({
      where: { tradingDate, status: 'ready', filePath: { not: null } },
      orderBy: { rowCount: 'desc' },
    });
    if (!file?.filePath || !existsSync(file.filePath)) return null;

    let bars: DayTypeBar[];
    try {
      bars = await readBarsFromParquet(file.filePath);
    } catch (err) {
      this.logger.warn(`day-type ${tradingDate}: failed to read ${file.filePath}: ${String(err)}`);
      return null;
    }

    // Scope to the RTH cash session (exact window, no buffer) — where "gap", "range" and
    // trend/chop are meaningful for the equity index.
    const { fromMs, toMs } = rthSessionBoundsUtc(tradingDate, tz, 0);
    const rthBars = bars.filter((b) => b.timeUtcMs >= fromMs && b.timeUtcMs < toMs);

    const prior = await this.prisma.dayType.findFirst({
      where: { tradingDate: { lt: tradingDate } },
      orderBy: { tradingDate: 'desc' },
    });
    const priorClose = prior ? decToNumReq(prior.close) : null;

    const historyRows = await this.prisma.dayType.findMany({
      where: { tradingDate: { lt: tradingDate } },
      orderBy: { tradingDate: 'desc' },
      take: ATR_HISTORY_DAYS,
      select: { trueRange: true },
    });
    const atrHistory = historyRows.map((r) => decToNumReq(r.trueRange));

    const result = classifyDayType(rthBars, { priorClose, atrHistory });
    if (!result) return null;

    // Fold in the econ-calendar feed for the same ET day.
    const events = await this.prisma.econEvent.findMany({
      where: { tradingDate },
      orderBy: { realDateUtc: 'asc' },
      select: { importance: true, country: true, title: true },
    });
    const econHigh = events.filter((e) => e.importance === 'high').length;
    const econMed = events.filter((e) => e.importance === 'medium').length;
    const econFlags = events.filter((e) => e.importance === 'high').map((e) => `${e.country}: ${e.title}`);

    const data = {
      contract: file.contractSymbol,
      open: new Prisma.Decimal(result.open),
      high: new Prisma.Decimal(result.high),
      low: new Prisma.Decimal(result.low),
      close: new Prisma.Decimal(result.close),
      priorClose: priorClose === null ? null : new Prisma.Decimal(priorClose),
      rangePoints: new Prisma.Decimal(result.rangePoints),
      netMovePoints: new Prisma.Decimal(result.netMovePoints),
      trueRange: new Prisma.Decimal(result.trueRange),
      closeLocation: result.closeLocation,
      efficiencyRatio: result.efficiencyRatio,
      structure: result.structure,
      volRegime: result.volRegime,
      atrPercentile: result.atrPercentile,
      gapPoints: result.gapPoints === null ? null : new Prisma.Decimal(result.gapPoints),
      gapAtr: result.gapAtr,
      gapClass: result.gapClass,
      econHigh,
      econMed,
      econFlags,
      computedAt: new Date(),
    };
    const row = await this.prisma.dayType.upsert({
      where: { tradingDate },
      create: { tradingDate, ...data },
      update: data,
    });
    return toDto(row);
  }

  /**
   * Recompute every ET day that has ready market data, in ascending order so each day's
   * prior-close + ATR history are already in place. Idempotent. Returns the count stored.
   */
  async backfill(): Promise<{ computed: number; skipped: number }> {
    const dates = await this.prisma.marketDataFile.findMany({
      where: { status: 'ready', filePath: { not: null } },
      distinct: ['tradingDate'],
      orderBy: { tradingDate: 'asc' },
      select: { tradingDate: true },
    });
    let computed = 0;
    let skipped = 0;
    for (const { tradingDate } of dates) {
      const r = await this.computeDay(tradingDate);
      if (r) computed += 1;
      else skipped += 1;
    }
    this.logger.log(`day-type backfill: ${computed} computed, ${skipped} skipped (no data / too few bars)`);
    return { computed, skipped };
  }

  /**
   * Incremental pass for the nightly job: classify any ready day that has no row yet,
   * then recompute the two most-recent ready days (their data may have upgraded from a
   * provisional SierraChart read to final Databento, and yesterday's econ actuals land).
   */
  async computeMissing(): Promise<{ computed: number }> {
    const ready = await this.prisma.marketDataFile.findMany({
      where: { status: 'ready', filePath: { not: null } },
      distinct: ['tradingDate'],
      orderBy: { tradingDate: 'asc' },
      select: { tradingDate: true },
    });
    const readyDates = ready.map((r) => r.tradingDate);
    const existing = new Set(
      (await this.prisma.dayType.findMany({ select: { tradingDate: true } })).map((r) => r.tradingDate),
    );
    const recent = new Set(readyDates.slice(-2));
    const todo = readyDates.filter((d) => !existing.has(d) || recent.has(d));
    let computed = 0;
    for (const date of todo) if (await this.computeDay(date)) computed += 1;
    if (computed) this.logger.log(`day-type nightly: (re)computed ${computed} day(s)`);
    return { computed };
  }

  /** DayType rows for a set of ET days, as a `tradingDate → dto` map (analytics join). */
  async mapForDates(dates: readonly string[]): Promise<Map<string, DayTypeDto>> {
    if (dates.length === 0) return new Map();
    const rows = await this.prisma.dayType.findMany({ where: { tradingDate: { in: [...new Set(dates)] } } });
    return new Map(rows.map((r) => [r.tradingDate, toDto(r)]));
  }

  /**
   * Per-day ATR in points (trailing mean of the prior `ATR_HISTORY_DAYS` true ranges),
   * for the requested ET days — the same "ATR at entry" the day-type engine uses for its
   * gap/vol readings. Powers the E-ratio curve's normalization. A day with
   * too little history (below `minAtrHistory`) or no DayType row maps to null (excluded,
   * never zeroed). Prior-day-only history keeps it point-in-time (known at the trade's open).
   */
  async atrByDate(dates: readonly string[]): Promise<Map<string, number | null>> {
    const want = new Set(dates);
    if (want.size === 0) return new Map();
    const maxDate = [...want].sort().at(-1)!;
    const rows = await this.prisma.dayType.findMany({
      where: { tradingDate: { lte: maxDate } },
      orderBy: { tradingDate: 'asc' },
      select: { tradingDate: true, trueRange: true },
    });
    const trs = rows.map((r) => decToNumReq(r.trueRange));
    const minHistory = DEFAULT_DAY_TYPE_THRESHOLDS.minAtrHistory;
    const out = new Map<string, number | null>();
    for (let i = 0; i < rows.length; i += 1) {
      const date = rows[i]!.tradingDate;
      if (!want.has(date)) continue;
      const window = trs.slice(Math.max(0, i - ATR_HISTORY_DAYS), i); // strictly prior days
      out.set(date, window.length >= minHistory ? window.reduce((s, v) => s + v, 0) / window.length : null);
    }
    for (const date of want) if (!out.has(date)) out.set(date, null); // no DayType row at all
    return out;
  }

  /** Count + newest classified day, for the Settings panel. */
  async status(): Promise<{ count: number; latestDate: string | null }> {
    const [count, latest] = await Promise.all([
      this.prisma.dayType.count(),
      this.prisma.dayType.findFirst({ orderBy: { tradingDate: 'desc' }, select: { tradingDate: true } }),
    ]);
    return { count, latestDate: latest?.tradingDate ?? null };
  }

  /** DayType rows attributed to ET days in `[from, to]`, chronological (for a day view). */
  async forRange(from: string, to: string): Promise<DayTypeDto[]> {
    const rows = await this.prisma.dayType.findMany({
      where: { tradingDate: { gte: from, lte: to } },
      orderBy: { tradingDate: 'asc' },
    });
    return rows.map(toDto);
  }
}

function toDto(r: DayType): DayTypeDto {
  return {
    tradingDate: r.tradingDate,
    contract: r.contract,
    open: decToNumReq(r.open),
    high: decToNumReq(r.high),
    low: decToNumReq(r.low),
    close: decToNumReq(r.close),
    priorClose: decToNum(r.priorClose),
    rangePoints: decToNumReq(r.rangePoints),
    netMovePoints: decToNumReq(r.netMovePoints),
    trueRange: decToNumReq(r.trueRange),
    closeLocation: r.closeLocation,
    efficiencyRatio: r.efficiencyRatio,
    structure: r.structure as DayTypeDto['structure'],
    volRegime: r.volRegime as DayTypeDto['volRegime'],
    atrPercentile: r.atrPercentile,
    gapPoints: decToNum(r.gapPoints),
    gapAtr: r.gapAtr,
    gapClass: r.gapClass as DayTypeDto['gapClass'],
    econHigh: r.econHigh,
    econMed: r.econMed,
    econFlags: r.econFlags,
  };
}
