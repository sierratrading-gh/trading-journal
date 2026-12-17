import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import type { ReadinessCheckDto } from '@trading-journal/shared';
import { ReadinessService } from './readiness.service';

class CreateReadinessCheckBody {
  @IsString() @IsNotEmpty() label!: string;
}

class UpdateReadinessCheckBody {
  @IsOptional() @IsString() label?: string;
  @IsOptional() @IsInt() sortOrder?: number;
}

/** CRUD for the user's mental-readiness checklist (managed in Settings). */
@Controller('readiness/checks')
export class ReadinessController {
  constructor(private readonly readiness: ReadinessService) {}

  @Get()
  list(): Promise<ReadinessCheckDto[]> {
    return this.readiness.list();
  }

  @Post()
  create(@Body() body: CreateReadinessCheckBody): Promise<ReadinessCheckDto> {
    return this.readiness.create(body);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateReadinessCheckBody): Promise<ReadinessCheckDto> {
    return this.readiness.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ ok: true }> {
    await this.readiness.remove(id);
    return { ok: true };
  }
}
