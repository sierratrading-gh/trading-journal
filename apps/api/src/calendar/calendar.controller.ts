import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { IsArray, IsIn, IsOptional, IsString, Matches } from 'class-validator';
import {
  DAY_PERIODS,
  type CalendarDayDto,
  type CalendarMonthDto,
  type DayNoteDto,
  type DayPeriod,
  type TagDto,
} from '@trading-journal/shared';
import { CalendarService } from './calendar.service';
import { AppException } from '../common/app-error';

/** Split a comma-separated `accounts` param into a clean id list. */
function splitIds(accounts: string | undefined): string[] {
  return accounts ? accounts.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

class CalendarMonthQueryDto {
  @Matches(/^\d{4}-\d{2}$/) month!: string;
  @IsOptional() @IsString() accounts?: string;
  @IsOptional() @IsIn(['0', '1']) weekStart?: '0' | '1';
}

class CalendarDayQueryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @IsOptional() @IsString() accounts?: string;
}

class SetDayEmotionsBody {
  @IsArray() @IsString({ each: true }) tagIds!: string[];
}

class SetDayReadinessBody {
  @IsArray() @IsString({ each: true }) checkIds!: string[];
}

class DayNoteBody {
  @IsString() body!: string;
}

/** Reject any date that isn't a YYYY-MM-DD calendar day. */
function assertDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw AppException.of('error.validation', { field: 'date' }, 422);
}

@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('month')
  month(@Query() q: CalendarMonthQueryDto): Promise<CalendarMonthDto> {
    return this.calendar.month(q.month, splitIds(q.accounts), q.weekStart === '1' ? 1 : 0);
  }

  @Get('day')
  day(@Query() q: CalendarDayQueryDto): Promise<CalendarDayDto> {
    return this.calendar.day(q.date, splitIds(q.accounts));
  }

  /** Replace the emotion tags logged for one period of a calendar day. */
  @Put('day/:date/emotions/:period')
  setDayEmotions(
    @Param('date') date: string,
    @Param('period') period: string,
    @Body() body: SetDayEmotionsBody,
  ): Promise<TagDto[]> {
    assertDate(date);
    if (!(DAY_PERIODS as readonly string[]).includes(period))
      throw AppException.of('error.validation', { field: 'period' }, 422);
    return this.calendar.setDayEmotions(date, period as DayPeriod, body.tagIds);
  }

  /** Replace the readiness-gate checks marked done for a calendar day. */
  @Put('day/:date/readiness')
  setDayReadiness(@Param('date') date: string, @Body() body: SetDayReadinessBody): Promise<string[]> {
    assertDate(date);
    return this.calendar.setDayReadiness(date, body.checkIds);
  }

  /** Add a timestamped journal note to a calendar day. */
  @Post('day/:date/notes')
  addDayNote(@Param('date') date: string, @Body() body: DayNoteBody): Promise<DayNoteDto> {
    assertDate(date);
    return this.calendar.addDayNote(date, body.body);
  }

  @Patch('day/:date/notes/:noteId')
  updateDayNote(
    @Param('date') date: string,
    @Param('noteId') noteId: string,
    @Body() body: DayNoteBody,
  ): Promise<DayNoteDto> {
    assertDate(date);
    return this.calendar.updateDayNote(date, noteId, body.body);
  }

  @Delete('day/:date/notes/:noteId')
  async deleteDayNote(@Param('date') date: string, @Param('noteId') noteId: string): Promise<{ ok: true }> {
    assertDate(date);
    await this.calendar.deleteDayNote(date, noteId);
    return { ok: true };
  }
}
