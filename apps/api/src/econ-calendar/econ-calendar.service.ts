import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import {
  extractInfoToken,
  buildCalendarUrl,
  parseCalendarResponse,
  normalizeEconEvents,
  econSanityCheck,
  tradingDateInTz,
  type EconEventParsed,
  type EconEventDto,
  type EconCalendarSyncStatusDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AppConfigService } from '../config/app-config.service';

/** The logged-out homepage that embeds a fresh anonymous `info` token. */
const HOMEPAGE_URL = 'https://www.financialjuice.com/home';
/** A desktop UA — the endpoints 403/behave oddly without a browser-like agent. */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
/** AppSetting key holding the last sync's health (surfaced in Settings). */
const SYNC_STATUS_KEY = 'econCalendarSync';
/** Give up on a hung request rather than stall the cron. */
const FETCH_TIMEOUT_MS = 20_000;
/**
 * How stale the last good sync must be for a boot to trigger a catch-up. The API is
 * typically shut down overnight, so the 1AM cron never fires; anything older than this
 * means "we missed a run". Restarts within the window (dev watch reloads) stay quiet.
 */
const STARTUP_STALE_MS = 4 * 60 * 60 * 1000;

async function fetchText(url: string, headers: Record<string, string>): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class EconCalendarService implements OnModuleInit {
  private readonly logger = new Logger(EconCalendarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Optional() private readonly config?: AppConfigService,
  ) {}

  private isEnabled(): boolean {
    return this.config?.econCalendarEnabled ?? true;
  }

  /**
   * Catch-up sync on boot: the machine is usually off overnight, so the 1AM cron is
   * missed and the calendar is a day stale by the morning start-up. Runs detached so a
   * slow/failing feed never delays bootstrap, and skips when a recent sync already
   * succeeded so repeated restarts don't hammer the feed.
   */
  async onModuleInit(): Promise<void> {
    if (!this.isEnabled()) {
      this.logger.log('Economic calendar sync disabled via ECON_CALENDAR_ENABLED=false');
      return;
    }
    const last = await this.status();
    const lastOkMs = last.ok && last.lastSyncedAt ? Date.parse(last.lastSyncedAt) : NaN;
    if (Number.isFinite(lastOkMs) && Date.now() - lastOkMs < STARTUP_STALE_MS) return;

    void this.sync().then((status) => {
      if (!status.ok) this.logger.warn(`Startup econ-calendar sync failed: ${status.reason}`);
    });
  }

  /**
   * Nightly refresh of the forward-looking calendar. The feed is public (anonymous
   * token), so this needs no credentials. Failures are swallowed here — `sync()`
   * records the reason and keeps the last good data.
   */
  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async scheduledSync(): Promise<void> {
    if (!this.isEnabled()) return;
    const status = await this.sync();
    if (!status.ok) this.logger.warn(`Scheduled econ-calendar sync failed: ${status.reason}`);
  }

  /**
   * Scrape → fetch → parse → filter → upsert. Fails closed: on any network/parse/sanity
   * problem the stored calendar is left untouched and the failure reason is persisted.
   * Returns the resulting sync status either way (never throws to the caller).
   */
  async sync(): Promise<EconCalendarSyncStatusDto> {
    if (!this.isEnabled()) {
      return {
        lastSyncedAt: null,
        ok: false,
        eventCount: 0,
        reason: 'Disabled via ECON_CALENDAR_ENABLED=false',
      };
    }
    try {
      const events = await this.fetchAndParse();
      const sanity = econSanityCheck(events);
      if (!sanity.ok) return this.recordStatus(false, 0, sanity.reason);

      const tz = (await this.settings.get()).displayTimezone;
      await this.persist(events, tz);
      this.logger.log(`Econ-calendar sync stored ${events.length} events`);
      return this.recordStatus(true, events.length, null);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Econ-calendar sync failed: ${reason}`);
      return this.recordStatus(false, 0, reason);
    }
  }

  /** The two-step scrape: homepage → anonymous token → GetCalendar → normalized events. */
  private async fetchAndParse(): Promise<EconEventParsed[]> {
    const html = await fetchText(HOMEPAGE_URL, { 'user-agent': USER_AGENT });
    const token = extractInfoToken(html);
    if (!token) throw new Error('anonymous info token not found on homepage (page shape changed)');

    const body = await fetchText(buildCalendarUrl(token, 0), {
      accept: 'application/json, text/javascript, */*; q=0.01',
      'content-type': 'application/json; charset=utf-8',
      origin: 'https://www.financialjuice.com',
      referer: 'https://www.financialjuice.com/',
      'user-agent': USER_AGENT,
    });
    return normalizeEconEvents(parseCalendarResponse(body));
  }

  /**
   * Upsert the fresh batch (dedupKey drives revision updates), then prune future events
   * that vanished from the feed — cancelled/rescheduled releases. Past events are kept
   * as a historical record for the day-type join.
   */
  private async persist(events: EconEventParsed[], tz: string): Promise<void> {
    const keptKeys = new Set<string>();
    for (const e of events) {
      const tradingDate = tradingDateInTz(e.realDateUtcMs, tz);
      const data = {
        extId: e.extId,
        realDateUtc: new Date(e.realDateUtcMs),
        tradingDate,
        country: e.country,
        importance: e.importance,
        typeId: e.typeId,
        title: e.title,
        forecast: e.forecast,
        previous: e.previous,
        actual: e.actual,
        revision: e.revision,
        syncedAt: new Date(),
      };
      await this.prisma.econEvent.upsert({
        where: { dedupKey: e.dedupKey },
        create: { dedupKey: e.dedupKey, ...data },
        update: data,
      });
      keptKeys.add(e.dedupKey);
    }
    // Drop stale FUTURE events no longer advertised (a cancelled release). The feed's
    // earliest event bounds the prune window so we never touch older history.
    const earliestMs = Math.min(...events.map((e) => e.realDateUtcMs));
    await this.prisma.econEvent.deleteMany({
      where: { realDateUtc: { gte: new Date(earliestMs) }, dedupKey: { notIn: [...keptKeys] } },
    });
  }

  private async recordStatus(ok: boolean, eventCount: number, reason: string | null): Promise<EconCalendarSyncStatusDto> {
    const status: EconCalendarSyncStatusDto = { lastSyncedAt: new Date().toISOString(), ok, eventCount, reason };
    const value = status as unknown as Prisma.InputJsonValue;
    await this.prisma.appSetting.upsert({
      where: { key: SYNC_STATUS_KEY },
      create: { key: SYNC_STATUS_KEY, value },
      update: { value },
    });
    return status;
  }

  /** Last sync's health for the Settings panel; a never-synced default when absent. */
  async status(): Promise<EconCalendarSyncStatusDto> {
    const row = await this.prisma.appSetting.findUnique({ where: { key: SYNC_STATUS_KEY } });
    return (row?.value as EconCalendarSyncStatusDto | undefined) ?? { lastSyncedAt: null, ok: false, eventCount: 0, reason: null };
  }

  /** Events attributed to ET days in `[from, to]` (inclusive), chronological. For reports/day view. */
  async forDateRange(from: string, to: string): Promise<EconEventDto[]> {
    const rows = await this.prisma.econEvent.findMany({
      where: { tradingDate: { gte: from, lte: to } },
      orderBy: { realDateUtc: 'asc' },
    });
    return rows.map(toDto);
  }

  /** Upcoming high-importance releases (instant > now), for the cockpit countdown. */
  async upcoming(limit = 10, highOnly = true): Promise<EconEventDto[]> {
    const rows = await this.prisma.econEvent.findMany({
      where: { realDateUtc: { gt: new Date() }, ...(highOnly ? { importance: 'high' } : {}) },
      orderBy: { realDateUtc: 'asc' },
      take: limit,
    });
    return rows.map(toDto);
  }
}

function toDto(row: {
  id: string;
  realDateUtc: Date;
  tradingDate: string;
  country: string;
  importance: string;
  typeId: number;
  title: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  revision: string | null;
}): EconEventDto {
  return {
    id: row.id,
    realDateUtc: row.realDateUtc.toISOString(),
    tradingDate: row.tradingDate,
    country: row.country,
    importance: row.importance as 'high' | 'medium',
    typeId: row.typeId,
    title: row.title,
    forecast: row.forecast,
    previous: row.previous,
    actual: row.actual,
    revision: row.revision,
  };
}
