import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsIn, IsISO8601, IsOptional, IsString } from 'class-validator';
import { TRADE_DIRECTIONS, type MissedTradeDto, type TradeDirection } from '@trading-journal/shared';
import { MissedTradesService } from './missed-trades.service';

class CreateMissedTradeBody {
  @IsString() tradingDate!: string;
  @IsString() symbolRoot!: string;
  @IsIn([...TRADE_DIRECTIONS]) direction!: TradeDirection;
  @IsOptional() @IsISO8601() occurredAtUtc?: string | null;
  @IsOptional() @IsString() reason?: string | null;
}

class UpdateMissedTradeBody {
  @IsOptional() @IsString() symbolRoot?: string;
  @IsOptional() @IsIn([...TRADE_DIRECTIONS]) direction?: TradeDirection;
  @IsOptional() @IsISO8601() occurredAtUtc?: string | null;
  @IsOptional() @IsString() reason?: string | null;
}

@Controller('missed-trades')
export class MissedTradesController {
  constructor(private readonly missed: MissedTradesService) {}

  @Get()
  list(@Query('date') date?: string): Promise<MissedTradeDto[]> {
    return this.missed.list(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined);
  }

  @Post()
  create(@Body() body: CreateMissedTradeBody): Promise<MissedTradeDto> {
    return this.missed.create(body);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateMissedTradeBody): Promise<MissedTradeDto> {
    return this.missed.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: true }> {
    await this.missed.remove(id);
    return { ok: true };
  }

  /** Price the hesitation cost against stored 1s bars. */
  @Post(':id/score')
  score(@Param('id') id: string): Promise<MissedTradeDto> {
    return this.missed.score(id);
  }
}
