import { Controller, Get, Post, Query } from '@nestjs/common';
import type { EconCalendarSyncStatusDto, EconEventDto } from '@trading-journal/shared';
import { EconCalendarService } from './econ-calendar.service';

@Controller('econ-calendar')
export class EconCalendarController {
  constructor(private readonly econ: EconCalendarService) {}

  /** Events attributed to ET trading days in `[from, to]` (YYYY-MM-DD, inclusive). */
  @Get()
  list(@Query('from') from: string, @Query('to') to: string): Promise<EconEventDto[]> {
    return this.econ.forDateRange(from, to);
  }

  /** Next upcoming releases; high-importance only unless `all=1`. */
  @Get('upcoming')
  upcoming(@Query('limit') limit?: string, @Query('all') all?: string): Promise<EconEventDto[]> {
    const n = Math.min(Math.max(Number(limit) || 10, 1), 50);
    return this.econ.upcoming(n, all !== '1');
  }

  /** Health of the last calendar sync (for the Settings panel). */
  @Get('status')
  status(): Promise<EconCalendarSyncStatusDto> {
    return this.econ.status();
  }

  /** Manually trigger a sync now; returns the resulting status (never throws). */
  @Post('sync')
  sync(): Promise<EconCalendarSyncStatusDto> {
    return this.econ.sync();
  }
}
