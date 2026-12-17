import { Injectable } from '@nestjs/common';
import { Prisma, type Leak } from '@prisma/client';
import {
  COCKPIT_ALERT_TYPES,
  LEAK_STATUSES,
  type CockpitAlertType,
  type CreateLeakDto,
  type LeakDto,
  type LeakStatus,
  type LeakSuggestionDto,
  type UpdateLeakDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';
import { decToNum } from '../common/decimal';
import { computeLeakCost, deriveLeakTransition, type LeakAlertRow, type LeakCost } from './leak-compute';

/** Default cost window when the client doesn't specify one — a trailing quarter. */
const DEFAULT_WINDOW_DAYS = 90;
/** A tilt pattern is only suggested as a leak once it has fired at least this often in the window. */
const SUGGESTION_MIN_OCCURRENCES = 3;

/** Realized P/L: net when commission data is present, else gross. */
function realized(netPnl: Prisma.Decimal | null, grossPnl: Prisma.Decimal | null): number {
  return decToNum(netPnl) ?? decToNum(grossPnl) ?? 0;
}

/** The window alerts grouped by type, plus a trade→P/L map + currency for costing. */
interface WindowData {
  byType: Map<CockpitAlertType, LeakAlertRow[]>;
  pnlByTrade: Map<string, number>;
  currency: string | null;
}

/**
 * The leak register. Persists only the lifecycle fields; the dollar cost,
 * occurrence count, and last-seen are COMPUTED on read from the tilt alerts. Reading the
 * register also advances each leak's lifecycle (auto-reopen on recurrence, auto-verify after
 * N clean weeks) — see {@link ./leak-compute.deriveLeakTransition}.
 */
@Injectable()
export class LeaksService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every leak with its cost/occurrences over the window; lifecycle auto-advanced on read. */
  async list(from?: string, to?: string): Promise<LeakDto[]> {
    const { fromDate, toDate } = this.window(from, to);
    const [leaks, data] = await Promise.all([
      this.prisma.leak.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }] }),
      this.windowData(fromDate, toDate),
    ]);
    const out: LeakDto[] = [];
    for (const leak of leaks) {
      const current = await this.applyLifecycle(leak);
      const alerts = current.type ? (data.byType.get(current.type) ?? []) : [];
      out.push(this.toDto(current, computeLeakCost(alerts, data.pnlByTrade), data.currency));
    }
    return out;
  }

  /** Recurring tilt patterns not yet tracked as a leak, most costly first — one-click adoption. */
  async suggestions(from?: string, to?: string): Promise<LeakSuggestionDto[]> {
    const { fromDate, toDate } = this.window(from, to);
    const [tracked, data] = await Promise.all([
      this.prisma.leak.findMany({ where: { type: { not: null } }, select: { type: true } }),
      this.windowData(fromDate, toDate),
    ]);
    const trackedTypes = new Set(tracked.map((l) => l.type));
    const out: LeakSuggestionDto[] = [];
    for (const [type, alerts] of data.byType) {
      if (trackedTypes.has(type) || alerts.length < SUGGESTION_MIN_OCCURRENCES) continue;
      const cost = computeLeakCost(alerts, data.pnlByTrade);
      out.push({ type, occurrences: cost.occurrences, costUsd: cost.costUsd, currency: data.currency });
    }
    // Most costly (most negative P/L) first — the leaks worth addressing.
    return out.sort((a, b) => a.costUsd - b.costUsd);
  }

  async create(dto: CreateLeakDto): Promise<LeakDto> {
    const title = dto.title?.trim();
    if (!title) throw AppException.of('error.validation', { field: 'title' }, 422);
    const type = this.validateType(dto.type);
    const leak = await this.prisma.leak.create({ data: { title, type } });
    return this.hydrate(leak);
  }

  async update(id: string, dto: UpdateLeakDto): Promise<LeakDto> {
    const existing = await this.prisma.leak.findUnique({ where: { id } });
    if (!existing) throw AppException.of('error.notFound', { resource: 'leak' }, 404);
    const data: Prisma.LeakUpdateInput = {};

    if (dto.title !== undefined) {
      const t = dto.title.trim();
      if (!t) throw AppException.of('error.validation', { field: 'title' }, 422);
      data.title = t;
    }
    if (dto.type !== undefined) data.type = this.validateType(dto.type);
    if (dto.cleanWeeksRequired !== undefined) {
      data.cleanWeeksRequired = Math.max(0, Math.floor(dto.cleanWeeksRequired));
    }
    if (dto.correction !== undefined) {
      const c = dto.correction?.trim() || null;
      data.correction = c;
      // First time a fix is defined: stamp it (drives the N-clean-weeks verify) and, from a
      // fresh leak, advance open → correcting.
      if (c && !existing.correctionAt) data.correctionAt = new Date();
      if (c && existing.status === 'open') data.status = 'correcting';
    }
    if (dto.status !== undefined) {
      if (!LEAK_STATUSES.includes(dto.status)) {
        throw AppException.of('error.validation', { field: 'status' }, 422);
      }
      data.status = dto.status;
      // Marking fixed stamps the verify moment (an alert after it reopens the leak); going
      // back to open/correcting clears it so a later fix re-stamps.
      if (dto.status === 'fixed' && !existing.verifiedFixedAt) data.verifiedFixedAt = new Date();
      if (dto.status === 'open' || dto.status === 'correcting') data.verifiedFixedAt = null;
    }

    const updated = await this.prisma.leak.update({ where: { id }, data });
    return this.hydrate(updated);
  }

  async remove(id: string): Promise<void> {
    try {
      await this.prisma.leak.delete({ where: { id } });
    } catch {
      throw AppException.of('error.notFound', { resource: 'leak' }, 404);
    }
  }

  // --- internals -------------------------------------------------------------

  private validateType(type: CockpitAlertType | null | undefined): CockpitAlertType | null {
    if (type == null) return null;
    if (!COCKPIT_ALERT_TYPES.includes(type)) throw AppException.of('error.validation', { field: 'type' }, 422);
    return type;
  }

  private window(from?: string, to?: string): { fromDate: Date; toDate: Date } {
    const toDate = to ? new Date(to) : new Date();
    const fromDate = from ? new Date(from) : new Date(Date.now() - DEFAULT_WINDOW_DAYS * 86_400_000);
    return { fromDate, toDate };
  }

  /** Fetch the window's alerts grouped by type + the referenced trades' P/L, for costing. */
  private async windowData(fromDate: Date, toDate: Date): Promise<WindowData> {
    const alerts = await this.prisma.cockpitAlert.findMany({
      where: { createdAt: { gte: fromDate, lt: toDate } },
      select: { type: true, tradeId: true, createdAt: true },
    });
    const pnlByTrade = await this.pnlFor(alerts.map((a) => a.tradeId));
    const currency = await this.currencyFor(alerts.map((a) => a.tradeId));
    const byType = new Map<CockpitAlertType, LeakAlertRow[]>();
    for (const a of alerts) {
      const type = a.type as CockpitAlertType;
      const row: LeakAlertRow = { type, tradeId: a.tradeId, createdAtMs: a.createdAt.getTime() };
      const list = byType.get(type);
      if (list) list.push(row);
      else byType.set(type, [row]);
    }
    return { byType, pnlByTrade, currency };
  }

  /** P/L for the distinct non-null trade ids among `ids`. */
  private async pnlFor(ids: (string | null)[]): Promise<Map<string, number>> {
    const distinct = [...new Set(ids.filter((x): x is string => x != null))];
    if (distinct.length === 0) return new Map();
    const trades = await this.prisma.trade.findMany({
      where: { id: { in: distinct } },
      select: { id: true, netPnl: true, grossPnl: true },
    });
    return new Map(trades.map((t) => [t.id, realized(t.netPnl, t.grossPnl)]));
  }

  /** The single currency of the referenced trades (single-currency assumption), or null. */
  private async currencyFor(ids: (string | null)[]): Promise<string | null> {
    const first = ids.find((x): x is string => x != null);
    if (!first) return null;
    const t = await this.prisma.trade.findUnique({
      where: { id: first },
      select: { instrument: { select: { currency: true } } },
    });
    return t?.instrument.currency ?? null;
  }

  /** Compute cost for a SINGLE leak (used after create/update — avoids fetching all alerts). */
  private async hydrate(leak: Leak): Promise<LeakDto> {
    if (!leak.type) return this.toDto(leak, { costUsd: 0, occurrences: 0, lastOccurrenceMs: null }, null);
    const { fromDate, toDate } = this.window();
    const alerts = await this.prisma.cockpitAlert.findMany({
      where: { type: leak.type, createdAt: { gte: fromDate, lt: toDate } },
      select: { tradeId: true, createdAt: true },
    });
    const pnlByTrade = await this.pnlFor(alerts.map((a) => a.tradeId));
    const currency = await this.currencyFor(alerts.map((a) => a.tradeId));
    const rows: LeakAlertRow[] = alerts.map((a) => ({
      type: leak.type as CockpitAlertType,
      tradeId: a.tradeId,
      createdAtMs: a.createdAt.getTime(),
    }));
    return this.toDto(leak, computeLeakCost(rows, pnlByTrade), currency);
  }

  /** Advance a leak's lifecycle if a transition is due (idempotent; persisted on read). */
  private async applyLifecycle(leak: Leak): Promise<Leak> {
    if (!leak.type || (leak.status !== 'fixed' && leak.status !== 'correcting')) return leak;
    const [afterVerified, sinceCorrection] = await Promise.all([
      leak.status === 'fixed' && leak.verifiedFixedAt
        ? this.prisma.cockpitAlert.count({ where: { type: leak.type, createdAt: { gt: leak.verifiedFixedAt } } })
        : Promise.resolve(0),
      leak.status === 'correcting' && leak.correctionAt
        ? this.prisma.cockpitAlert.count({ where: { type: leak.type, createdAt: { gt: leak.correctionAt } } })
        : Promise.resolve(0),
    ]);
    const transition = deriveLeakTransition({
      status: leak.status,
      type: leak.type,
      correction: leak.correction,
      correctionAtMs: leak.correctionAt?.getTime() ?? null,
      verifiedFixedAtMs: leak.verifiedFixedAt?.getTime() ?? null,
      cleanWeeksRequired: leak.cleanWeeksRequired,
      hasAlertAfterVerified: afterVerified > 0,
      hasAlertSinceCorrection: sinceCorrection > 0,
      nowMs: Date.now(),
    });
    if (transition === 'reopen') {
      return this.prisma.leak.update({ where: { id: leak.id }, data: { status: 'reopened' } });
    }
    if (transition === 'verify') {
      return this.prisma.leak.update({
        where: { id: leak.id },
        data: { status: 'fixed', verifiedFixedAt: new Date() },
      });
    }
    return leak;
  }

  private toDto(leak: Leak, cost: LeakCost, currency: string | null): LeakDto {
    return {
      id: leak.id,
      type: (leak.type as CockpitAlertType | null) ?? null,
      title: leak.title,
      status: leak.status as LeakStatus,
      correction: leak.correction,
      cleanWeeksRequired: leak.cleanWeeksRequired,
      verifiedFixedAt: leak.verifiedFixedAt?.toISOString() ?? null,
      createdAt: leak.createdAt.toISOString(),
      updatedAt: leak.updatedAt.toISOString(),
      costUsd: cost.costUsd,
      occurrences: cost.occurrences,
      lastOccurrenceAt: cost.lastOccurrenceMs != null ? new Date(cost.lastOccurrenceMs).toISOString() : null,
      currency,
    };
  }
}
