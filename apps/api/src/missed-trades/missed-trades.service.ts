import { Injectable } from '@nestjs/common';
import type { MissedTrade } from '@prisma/client';
import {
  MISSED_TRADE_WINDOW_SEC,
  scoreMissedTrade,
  type CreateMissedTradeDto,
  type MissedTradeDto,
  type TradeDirection,
  type UpdateMissedTradeDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { MarketDataService } from '../market-data/market-data.service';
import { AppException } from '../common/app-error';
import { decToNum } from '../common/decimal';

const DIRECTIONS: TradeDirection[] = ['long', 'short'];

function toDto(m: MissedTrade): MissedTradeDto {
  return {
    id: m.id,
    tradingDate: m.tradingDate,
    symbolRoot: m.symbolRoot,
    direction: m.direction,
    occurredAtUtc: m.occurredAtUtc ? m.occurredAtUtc.toISOString() : null,
    reason: m.reason,
    hesitationPoints: decToNum(m.hesitationPoints),
    hesitationUsd: decToNum(m.hesitationUsd),
    scoredAt: m.scoredAt ? m.scoredAt.toISOString() : null,
    createdAt: m.createdAt.toISOString(),
  };
}

@Injectable()
export class MissedTradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marketData: MarketDataService,
  ) {}

  /** Missed trades for one calendar day (or all), newest first. */
  async list(date?: string): Promise<MissedTradeDto[]> {
    const rows = await this.prisma.missedTrade.findMany({
      where: date ? { tradingDate: date } : undefined,
      orderBy: [{ tradingDate: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(toDto);
  }

  async create(dto: CreateMissedTradeDto): Promise<MissedTradeDto> {
    const symbolRoot = dto.symbolRoot.trim().toUpperCase();
    if (!symbolRoot) throw AppException.of('error.validation', { field: 'symbolRoot' }, 422);
    if (!DIRECTIONS.includes(dto.direction)) throw AppException.of('error.validation', { field: 'direction' }, 422);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.tradingDate)) {
      throw AppException.of('error.validation', { field: 'tradingDate' }, 422);
    }
    const row = await this.prisma.missedTrade.create({
      data: {
        tradingDate: dto.tradingDate,
        symbolRoot,
        direction: dto.direction,
        occurredAtUtc: dto.occurredAtUtc ? new Date(dto.occurredAtUtc) : null,
        reason: dto.reason?.trim() || null,
      },
    });
    return toDto(row);
  }

  async update(id: string, dto: UpdateMissedTradeDto): Promise<MissedTradeDto> {
    await this.ensureExists(id);
    const data: Parameters<typeof this.prisma.missedTrade.update>[0]['data'] = {};
    if (dto.symbolRoot !== undefined) {
      const s = dto.symbolRoot.trim().toUpperCase();
      if (!s) throw AppException.of('error.validation', { field: 'symbolRoot' }, 422);
      data.symbolRoot = s;
    }
    if (dto.direction !== undefined) {
      if (!DIRECTIONS.includes(dto.direction)) throw AppException.of('error.validation', { field: 'direction' }, 422);
      data.direction = dto.direction;
    }
    if (dto.occurredAtUtc !== undefined) {
      data.occurredAtUtc = dto.occurredAtUtc ? new Date(dto.occurredAtUtc) : null;
    }
    if (dto.reason !== undefined) data.reason = dto.reason?.trim() || null;
    // Any edit invalidates a prior score — clear it so it can be re-scored fresh.
    data.hesitationPoints = null;
    data.hesitationUsd = null;
    data.scoredAt = null;
    const row = await this.prisma.missedTrade.update({ where: { id }, data });
    return toDto(row);
  }

  async remove(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.missedTrade.delete({ where: { id } });
  }

  /**
   * Price the hesitation cost against stored 1s bars: the best move the
   * skipped trade would have offered over the window. Requires a trigger time and a known
   * instrument. Records the attempt (`scoredAt`) even when no market data covers it —
   * the cost stays null then, never a fabricated zero (the style rule).
   */
  async score(id: string): Promise<MissedTradeDto> {
    const m = await this.prisma.missedTrade.findUnique({ where: { id } });
    if (!m) throw AppException.of('error.notFound', { resource: 'missedTrade' }, 404);
    if (!m.occurredAtUtc) throw AppException.of('error.validation', { field: 'occurredAtUtc' }, 422);

    const instrument = await this.prisma.instrument.findUnique({ where: { symbolRoot: m.symbolRoot } });
    if (!instrument) throw AppException.of('error.instrument.unknownSymbol', { symbol: m.symbolRoot }, 404);

    const occurredMs = m.occurredAtUtc.getTime();
    const bars = await this.marketData.readBarsForRoot(
      m.symbolRoot,
      occurredMs,
      occurredMs + MISSED_TRADE_WINDOW_SEC * 1000,
    );
    const score = scoreMissedTrade(bars, occurredMs, m.direction, instrument.pointValue.toNumber());

    const row = await this.prisma.missedTrade.update({
      where: { id },
      data: {
        hesitationPoints: score?.hesitationPoints ?? null,
        hesitationUsd: score?.hesitationUsd ?? null,
        scoredAt: new Date(),
      },
    });
    return toDto(row);
  }

  private async ensureExists(id: string): Promise<void> {
    const row = await this.prisma.missedTrade.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw AppException.of('error.notFound', { resource: 'missedTrade' }, 404);
  }
}
