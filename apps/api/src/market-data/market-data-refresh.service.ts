import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  DEFAULT_DISPLAY_TIMEZONE,
  DEFAULT_MARKET_DATA_CONFIG,
  resolvePostExitCutoffUtc,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { EventsService } from '../events/events.service';
import { MarketDataService } from './market-data.service';

interface ActiveSessionRefresh {
  contract: string;
  date: string;
  cutoffMs: number;
  timer: NodeJS.Timeout;
}

/**
 * Post-close & session-end bar refresh. A live close fetches its session bars
 * immediately, so the file ends around the exit. To keep charts and post-exit MFE/MAE
 * updating for runners through the configured session cutoff (default RTH close 16:00 ET),
 * this service refreshes each active contract-day periodically (every `refreshDelayMin`,
 * default 30 min) until right after the latest trade's cutoff passes, and runs explicit
 * sweeps after the RTH close (16:05 ET) and Globex close (17:10 ET).
 */
@Injectable()
export class MarketDataRefreshService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MarketDataRefreshService.name);
  private readonly sessions = new Map<string, ActiveSessionRefresh>();
  /** Serializes refreshes so timers and the sweep never spawn parallel fetchers. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly marketData: MarketDataService,
    private readonly events: EventsService,
  ) {}

  /**
   * Boot catch-up, detached so it never delays startup: complete settled sessions left
   * cut off (missed 17:10 sweep), and re-arm timers for today's trades whose post-exit
   * cutoff has not yet passed.
   */
  onApplicationBootstrap(): void {
    void this.sweep();
    void this.rearm().catch((err) => this.logger.error(`Re-arming refresh timers failed: ${String(err)}`));
  }

  onModuleDestroy(): void {
    for (const s of this.sessions.values()) clearTimeout(s.timer);
    this.sessions.clear();
  }

  /**
   * (Re)arm periodic refreshes for the market a trade just closed on until its
   * post-exit session cutoff passes.
   */
  async schedule(contractSymbol: string, closedAt: Date): Promise<void> {
    const [day] = await this.marketData.planTradingDays([{ contractSymbol, execTimeUtc: closedAt }]);
    if (!day) return;

    const md = this.config.marketDataConfig ?? DEFAULT_MARKET_DATA_CONFIG;
    const cutoffMs = resolvePostExitCutoffUtc(
      closedAt.getTime(),
      { rth: md.postExitCutoffRth, globex: md.postExitCutoffGlobex },
      this.config.exchangeTimezone ?? DEFAULT_DISPLAY_TIMEZONE,
    );

    const key = `${day.contract}|${day.date}`;
    const existing = this.sessions.get(key);
    const effectiveCutoffMs = existing ? Math.max(existing.cutoffMs, cutoffMs) : cutoffMs;
    if (existing) clearTimeout(existing.timer);

    const wait = Math.max(0, closedAt.getTime() + this.config.marketDataRefreshDelayMs - Date.now());
    this.armTimer(key, day.contract, day.date, effectiveCutoffMs, wait);
  }

  private armTimer(
    key: string,
    contract: string,
    date: string,
    cutoffMs: number,
    waitMs: number,
  ): void {
    const timer = setTimeout(() => {
      this.sessions.delete(key);
      void this.enqueue(async () => {
        const status = await this.marketData.refreshContractDay(contract, date);
        this.logger.log(`Post-close refresh ${contract} ${date}: ${status}`);
        if (status === 'ready') this.events.emit({ kind: 'trade.updated' });

        // Keep refreshing periodically until the session cutoff + 1 min buffer has passed.
        const now = Date.now();
        const intervalMs = Math.max(60_000, this.config.marketDataRefreshDelayMs);
        if (now < cutoffMs + 60_000) {
          const nextWait = Math.min(intervalMs, Math.max(60_000, cutoffMs + 60_000 - now));
          this.armTimer(key, contract, date, cutoffMs, nextWait);
        }
      });
    }, waitMs);
    timer.unref();
    this.sessions.set(key, { contract, date, cutoffMs, timer });
  }

  /** Right after RTH close (16:00 ET): settle post-exit MFE/MAE for today's RTH-cutoff trades. */
  @Cron('5 16 * * 1-5', { timeZone: 'America/New_York' })
  async rthCloseSweep(): Promise<void> {
    await this.enqueue(async () => {
      const activeContracts = new Map<string, { contract: string; date: string }>();
      for (const s of this.sessions.values()) {
        activeContracts.set(`${s.contract}|${s.date}`, { contract: s.contract, date: s.date });
      }
      // Also catch any same-day closed trades from DB even if timers weren't in memory.
      const since = new Date(Date.now() - 24 * 60 * 60_000);
      const recent = await this.prisma.trade.findMany({
        where: { status: 'closed', closedAtUtc: { gte: since } },
        select: { contractSymbol: true, closedAtUtc: true },
      });
      const planned = await this.marketData.planTradingDays(
        recent
          .filter((t): t is { contractSymbol: string; closedAtUtc: Date } => t.closedAtUtc !== null)
          .map((t) => ({ contractSymbol: t.contractSymbol, execTimeUtc: t.closedAtUtc })),
      );
      for (const p of planned) activeContracts.set(`${p.contract}|${p.date}`, p);

      let refreshed = 0;
      for (const { contract, date } of activeContracts.values()) {
        const status = await this.marketData.refreshContractDay(contract, date);
        if (status === 'ready') refreshed += 1;
      }
      if (refreshed > 0) this.events.emit({ kind: 'trade.updated' });
    });
  }

  /** Right after the Globex close (17:00 ET): complete every session read mid-day. */
  @Cron('10 17 * * 0-5', { timeZone: 'America/New_York' })
  async scheduledSweep(): Promise<void> {
    await this.sweep();
  }

  private async sweep(): Promise<void> {
    await this.enqueue(async () => {
      const n = await this.marketData.refreshProvisional();
      if (n > 0) this.events.emit({ kind: 'trade.updated' });
    });
  }

  private async rearm(): Promise<void> {
    const now = new Date();
    const since = new Date(Date.now() - Math.max(this.config.marketDataRefreshDelayMs, 24 * 60 * 60_000));
    const trades = await this.prisma.trade.findMany({
      where: {
        status: 'closed',
        closedAtUtc: { gt: since },
        OR: [{ postExitCutoffUtc: { gt: now } }, { postExitCutoffUtc: null }],
      },
      select: { contractSymbol: true, closedAtUtc: true },
      orderBy: { closedAtUtc: 'asc' },
    });
    for (const t of trades) if (t.closedAtUtc) await this.schedule(t.contractSymbol, t.closedAtUtc);
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.then(task).catch((err) => this.logger.error(`Market-data refresh failed: ${String(err)}`));
    this.chain = run;
    return run;
  }
}
