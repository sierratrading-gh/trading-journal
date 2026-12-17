import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { TAG_TYPES, TAG_VALENCES, type TagDto, type TagType, type TagValence } from '@trading-journal/shared';
import { TagsService } from './tags.service';

class CreateTagBody {
  @IsIn([...TAG_TYPES]) type!: TagType;
  @IsString() @IsNotEmpty() name!: string;
  @IsOptional() @IsString() color?: string | null;
  @IsOptional() @IsIn([...TAG_VALENCES]) valence?: TagValence | null;
}

class UpdateTagBody {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() color?: string | null;
  @IsOptional() @IsIn([...TAG_VALENCES]) valence?: TagValence | null;
  @IsOptional() @IsInt() sortOrder?: number;
}

@Controller('tags')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  list(@Query('type') type?: string): Promise<TagDto[]> {
    const t = type === 'strategy' || type === 'emotion' ? type : undefined;
    return this.tags.list(t);
  }

  @Post()
  create(@Body() body: CreateTagBody): Promise<TagDto> {
    return this.tags.create(body);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateTagBody): Promise<TagDto> {
    return this.tags.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: true }> {
    await this.tags.remove(id);
    return { ok: true };
  }
}
