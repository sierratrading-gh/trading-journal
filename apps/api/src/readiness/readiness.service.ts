import { Injectable } from '@nestjs/common';
import { Prisma, type ReadinessCheck } from '@prisma/client';
import type {
  CreateReadinessCheckDto,
  ReadinessCheckDto,
  UpdateReadinessCheckDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';

function toDto(check: ReadinessCheck): ReadinessCheckDto {
  return { id: check.id, label: check.label, sortOrder: check.sortOrder };
}

/**
 * The "Mental readiness gate": a single global list of go/no-go self-check
 * questions managed in Settings and ticked per day on the Calendar Day view.
 * Mirrors TagsService — the per-day checked state lives in CalendarService
 * (alongside emotions/notes), this only manages the question list itself.
 */
@Injectable()
export class ReadinessService {
  constructor(private readonly prisma: PrismaService) {}

  /** All readiness checks, in display order (sortOrder, then creation). */
  async list(): Promise<ReadinessCheckDto[]> {
    const checks = await this.prisma.readinessCheck.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return checks.map(toDto);
  }

  async create(dto: CreateReadinessCheckDto): Promise<ReadinessCheckDto> {
    const label = dto.label.trim();
    if (!label) throw AppException.of('error.validation', { field: 'label' }, 422);
    // New checks append to the end of the checklist.
    const count = await this.prisma.readinessCheck.count();
    const check = await this.prisma.readinessCheck.create({ data: { label, sortOrder: count } });
    return toDto(check);
  }

  async update(id: string, dto: UpdateReadinessCheckDto): Promise<ReadinessCheckDto> {
    await this.ensureExists(id);
    const data: Prisma.ReadinessCheckUpdateInput = {};
    if (dto.label !== undefined) {
      const label = dto.label.trim();
      if (!label) throw AppException.of('error.validation', { field: 'label' }, 422);
      data.label = label;
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    const check = await this.prisma.readinessCheck.update({ where: { id }, data });
    return toDto(check);
  }

  async remove(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.readinessCheck.delete({ where: { id } }); // cascades day_readiness_check
  }

  private async ensureExists(id: string): Promise<void> {
    const check = await this.prisma.readinessCheck.findUnique({ where: { id }, select: { id: true } });
    if (!check) throw AppException.of('error.notFound', { resource: 'readinessCheck' }, 404);
  }
}
