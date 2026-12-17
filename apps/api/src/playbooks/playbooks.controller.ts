import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import {
  AUTO_CHECK_KEYS,
  type AutoCheckKey,
  type PlaybookDto,
  type TwconfigSuggestionDto,
} from '@trading-journal/shared';
import { PlaybooksService } from './playbooks.service';

class CreatePlaybookBody {
  @IsString() @IsNotEmpty() name!: string;
  @IsOptional() @IsString() color?: string | null;
  @IsOptional() @IsString() description?: string | null;
}

class UpdatePlaybookBody {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() color?: string | null;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() archived?: boolean;
}

class CreateRuleBody {
  @IsString() @IsNotEmpty() label!: string;
  @IsOptional() @IsIn([...AUTO_CHECK_KEYS]) autoCheckKey?: AutoCheckKey | null;
}

class UpdateRuleBody {
  @IsOptional() @IsString() label?: string;
  @IsOptional() @IsIn([...AUTO_CHECK_KEYS]) autoCheckKey?: AutoCheckKey | null;
  @IsOptional() @IsInt() sortOrder?: number;
}

@Controller('playbooks')
export class PlaybooksController {
  constructor(private readonly playbooks: PlaybooksService) {}

  @Get()
  list(@Query('includeArchived') includeArchived?: string): Promise<PlaybookDto[]> {
    return this.playbooks.list(includeArchived === 'true');
  }

  /** Distinct `.twconfig` labels from order-event notes, offered as setup-name seeds. */
  @Get('twconfig-suggestions')
  twconfigSuggestions(): Promise<TwconfigSuggestionDto[]> {
    return this.playbooks.twconfigSuggestions();
  }

  @Post()
  create(@Body() body: CreatePlaybookBody): Promise<PlaybookDto> {
    return this.playbooks.create(body);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdatePlaybookBody): Promise<PlaybookDto> {
    return this.playbooks.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: true }> {
    await this.playbooks.remove(id);
    return { ok: true };
  }

  @Post(':id/rules')
  addRule(@Param('id') id: string, @Body() body: CreateRuleBody): Promise<PlaybookDto> {
    return this.playbooks.addRule(id, body);
  }

  @Patch(':id/rules/:ruleId')
  updateRule(
    @Param('id') id: string,
    @Param('ruleId') ruleId: string,
    @Body() body: UpdateRuleBody,
  ): Promise<PlaybookDto> {
    return this.playbooks.updateRule(id, ruleId, body);
  }

  @Delete(':id/rules/:ruleId')
  removeRule(@Param('id') id: string, @Param('ruleId') ruleId: string): Promise<PlaybookDto> {
    return this.playbooks.removeRule(id, ruleId);
  }
}
