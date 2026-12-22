import { Injectable } from '@nestjs/common';
import { Prisma, type Instrument } from '@prisma/client';
import type {
  CreateInstrumentDto,
  InstrumentDto,
  InstrumentSpec,
  UpdateInstrumentDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { AppException } from '../common/app-error';
import { extractRoot } from '../symbology/futures';

export interface ResolvedInstrument {
  instrumentId: string;
  spec: InstrumentSpec;
}

const DEFAULT_DATASET = 'GLBX.MDP3';

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/** Reject non-finite or non-positive specs early with a translatable field error. */
function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) throw AppException.of('error.validation', { field }, 422);
}

function toSpec(inst: Instrument): InstrumentSpec {
  return {
    symbolRoot: inst.symbolRoot,
    pointValue: inst.pointValue.toNumber(),
    tickSize: inst.tickSize.toNumber(),
    currency: inst.currency,
  };
}

function toDto(inst: Instrument): InstrumentDto {
  return {
    symbolRoot: inst.symbolRoot,
    databentoDataset: inst.databentoDataset,
    pointValue: inst.pointValue.toNumber(),
    tickSize: inst.tickSize.toNumber(),
    currency: inst.currency,
    scratchTicks: inst.scratchTicks,
    referenceRiskTicks: inst.referenceRiskTicks,
    description: inst.description,
  };
}

/**
 * A scratch band as stored: a whole, non-negative tick count, or null to clear it
 * (⇒ the global `cockpit.tilt.revengeScratchTicks` applies). 0 is legal and means
 * "no band on this instrument" — every red close counts as a loss again.
 */
function scratchTicksOf(v: number | null | undefined): number | null {
  if (v == null) return null;
  if (!Number.isFinite(v) || v < 0) throw AppException.of('error.validation', { field: 'scratchTicks' }, 422);
  return Math.floor(v);
}

/**
 * This symbol's reference risk per contract, as stored: a whole positive tick count, or
 * null to clear it (⇒ the median of the symbol's stop-attributed trades applies). Zero is
 * rejected — it would leave every estimate on this symbol dividing by nothing.
 */
function referenceRiskTicksOf(v: number | null | undefined): number | null {
  if (v == null) return null;
  if (!Number.isFinite(v) || v < 1) {
    throw AppException.of('error.validation', { field: 'referenceRiskTicks' }, 422);
  }
  return Math.floor(v);
}

@Injectable()
export class InstrumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reconstruction: ReconstructionService,
  ) {}

  async list(): Promise<InstrumentDto[]> {
    const rows = await this.prisma.instrument.findMany({ orderBy: { symbolRoot: 'asc' } });
    return rows.map(toDto);
  }

  /** Add a contract so its fills resolve at import time. Root is normalised to upper-case. */
  async create(dto: CreateInstrumentDto): Promise<InstrumentDto> {
    const symbolRoot = dto.symbolRoot.trim().toUpperCase();
    if (!symbolRoot) throw AppException.of('error.validation', { field: 'symbolRoot' }, 422);
    assertPositive(dto.pointValue, 'pointValue');
    assertPositive(dto.tickSize, 'tickSize');
    try {
      const created = await this.prisma.instrument.create({
        data: {
          symbolRoot,
          pointValue: dto.pointValue,
          tickSize: dto.tickSize,
          currency: dto.currency?.trim().toUpperCase() || 'USD',
          databentoDataset: dto.databentoDataset?.trim() || DEFAULT_DATASET,
          scratchTicks: scratchTicksOf(dto.scratchTicks),
          referenceRiskTicks: referenceRiskTicksOf(dto.referenceRiskTicks),
          description: dto.description?.trim() || null,
        },
      });
      return toDto(created);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.instrument.duplicate', { symbol: symbolRoot }, 409);
      throw e;
    }
  }

  /**
   * Edit a contract's specs. Point value and tick size feed every P/L figure, so when
   * either changes we recompute the trades of every account that traded this instrument
   * (currency/description/dataset are read live, so they need no recompute).
   */
  async update(root: string, dto: UpdateInstrumentDto): Promise<InstrumentDto> {
    const symbolRoot = root.trim().toUpperCase();
    const existing = await this.prisma.instrument.findUnique({ where: { symbolRoot } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'instrument' }, 404);

    const data: Prisma.InstrumentUpdateInput = {};
    if (dto.pointValue !== undefined) {
      assertPositive(dto.pointValue, 'pointValue');
      data.pointValue = dto.pointValue;
    }
    if (dto.tickSize !== undefined) {
      assertPositive(dto.tickSize, 'tickSize');
      data.tickSize = dto.tickSize;
    }
    if (dto.currency !== undefined) data.currency = dto.currency.trim().toUpperCase() || existing.currency;
    if (dto.databentoDataset !== undefined) data.databentoDataset = dto.databentoDataset.trim() || existing.databentoDataset;
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    // Read live by the tilt engine on every evaluation — no recompute needed.
    if (dto.scratchTicks !== undefined) data.scratchTicks = scratchTicksOf(dto.scratchTicks);
    if (dto.referenceRiskTicks !== undefined) {
      data.referenceRiskTicks = referenceRiskTicksOf(dto.referenceRiskTicks);
    }

    // The reference risk is baked into each estimated trade's stored `rMultiple`, AND it
    // arms the plausibility floor that decides whether an inferred stop is believed at
    // all — so a change has to re-run attribution, not just the estimate. Still far
    // cheaper than a full recompute (P/L is untouched). Skipped when pricing also
    // changed: that recomputes everything anyway.
    const riskConfigChanged =
      dto.referenceRiskTicks !== undefined && data.referenceRiskTicks !== existing.referenceRiskTicks;

    const pricingChanged =
      (dto.pointValue !== undefined && dto.pointValue !== existing.pointValue.toNumber()) ||
      (dto.tickSize !== undefined && dto.tickSize !== existing.tickSize.toNumber());

    const updated = await this.prisma.instrument.update({ where: { symbolRoot }, data });
    if (pricingChanged) await this.recomputeForInstrument(updated.id);
    else if (riskConfigChanged) await this.reattributeForInstrument(updated.id);
    return toDto(updated);
  }

  /** Remove a contract. Blocked while any execution still references it (FK + P/L integrity). */
  async remove(root: string): Promise<void> {
    const symbolRoot = root.trim().toUpperCase();
    const existing = await this.prisma.instrument.findUnique({ where: { symbolRoot } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'instrument' }, 404);
    const inUse = await this.prisma.execution.count({ where: { instrumentId: existing.id } });
    if (inUse > 0) throw AppException.of('error.instrument.inUse', { symbol: symbolRoot }, 409);
    await this.prisma.instrument.delete({ where: { symbolRoot } });
  }

  /** Recompute trades for every account that has fills on this instrument. */
  private async recomputeForInstrument(instrumentId: string): Promise<void> {
    for (const accountId of await this.accountsTrading(instrumentId)) {
      await this.reconstruction.recomputeAccount(accountId);
    }
  }

  /**
   * Re-run the risk layer (attribution, then the estimate it cascades into) for every
   * account that has fills on this instrument — without rebuilding trades or re-fetching
   * market data, since only the risk reference moved. Attribution is per-account, so this
   * also re-reads that account's other symbols; that is idempotent and keeps the pass simple.
   */
  private async reattributeForInstrument(instrumentId: string): Promise<void> {
    for (const accountId of await this.accountsTrading(instrumentId)) {
      await this.reconstruction.attributeRiskForAccount(accountId);
    }
  }

  /** Accounts with at least one fill on this instrument. */
  private async accountsTrading(instrumentId: string): Promise<string[]> {
    const rows = await this.prisma.execution.findMany({
      where: { instrumentId },
      distinct: ['accountId'],
      select: { accountId: true },
    });
    return rows.map((r) => r.accountId);
  }

  /**
   * Instruments that actually appear in the trade data — powers the Trades-page
   * symbol filter, so it lists only symbols the user has traded (not every seeded
   * future). Returns [] when there are no trades yet.
   */
  async listUsed(): Promise<InstrumentDto[]> {
    const used = await this.prisma.trade.findMany({
      select: { instrumentId: true },
      distinct: ['instrumentId'],
    });
    const ids = used.map((u) => u.instrumentId);
    if (ids.length === 0) return [];
    const rows = await this.prisma.instrument.findMany({
      where: { id: { in: ids } },
      orderBy: { symbolRoot: 'asc' },
    });
    return rows.map(toDto);
  }

  /** Map of symbol root → instrument row (for batch resolution during import). */
  async loadRootMap(): Promise<Map<string, Instrument>> {
    const rows = await this.prisma.instrument.findMany();
    return new Map(rows.map((r) => [r.symbolRoot, r]));
  }

  /**
   * Ensure a non-futures instrument exists for an imported or live-synced fill.
   * Futures symbols remain strict (must be configured with explicit contract multipliers),
   * while equity, option, crypto, and forex symbols auto-register cleanly with pointValue=1
   * so multi-asset brokers and statements never silently drop fills.
   */
  async ensureNonFuturesInstrument(
    symbolRootRaw: string,
    assetClass: 'equity' | 'option' | 'crypto' | 'forex',
    currency = 'USD',
  ): Promise<Instrument> {
    const symbolRoot = symbolRootRaw.trim().toUpperCase();
    const existing = await this.prisma.instrument.findUnique({ where: { symbolRoot } });
    if (existing) return existing;

    const tickSize = assetClass === 'forex' ? 0.0001 : assetClass === 'crypto' ? 0.0001 : 0.01;
    try {
      return await this.prisma.instrument.create({
        data: {
          symbolRoot,
          assetClass,
          databentoDataset: 'EXTERNAL',
          pointValue: 1,
          tickSize,
          currency: currency.trim().toUpperCase() || 'USD',
          description: `Auto-registered ${assetClass} instrument`,
        },
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const race = await this.prisma.instrument.findUnique({ where: { symbolRoot } });
        if (race) return race;
      }
      throw e;
    }
  }

  /** Resolve a full contract symbol (e.g. "ESM26") to its instrument + spec. */
  async resolveSpec(contractSymbol: string): Promise<ResolvedInstrument> {
    const root = extractRoot(contractSymbol);
    const inst = await this.prisma.instrument.findUnique({ where: { symbolRoot: root } });
    if (!inst) {
      throw AppException.of('error.instrument.unknownSymbol', { symbol: contractSymbol }, 422);
    }
    return { instrumentId: inst.id, spec: toSpec(inst) };
  }

  specOf(inst: Instrument): InstrumentSpec {
    return toSpec(inst);
  }
}
