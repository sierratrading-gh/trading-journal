import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  COCKPIT_ALERT_TYPES,
  LEAK_STATUSES,
  type CockpitAlertType,
  type LeakDto,
  type LeakStatus,
  type LeakSuggestionDto,
} from '@trading-journal/shared';
import { LeaksService } from './leaks.service';

class CreateLeakBody {
  @IsString() @IsNotEmpty() title!: string;
  @IsOptional() @IsIn([...COCKPIT_ALERT_TYPES]) type?: CockpitAlertType | null;
}

class UpdateLeakBody {
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsIn([...COCKPIT_ALERT_TYPES]) type?: CockpitAlertType | null;
  @IsOptional() @IsIn([...LEAK_STATUSES]) status?: LeakStatus;
  @IsOptional() @IsString() correction?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(52) cleanWeeksRequired?: number;
}

@Controller('leaks')
export class LeaksController {
  constructor(private readonly leaks: LeaksService) {}

  /** Every tracked leak with its cost/occurrences over the window (default: trailing quarter). */
  @Get()
  list(@Query('from') from?: string, @Query('to') to?: string): Promise<LeakDto[]> {
    return this.leaks.list(from || undefined, to || undefined);
  }

  /** Recurring tilt patterns not yet tracked — offered for one-click adoption. */
  @Get('suggestions')
  suggestions(@Query('from') from?: string, @Query('to') to?: string): Promise<LeakSuggestionDto[]> {
    return this.leaks.suggestions(from || undefined, to || undefined);
  }

  /** Open a new leak (from a suggestion or a manual entry). */
  @Post()
  create(@Body() body: CreateLeakBody): Promise<LeakDto> {
    return this.leaks.create(body);
  }

  /** Update a leak's title/type/status/correction/threshold (partial). */
  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateLeakBody): Promise<LeakDto> {
    return this.leaks.update(id, body);
  }

  /** Delete a leak. */
  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: true }> {
    await this.leaks.remove(id);
    return { ok: true };
  }
}
