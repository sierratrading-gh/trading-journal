import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { EventsService } from '../events/events.service';
import { MarketDataService } from './market-data.service';

/**
 * Post-close bar refresh. A live close fetches its session bars immediately, so the
 * file ends around the exit — and the day's *last* trade per market is never followed
 * by another fetch, leaving its chart cut off at the exit candle. This re-reads each
 * market's session a fixed delay after its last close (debounced per contract-day, so
 * a burst of scalps costs one re-read), and completes any still-cut-off settled
 * session after the Globex close and on boot (the machine is often off/asleep).
 */
@Injectable()
export class MarketDataRefreshService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(MarketDataRefreshService.name);
  private readonly timers = new Map<string, NodeJS.Timeout>();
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
   * cut off (missed 17:10 sweep), and re-arm timers for closes still inside the delay
   * window (a mid-session restart drops in-memory timers).
   */
  onApplicationBootstrap(): void {
    void this.sweep();
    void this.rearm().catch((err) => this.logger.error(`Re-arming refresh timers failed: ${String(err)}`));
  }

  onModuleDestroy(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /**
   * (Re)arm the refresh for the market a trade just closed on: `delay` after `closedAt`.
   * A later close on the same contract-day replaces the pending timer.
   */
  async schedule(contractSymbol: string, closedAt: Date): Promise<void> {
    const [day] = await this.marketData.planTradingDays([{ contractSymbol, execTimeUtc: closedAt }]);
    if (!day) return;
    const key = `${day.contract}|${day.date}`;
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    const wait = Math.max(0, closedAt.getTime() + this.config.marketDataRefreshDelayMs - Date.now());
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.enqueue(async () => {
        const status = await this.marketData.refreshContractDay(day.contract, day.date);
        this.logger.log(`Post-close refresh ${day.contract} ${day.date}: ${status}`);
        if (status === 'ready') this.events.emit({ kind: 'trade.updated' });
      });
    }, wait);
    timer.unref();
    this.timers.set(key, timer);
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
    const since = new Date(Date.now() - this.config.marketDataRefreshDelayMs);
    const trades = await this.prisma.trade.findMany({
      where: { status: 'closed', closedAtUtc: { gt: since } },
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
