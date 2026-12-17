import { Controller, Get, Post, Query } from '@nestjs/common';
import type { DayTypeDto } from '@trading-journal/shared';
import { DayTypeService } from './day-type.service';

@Controller('day-type')
export class DayTypeController {
  constructor(private readonly dayType: DayTypeService) {}

  /** Day-type rows attributed to ET trading days in `[from, to]` (YYYY-MM-DD, inclusive). */
  @Get()
  list(@Query('from') from: string, @Query('to') to: string): Promise<DayTypeDto[]> {
    return this.dayType.forRange(from, to);
  }

  /** Count + newest classified day (for the Settings panel). */
  @Get('status')
  status(): Promise<{ count: number; latestDate: string | null }> {
    return this.dayType.status();
  }

  /** Recompute every day with ready market data, in order (manual full backfill). */
  @Post('backfill')
  backfill(): Promise<{ computed: number; skipped: number }> {
    return this.dayType.backfill();
  }
}
