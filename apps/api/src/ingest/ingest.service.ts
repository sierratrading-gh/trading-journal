import { Injectable, Logger } from '@nestjs/common';
import {
  fullGlobexSessionBoundsUtc,
  globexSessionDate,
  type IngestBarsRequestDto,
  type IngestBarsResultDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { EventsService } from '../events/events.service';
import { MarketDataService } from '../market-data/market-data.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { DayTypeService } from '../day-type/day-type.service';

@Injectable()
export class IngestService {
  private readonly logger = new Logger(IngestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly marketData: MarketDataService,
    private readonly reconstruction: ReconstructionService,
    private readonly dayType: DayTypeService,
    private readonly events: EventsService,
  ) {}

  /**
   * Persist an incoming OHLCV bar payload and, when new/upgraded bars are accepted,
   * asynchronously recompute MFE/MAE excursions for trades touching that `(contract, day)`
   * plus the day-type classification.
   */
  async ingestBars(dto: IngestBarsRequestDto): Promise<IngestBarsResultDto> {
    const result = await this.marketData.ingestBars(dto);
    if (result.accepted && result.status === 'ready') {
      void this.enrichAfterBars(result.contractSymbol, result.tradingDate).catch((err) =>
        this.logger.warn(
          `Post-bar enrichment failed for ${result.contractSymbol} ${result.tradingDate}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    }
    return result;
  }

  private async enrichAfterBars(canonicalSymbol: string, tradingDate: string): Promise<void> {
    const tz = this.config.exchangeTimezone;
    const year = Number(tradingDate.slice(0, 4));
    const bounds = fullGlobexSessionBoundsUtc(tradingDate, tz, 60);
    const from = new Date(bounds.fromMs);
    const to = new Date(bounds.toMs);

    const candidates = await this.prisma.trade.findMany({
      where: {
        status: 'closed',
        OR: [
          { openedAtUtc: { gte: from, lte: to } },
          { closedAtUtc: { gte: from, lte: to } },
        ],
      },
      select: {
        id: true,
        accountId: true,
        contractSymbol: true,
        openedAtUtc: true,
        closedAtUtc: true,
      },
    });

    const canonByRaw = new Map<string, string>();
    const tradeIds: string[] = [];
    const accountIds = new Set<string>();

    for (const t of candidates) {
      const openDate = globexSessionDate(t.openedAtUtc.getTime(), tz);
      const closeDate = t.closedAtUtc ? globexSessionDate(t.closedAtUtc.getTime(), tz) : null;
      if (openDate !== tradingDate && closeDate !== tradingDate) continue;

      let canon = canonByRaw.get(t.contractSymbol);
      if (!canon) {
        canon = await this.marketData.resolveCanonical(t.contractSymbol, year);
        canonByRaw.set(t.contractSymbol, canon);
      }
      if (canon === canonicalSymbol) {
        tradeIds.push(t.id);
        accountIds.add(t.accountId);
      }
    }

    if (tradeIds.length > 0) {
      await this.reconstruction.computeExcursionsForTrades(tradeIds);
      for (const accountId of accountIds) {
        this.events.emit({ kind: 'trade.updated', accountId });
      }
    }

    await this.dayType.computeDay(tradingDate);
  }
}
