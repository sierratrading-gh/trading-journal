import { Injectable } from '@nestjs/common';
import { Prisma, type IfThenPlan } from '@prisma/client';
import {
  COCKPIT_ALERT_TYPES,
  type CockpitAlertType,
  type CreateIfThenPlanDto,
  type IfThenPlanDto,
  type UpdateIfThenPlanDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';

/** Map a persisted plan to its DTO. */
export function ifThenToDto(p: IfThenPlan): IfThenPlanDto {
  return {
    id: p.id,
    trigger: p.trigger as CockpitAlertType,
    response: p.response,
    active: p.active,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/**
 * Resolve trigger → response from a list of ACTIVE plans (expected newest-updated first,
 * so the most recent intention for a trigger wins). Used to fire the trader's own response
 * into a matching alert.
 */
export function ifThenResponseMap(active: IfThenPlan[]): Map<CockpitAlertType, string> {
  const map = new Map<CockpitAlertType, string>();
  for (const p of active) {
    const trigger = p.trigger as CockpitAlertType;
    if (!map.has(trigger)) map.set(trigger, p.response);
  }
  return map;
}

/**
 * Implementation intentions — standing {trigger → response} pairs. CRUD only;
 * the firing into alerts happens in {@link CockpitService} (session feed + tilt emit), which
 * reads the active plans via {@link ifThenResponseMap}.
 */
@Injectable()
export class IfThenService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every plan (for the Settings manager), oldest first. */
  async list(): Promise<IfThenPlanDto[]> {
    const rows = await this.prisma.ifThenPlan.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(ifThenToDto);
  }

  async create(dto: CreateIfThenPlanDto): Promise<IfThenPlanDto> {
    const response = dto.response?.trim();
    if (!response) throw AppException.of('error.validation', { field: 'response' }, 422);
    if (!COCKPIT_ALERT_TYPES.includes(dto.trigger)) {
      throw AppException.of('error.validation', { field: 'trigger' }, 422);
    }
    const row = await this.prisma.ifThenPlan.create({ data: { trigger: dto.trigger, response } });
    return ifThenToDto(row);
  }

  async update(id: string, dto: UpdateIfThenPlanDto): Promise<IfThenPlanDto> {
    const existing = await this.prisma.ifThenPlan.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'ifThen' }, 404);
    const data: Prisma.IfThenPlanUpdateInput = {};
    if (dto.trigger !== undefined) {
      if (!COCKPIT_ALERT_TYPES.includes(dto.trigger)) {
        throw AppException.of('error.validation', { field: 'trigger' }, 422);
      }
      data.trigger = dto.trigger;
    }
    if (dto.response !== undefined) {
      const r = dto.response.trim();
      if (!r) throw AppException.of('error.validation', { field: 'response' }, 422);
      data.response = r;
    }
    if (dto.active !== undefined) data.active = dto.active;
    const row = await this.prisma.ifThenPlan.update({ where: { id }, data });
    return ifThenToDto(row);
  }

  async remove(id: string): Promise<void> {
    try {
      await this.prisma.ifThenPlan.delete({ where: { id } });
    } catch {
      throw AppException.of('error.notFound', { resource: 'ifThen' }, 404);
    }
  }
}
