import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AssignCommissionProfileDto,
  CommissionProfileDto,
  CommissionRateDto,
  CreateCommissionProfileDto,
  SetCommissionRatesDto,
  UpdateCommissionProfileDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { AppException } from '../common/app-error';

type ProfileWithRates = Prisma.CommissionProfileGetPayload<{
  include: { rates: true; _count: { select: { accounts: true } } };
}>;

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

function toProfileDto(p: ProfileWithRates): CommissionProfileDto {
  return {
    id: p.id,
    name: p.name,
    isDefault: p.isDefault,
    accountCount: p._count.accounts,
    rates: p.rates
      .map((r) => ({ symbolRoot: r.symbolRoot, commission: r.commission.toNumber(), fee: r.fee.toNumber() }))
      .sort((a, b) => a.symbolRoot.localeCompare(b.symbolRoot)),
  };
}

/**
 * Commission profiles (spec extension): reusable per-symbol rate tables that
 * accounts attach to. Rates are applied per fill during reconstruction, so any
 * change here recomputes the affected accounts' trades to re-derive net P/L.
 * Recompute upserts trades by key and leaves excursions/annotations intact (no
 * executions changed), so it is cheap and safe — no MFE/MAE re-run needed.
 */
@Injectable()
export class CommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reconstruction: ReconstructionService,
  ) {}

  async listProfiles(): Promise<CommissionProfileDto[]> {
    const profiles = await this.prisma.commissionProfile.findMany({
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
      include: { rates: true, _count: { select: { accounts: true } } },
    });
    return profiles.map(toProfileDto);
  }

  async createProfile(dto: CreateCommissionProfileDto): Promise<CommissionProfileDto> {
    const name = dto.name.trim();
    if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
    // The very first profile becomes the default, so newly imported accounts have
    // somewhere to attach without an extra step.
    const isFirst = (await this.prisma.commissionProfile.count()) === 0;
    try {
      const created = await this.prisma.commissionProfile.create({
        data: { name, isDefault: isFirst },
        include: { rates: true, _count: { select: { accounts: true } } },
      });
      return toProfileDto(created);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.commissionProfile.duplicate', { name }, 409);
      throw e;
    }
  }

  async updateProfile(id: string, dto: UpdateCommissionProfileDto): Promise<CommissionProfileDto> {
    await this.ensureProfile(id);
    const data: Prisma.CommissionProfileUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
      data.name = name;
    }
    if (dto.isDefault !== undefined) data.isDefault = dto.isDefault;
    try {
      if (dto.isDefault === true) {
        // At most one default: clear every other profile's flag in the same transaction.
        await this.prisma.$transaction([
          this.prisma.commissionProfile.updateMany({ where: { id: { not: id } }, data: { isDefault: false } }),
          this.prisma.commissionProfile.update({ where: { id }, data }),
        ]);
      } else {
        await this.prisma.commissionProfile.update({ where: { id }, data });
      }
    } catch (e) {
      if (isUniqueViolation(e))
        throw AppException.of('error.commissionProfile.duplicate', { name: dto.name?.trim() ?? '' }, 409);
      throw e;
    }
    return this.getProfile(id);
  }

  async deleteProfile(id: string): Promise<void> {
    await this.ensureProfile(id);
    // Capture attached accounts before the delete: the FK is SetNull, so afterwards
    // they're unconfigured (gross-only) and need recomputing to drop stored net P/L.
    const accountIds = await this.accountIdsOnProfile(id);
    await this.prisma.commissionProfile.delete({ where: { id } }); // cascades rates
    await this.recomputeAccounts(accountIds);
  }

  async setRates(id: string, dto: SetCommissionRatesDto): Promise<CommissionProfileDto> {
    await this.ensureProfile(id);
    const rates = this.normalizeRates(dto.rates);
    await this.prisma.$transaction([
      this.prisma.commissionRate.deleteMany({ where: { profileId: id } }),
      ...(rates.length > 0
        ? [this.prisma.commissionRate.createMany({ data: rates.map((r) => ({ profileId: id, ...r })) })]
        : []),
    ]);
    await this.recomputeAccounts(await this.accountIdsOnProfile(id));
    return this.getProfile(id);
  }

  async assignAccount(accountId: string, dto: AssignCommissionProfileDto): Promise<void> {
    const account = await this.prisma.account.findUnique({ where: { id: accountId }, select: { id: true } });
    if (!account) throw AppException.of('error.notFound', { resource: 'account' }, 404);
    if (dto.profileId !== null) await this.ensureProfile(dto.profileId);
    await this.prisma.account.update({ where: { id: accountId }, data: { commissionProfileId: dto.profileId } });
    await this.reconstruction.recomputeAccount(accountId);
  }

  /** Validate + canonicalize an incoming rate set (root uppercased, non-negative, unique). */
  private normalizeRates(rates: CommissionRateDto[]): CommissionRateDto[] {
    const seen = new Set<string>();
    const out: CommissionRateDto[] = [];
    for (const raw of rates) {
      const symbolRoot = (raw.symbolRoot ?? '').trim().toUpperCase();
      if (!symbolRoot || seen.has(symbolRoot)) throw AppException.of('error.validation', { field: 'symbolRoot' }, 422);
      const commission = Number(raw.commission);
      const fee = Number(raw.fee);
      if (!Number.isFinite(commission) || commission < 0)
        throw AppException.of('error.validation', { field: 'commission' }, 422);
      if (!Number.isFinite(fee) || fee < 0) throw AppException.of('error.validation', { field: 'fee' }, 422);
      seen.add(symbolRoot);
      out.push({ symbolRoot, commission, fee });
    }
    return out;
  }

  private async getProfile(id: string): Promise<CommissionProfileDto> {
    const p = await this.prisma.commissionProfile.findUnique({
      where: { id },
      include: { rates: true, _count: { select: { accounts: true } } },
    });
    if (!p) throw AppException.of('error.notFound', { resource: 'commission profile' }, 404);
    return toProfileDto(p);
  }

  private async ensureProfile(id: string): Promise<void> {
    const p = await this.prisma.commissionProfile.findUnique({ where: { id }, select: { id: true } });
    if (!p) throw AppException.of('error.notFound', { resource: 'commission profile' }, 404);
  }

  private async accountIdsOnProfile(id: string): Promise<string[]> {
    const accounts = await this.prisma.account.findMany({ where: { commissionProfileId: id }, select: { id: true } });
    return accounts.map((a) => a.id);
  }

  private async recomputeAccounts(accountIds: string[]): Promise<void> {
    for (const accountId of accountIds) {
      await this.reconstruction.recomputeAccount(accountId);
    }
  }
}
