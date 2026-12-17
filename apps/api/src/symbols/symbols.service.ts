import { Injectable } from '@nestjs/common';
import type { SymbolAliasDto, SymbolGroupsDto } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';

/**
 * Symbol-alias management for Settings → Instruments. Aliases are written by imports
 * and live fills (raw broker symbol → canonical contract); here they are read grouped
 * by canonical (with fill counts) and a manual canonical override can be applied to
 * symbols that mis-grouped or failed to auto-decode.
 */
@Injectable()
export class SymbolsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Raw symbols grouped by the canonical contract they collapse to (the download-once unit). */
  async listGroups(): Promise<SymbolGroupsDto> {
    const aliases = await this.prisma.symbolAlias.findMany({ orderBy: { rawSymbol: 'asc' } });
    const counts = await this.prisma.execution.groupBy({
      by: ['contractSymbol'],
      _count: { _all: true },
    });
    const countByRaw = new Map(counts.map((c) => [c.contractSymbol, c._count._all]));

    const byCanonical = new Map<string, SymbolAliasDto[]>();
    for (const a of aliases) {
      const dto: SymbolAliasDto = {
        rawSymbol: a.rawSymbol,
        canonicalSymbol: a.canonicalSymbol,
        decoded: a.decoded,
        fillCount: countByRaw.get(a.rawSymbol) ?? 0,
      };
      const list = byCanonical.get(a.canonicalSymbol) ?? [];
      list.push(dto);
      byCanonical.set(a.canonicalSymbol, list);
    }

    const groups = [...byCanonical.entries()]
      .map(([canonicalSymbol, list]) => ({
        canonicalSymbol,
        aliases: list,
        totalFills: list.reduce((sum, a) => sum + a.fillCount, 0),
      }))
      .sort((a, b) => b.totalFills - a.totalFills || a.canonicalSymbol.localeCompare(b.canonicalSymbol));
    return { groups };
  }

  /**
   * Override the canonical contract a raw symbol maps to. Affects future market-data
   * lookups and demand requests. Returns the updated alias.
   */
  async remap(rawSymbol: string, canonicalSymbol: string): Promise<SymbolAliasDto> {
    const canonical = canonicalSymbol.trim().toUpperCase();
    if (!canonical) throw AppException.of('error.validation', { field: 'canonicalSymbol' }, 400);

    const existing = await this.prisma.symbolAlias.findUnique({ where: { rawSymbol } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'symbolAlias' }, 404);

    const updated = await this.prisma.symbolAlias.update({
      where: { rawSymbol },
      data: { canonicalSymbol: canonical },
    });
    const fillCount = await this.prisma.execution.count({ where: { contractSymbol: rawSymbol } });
    return {
      rawSymbol: updated.rawSymbol,
      canonicalSymbol: updated.canonicalSymbol,
      decoded: updated.decoded,
      fillCount,
    };
  }
}
