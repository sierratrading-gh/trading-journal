import { Injectable } from '@nestjs/common';
import {
  addDaysYmd,
  COCKPIT_ALERT_TYPES,
  type CockpitAlertType,
  type ExceptionNoteDto,
  type SaveExceptionDto,
} from '@trading-journal/shared';
import type { ExceptionNote } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';
import { detectException, type ExceptionToday } from './exceptions';

/** How far back to look for a pattern's firing history, and how many days makes it "frequent". */
const HISTORY_DAYS = 30;
const MIN_FIRED_DAYS = 3;

function toDto(n: ExceptionNote): ExceptionNoteDto {
  return {
    id: n.id,
    tradingDate: n.tradingDate,
    patternType: n.patternType as CockpitAlertType,
    prompt: n.prompt,
    answer: n.answer,
    createdAt: n.createdAt.toISOString(),
  };
}

/**
 * Solution-focused exception journaling. Detects when a historically-frequent
 * tilt pattern didn't fire despite the setup, stores what the trader did instead, and serves
 * the accumulated best-practices checklist. The pure detection lives in {@link ./exceptions}.
 */
@Injectable()
export class ExceptionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The pattern the trader avoided today (or null). `today` carries the tallies the caller
   * (session()) already computed; this adds the recent firing history + skips a pattern that
   * was already journalled today.
   */
  async detect(tradingDate: string, today: ExceptionToday): Promise<CockpitAlertType | null> {
    if (today.tradeCount === 0) return null;
    const from = addDaysYmd(tradingDate, -HISTORY_DAYS);
    const [history, answered] = await Promise.all([
      this.prisma.cockpitAlert.findMany({
        where: { tradingDate: { gte: from, lt: tradingDate } },
        select: { type: true, tradingDate: true },
        distinct: ['type', 'tradingDate'],
      }),
      this.prisma.exceptionNote.findMany({ where: { tradingDate }, select: { patternType: true } }),
    ]);
    const firedDaysByType = new Map<CockpitAlertType, number>();
    for (const r of history) {
      const type = r.type as CockpitAlertType;
      firedDaysByType.set(type, (firedDaysByType.get(type) ?? 0) + 1);
    }
    const detected = detectException({ today, firedDaysByType, minFiredDays: MIN_FIRED_DAYS });
    if (!detected || answered.some((a) => a.patternType === detected)) return null;
    return detected;
  }

  /** Record what the trader did instead (the best practice). */
  async save(dto: SaveExceptionDto): Promise<ExceptionNoteDto> {
    const answer = dto.answer?.trim();
    if (!answer) throw AppException.of('error.validation', { field: 'answer' }, 422);
    if (!COCKPIT_ALERT_TYPES.includes(dto.patternType)) {
      throw AppException.of('error.validation', { field: 'patternType' }, 422);
    }
    if (!dto.tradingDate) throw AppException.of('error.validation', { field: 'tradingDate' }, 422);
    const row = await this.prisma.exceptionNote.create({
      data: {
        tradingDate: dto.tradingDate,
        patternType: dto.patternType,
        prompt: dto.prompt?.trim() || dto.patternType,
        answer,
      },
    });
    return toDto(row);
  }

  /** The accumulated best-practices checklist (newest first), shown in pre-flight. */
  async bestPractices(): Promise<ExceptionNoteDto[]> {
    const rows = await this.prisma.exceptionNote.findMany({ orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map(toDto);
  }
}
