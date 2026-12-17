import { Injectable } from '@nestjs/common';
import type { AccountDto, UpdateAccountCockpitDto } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AnnotationsService } from '../annotations/annotations.service';
import { AppException } from '../common/app-error';
import { decToNum } from '../common/decimal';

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly annotations: AnnotationsService,
  ) {}

  async list(): Promise<AccountDto[]> {
    const accounts = await this.prisma.account.findMany({
      orderBy: { identifier: 'asc' },
      include: {
        _count: { select: { executions: true, trades: true } },
        commissionProfile: { select: { id: true, name: true } },
      },
    });

    // Distinct symbol roots each account has traded — lets the UI flag symbols that
    // have no rate in the account's profile (one instrument = one root).
    const rootRows = await this.prisma.trade.findMany({
      where: { accountId: { in: accounts.map((a) => a.id) } },
      select: { accountId: true, instrumentId: true, instrument: { select: { symbolRoot: true } } },
      distinct: ['accountId', 'instrumentId'],
    });
    const rootsByAccount = new Map<string, Set<string>>();
    for (const r of rootRows) {
      const set = rootsByAccount.get(r.accountId) ?? new Set<string>();
      set.add(r.instrument.symbolRoot);
      rootsByAccount.set(r.accountId, set);
    }

    return accounts.map((a) => ({
      id: a.id,
      identifier: a.identifier,
      sourceLabel: a.sourceLabel,
      createdAt: a.createdAt.toISOString(),
      tradeCount: a._count.trades,
      executionCount: a._count.executions,
      commissionProfileId: a.commissionProfileId,
      commissionProfileName: a.commissionProfile?.name ?? null,
      tradedSymbolRoots: [...(rootsByAccount.get(a.id) ?? [])].sort(),
      dailyMaxLossUsd: decToNum(a.dailyMaxLossUsd),
      maxOpenPositionRiskUsd: decToNum(a.maxOpenPositionRiskUsd),
      maxContracts: a.maxContracts,
      cockpitAlertsMuted: a.cockpitAlertsMuted,
    }));
  }

  /**
   * Update one account's Cockpit config (daily loss stop + alert mute). A null
   * `dailyMaxLossUsd` clears the override so the account falls back to the global
   * default; omitted fields are left unchanged.
   */
  async updateCockpit(accountId: string, dto: UpdateAccountCockpitDto): Promise<void> {
    const account = await this.prisma.account.findUnique({ where: { id: accountId } });
    if (!account) throw AppException.of('error.notFound', { resource: 'account' }, 404);

    if (dto.dailyMaxLossUsd !== undefined && dto.dailyMaxLossUsd !== null && dto.dailyMaxLossUsd < 0) {
      throw AppException.of('error.validation', { field: 'dailyMaxLossUsd' }, 422);
    }
    if (
      dto.maxOpenPositionRiskUsd !== undefined &&
      dto.maxOpenPositionRiskUsd !== null &&
      dto.maxOpenPositionRiskUsd < 0
    ) {
      throw AppException.of('error.validation', { field: 'maxOpenPositionRiskUsd' }, 422);
    }
    if (
      dto.maxContracts !== undefined &&
      dto.maxContracts !== null &&
      (!Number.isInteger(dto.maxContracts) || dto.maxContracts < 1)
    ) {
      throw AppException.of('error.validation', { field: 'maxContracts' }, 422);
    }

    await this.prisma.account.update({
      where: { id: accountId },
      data: {
        ...(dto.dailyMaxLossUsd !== undefined ? { dailyMaxLossUsd: dto.dailyMaxLossUsd } : {}),
        ...(dto.maxOpenPositionRiskUsd !== undefined
          ? { maxOpenPositionRiskUsd: dto.maxOpenPositionRiskUsd }
          : {}),
        ...(dto.maxContracts !== undefined ? { maxContracts: dto.maxContracts } : {}),
        ...(dto.cockpitAlertsMuted !== undefined ? { cockpitAlertsMuted: dto.cockpitAlertsMuted } : {}),
      },
    });
  }

  /**
   * Remove all data for an account (executions + trades across every batch). This
   * is a pure Postgres operation — market-data Parquet files are shared and
   * re-fetchable, so they are never touched. Cascades from the account.
   */
  async removeData(accountId: string): Promise<{ account: string; executionsRemoved: number; tradesRemoved: number }> {
    const account = await this.prisma.account.findUnique({ where: { id: accountId } });
    if (!account) throw AppException.of('error.notFound', { resource: 'account' }, 404);

    const [executionsRemoved, tradesRemoved] = await Promise.all([
      this.prisma.execution.count({ where: { accountId } }),
      this.prisma.trade.count({ where: { accountId } }),
    ]);

    await this.prisma.account.delete({ where: { id: accountId } });
    await this.pruneEmptyProgrammaticBatches();
    await this.annotations.sweepOrphans(); // remove screenshots of the deleted trades
    return { account: account.identifier, executionsRemoved, tradesRemoved };
  }

  /**
   * Remove data for *every* account at once (the Settings "delete all" action) —
   * the bulk form of {@link removeData}. Same Postgres-only semantics: cascades
   * drop all executions + trades; the shared, re-fetchable market-data files are
   * never touched.
   */
  async removeAllData(): Promise<{ accountsRemoved: number; executionsRemoved: number; tradesRemoved: number }> {
    const [accountsRemoved, executionsRemoved, tradesRemoved] = await Promise.all([
      this.prisma.account.count(),
      this.prisma.execution.count(),
      this.prisma.trade.count(),
    ]);

    await this.prisma.account.deleteMany({}); // cascades executions + trades
    await this.pruneEmptyProgrammaticBatches();
    await this.annotations.sweepOrphans(); // every trade is gone → drop all screenshots
    return { accountsRemoved, executionsRemoved, tradesRemoved };
  }

  /** Drop empty programmatic live/reconcile batch shells left behind after account deletion. */
  private async pruneEmptyProgrammaticBatches(): Promise<void> {
    await this.prisma.importBatch.deleteMany({
      where: {
        OR: [{ sourceKey: { not: null } }, { source: 'manual_reconcile' }],
        executions: { none: {} },
      },
    });
  }
}
