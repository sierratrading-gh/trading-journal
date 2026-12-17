import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ArrayMinSize, IsArray, IsIn, IsOptional, IsString } from 'class-validator';
import type { DecisionDetailDto, DecisionListItemDto } from '@trading-journal/shared';
import { DecisionsService } from './decisions.service';

class DecisionsQueryDto {
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsIn(['open', 'closed']) status?: 'open' | 'closed';
}

class MergeDecisionsBody {
  @IsArray() @ArrayMinSize(2) @IsString({ each: true }) tradeIds!: string[];
}

@Controller('decisions')
export class DecisionsController {
  constructor(private readonly decisions: DecisionsService) {}

  @Get()
  list(@Query() query: DecisionsQueryDto): Promise<DecisionListItemDto[]> {
    return this.decisions.list(query);
  }

  @Get(':id')
  detail(@Param('id') id: string): Promise<DecisionDetailDto> {
    return this.decisions.detail(id);
  }

  /** Manually merge trades into one decision (same canonical contract + direction). */
  @Post('merge')
  merge(@Body() body: MergeDecisionsBody): Promise<{ decisionId: string }> {
    return this.decisions.merge(body.tradeIds);
  }

  /** Split a decision into singletons (each member locked out of auto-grouping). */
  @Post(':id/split')
  split(@Param('id') id: string): Promise<{ trades: number }> {
    return this.decisions.split(id);
  }

  /** Clear manual overrides on a decision's members — back to automatic clustering. */
  @Post(':id/reset')
  reset(@Param('id') id: string): Promise<{ trades: number }> {
    return this.decisions.reset(id);
  }
}
