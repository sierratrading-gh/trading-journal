import { Injectable, Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Prisma, type MarketDataFile } from '@prisma/client';
import {
  classifyDemandReason,
  fullGlobexSessionBoundsUtc,
  globexSessionDate,
  RESOLUTIONS,
  shouldAcceptBars,
  type Bar,
  type BarDto,
  type IngestBarsRequestDto,
  type IngestBarsResultDto,
  type MarketDataCoverageDto,
  type MarketDataFileDto,
  type MarketDataFilesPage,
  type MarketDataFilesQuery,
  type MarketDataFileSort,
  type MarketDataRequestDto,
  type MarketDataStatus,
  type MarketDataWindowDto,
  type Resolution,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { EventsService } from '../events/events.service';
import { AppException } from '../common/app-error';
import {
  canonicalContract,
  decodeFuturesContract,
  extractRoot,
} from '../symbology/futures';
import { readBarsFromParquet } from './parquet-reader';
import { writeBarsToParquet } from './parquet-writer';
import { ProviderRegistryService } from './provider-registry.service';

export interface DemandSummary {
  total: number;
  ready: number;
  queued: number;
}

interface ExecLike {
  contractSymbol: string;
  execTimeUtc: Date;
}

const DEFAULT_RESOLUTION: Resolution = '1s';
const BUFFER_MIN = 5;
const MAX_BARS_PER_INGEST = 100_000;
const CONTRACT_RE = /^[A-Z0-9._-]{1,32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROVIDER_RE = /^[a-zA-Z0-9._-]{1,64}$/;

/** Columns the Settings files table may sort on, mapped to Prisma order keys. */
const FILE_SORTABLE = new Set<MarketDataFileSort>([
  'contractSymbol',
  'tradingDate',
  'status',
  'rowCount',
  'fetchedAt',
  'createdAt',
]);
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function isResolution(v: unknown): v is Resolution {
  return typeof v === 'string' && (RESOLUTIONS as readonly string[]).includes(v);
}

/**
 * Provider-agnostic market-data store & demand coordinator.
 *
 * Core never connects outbound to market-data vendors. Instead:
 *  1. Imports, live trade closes, and manual re-fetches queue `(canonicalContract, tradingDate)`
 *     rows in `MarketDataFile` and notify connected providers over SSE (`ProviderRegistryService`).
 *  2. External providers fetch open requests via `GET /api/ingest/market-data/requests` and push
 *     normalized OHLCV bars to `POST /api/ingest/bars`.
 *  3. Core enforces resolution/finality precedence (`shouldAcceptBars`), writes GZIP Parquet
 *     atomically, and notifies callers so MFE/MAE excursions and DayType stay current.
 */
@Injectable()
export class MarketDataService {
  private readonly logger = new Logger(MarketDataService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly providers: ProviderRegistryService,
    private readonly events: EventsService,
  ) {}

  /**
   * The canonical contract a raw symbol maps to — the "download-once" key. Honors a
   * manual override from the SymbolAlias table (Settings → Symbols), falling back to
   * deterministic decode.
   */
  async resolveCanonical(rawSymbol: string, referenceYear: number): Promise<string> {
    const alias = await this.prisma.symbolAlias.findUnique({ where: { rawSymbol } });
    return alias?.canonicalSymbol ?? canonicalContract(rawSymbol, referenceYear);
  }

  /**
   * Unique (canonical contract, Globex session-day) set for a list of executions.
   */
  async planTradingDays(execs: ExecLike[]): Promise<Array<{ contract: string; date: string }>> {
    const tz = this.config.exchangeTimezone;
    const canonByRaw = new Map<string, string>();
    for (const e of execs) {
      if (!canonByRaw.has(e.contractSymbol)) {
        const year = Number(globexSessionDate(e.execTimeUtc.getTime(), tz).slice(0, 4));
        canonByRaw.set(e.contractSymbol, await this.resolveCanonical(e.contractSymbol, year));
      }
    }
    const map = new Map<string, { contract: string; date: string }>();
    for (const e of execs) {
      const date = globexSessionDate(e.execTimeUtc.getTime(), tz);
      const contract = canonByRaw.get(e.contractSymbol)!;
      const key = `${contract}|${date}`;
      if (!map.has(key)) map.set(key, { contract, date });
    }
    return [...map.values()];
  }

  /**
   * Ensure demand rows exist for every `(contract, day)` the executions touch and wake
   * connected external market-data providers immediately. Non-blocking: imports and live
   * fills complete at once even if no provider is currently running.
   */
  async ensureForExecutions(
    execs: ExecLike[],
    onProgress?: (fraction: number) => void,
  ): Promise<DemandSummary> {
    const days = await this.planTradingDays(execs);
    const today = globexSessionDate(Date.now(), this.config.exchangeTimezone);
    const summary: DemandSummary = { total: days.length, ready: 0, queued: 0 };
    const requestedContracts = new Set<string>();

    for (let i = 0; i < days.length; i += 1) {
      const { contract, date } = days[i]!;
      const isToday = date === today;
      const existing = await this.findFile(contract, date);

      if (
        existing &&
        existing.status === 'ready' &&
        !existing.provisional &&
        !isToday &&
        existing.filePath &&
        existsSync(existing.filePath)
      ) {
        summary.ready += 1;
      } else if (!existing) {
        await this.prisma.marketDataFile.create({
          data: {
            contractSymbol: contract,
            tradingDate: date,
            resolution: DEFAULT_RESOLUTION,
            provider: 'pending',
            dataset: '',
            status: 'pending',
          },
        });
        summary.queued += 1;
        requestedContracts.add(contract);
      } else if (isToday || existing.status === 'pending' || !existing.filePath || !existsSync(existing.filePath)) {
        // Keep any existing filePath intact so a live chart never blanks out while an
        // updated same-day snapshot is in flight.
        await this.prisma.marketDataFile.update({
          where: { id: existing.id },
          data: { status: 'pending', error: null, provisional: isToday ? true : existing.provisional },
        });
        summary.queued += 1;
        requestedContracts.add(contract);
      } else if (existing.provisional || existing.resolution !== '1s') {
        // Ready provisional/coarse bars exist; leave ready for charts while waking upgrade providers.
        summary.ready += 1;
        requestedContracts.add(contract);
      }
      onProgress?.((i + 1) / days.length);
    }

    if (requestedContracts.size > 0) {
      this.providers.notifyDemand([...requestedContracts]);
    }
    return summary;
  }

  /**
   * List open market-data demand requests (`missing` and optionally `upgrade`) for
   * authenticated external market-data providers (`GET /api/ingest/market-data/requests`).
   */
  async listRequests(opts?: {
    includeUpgrades?: boolean;
    sameDay?: boolean;
    limit?: number;
  }): Promise<MarketDataRequestDto[]> {
    const includeUpgrades = opts?.includeUpgrades !== false;
    const limit = clamp(Math.trunc(Number(opts?.limit) || 250), 1, 1000);
    const tz = this.config.exchangeTimezone;
    const today = globexSessionDate(Date.now(), tz);

    const where: Prisma.MarketDataFileWhereInput = includeUpgrades
      ? {
          OR: [
            { status: 'pending' },
            { status: 'ready', provisional: true },
            { status: 'ready', resolution: { not: '1s' } },
          ],
        }
      : { status: 'pending' };

    if (opts?.sameDay === true) where.tradingDate = today;
    else if (opts?.sameDay === false) where.tradingDate = { not: today };

    const rows = await this.prisma.marketDataFile.findMany({
      where,
      orderBy: [{ tradingDate: 'desc' }, { contractSymbol: 'asc' }],
      take: limit,
    });

    const out: MarketDataRequestDto[] = [];
    for (const row of rows) {
      const reason = classifyDemandReason({
        status: row.status,
        resolution: row.resolution,
        provisional: row.provisional,
      });
      if (!reason) continue;

      const year = Number(row.tradingDate.slice(0, 4));
      const decoded = decodeFuturesContract(row.contractSymbol, year);
      const bounds = fullGlobexSessionBoundsUtc(row.tradingDate, tz, BUFFER_MIN);

      out.push({
        id: row.id,
        contractSymbol: row.contractSymbol,
        symbolRoot: extractRoot(row.contractSymbol),
        decoded: decoded
          ? { root: decoded.root, monthCode: decoded.monthCode, month: decoded.month, year: decoded.year }
          : null,
        tradingDate: row.tradingDate,
        windowStartUtc: new Date(bounds.fromMs).toISOString(),
        windowEndUtc: new Date(bounds.toMs).toISOString(),
        isToday: row.tradingDate === today,
        reason,
        currentResolution: row.status === 'ready' || (row.filePath && existsSync(row.filePath)) ? row.resolution : null,
        currentProvisional: row.provisional,
      });
    }
    return out;
  }

  /**
   * Accept an OHLCV bar payload (or `gap`/`failed` report) from an external provider,
   * enforcing resolution/finality precedence and writing Parquet atomically.
   */
  async ingestBars(dto: IngestBarsRequestDto): Promise<IngestBarsResultDto> {
    const rawSymbol = (dto.contractSymbol ?? '').trim().toUpperCase();
    if (!CONTRACT_RE.test(rawSymbol)) {
      throw AppException.of('error.validation', { field: 'contractSymbol' }, 422);
    }
    const tradingDate = (dto.tradingDate ?? '').trim();
    if (!DATE_RE.test(tradingDate)) {
      throw AppException.of('error.validation', { field: 'tradingDate' }, 422);
    }
    const provider = (dto.provider ?? '').trim();
    if (!PROVIDER_RE.test(provider)) {
      throw AppException.of('error.validation', { field: 'provider' }, 422);
    }
    const resolution: Resolution = dto.resolution ?? DEFAULT_RESOLUTION;
    if (!isResolution(resolution)) {
      throw AppException.of('error.validation', { field: 'resolution' }, 422);
    }
    const status = dto.status ?? 'ready';
    if (status !== 'ready' && status !== 'gap' && status !== 'failed') {
      throw AppException.of('error.validation', { field: 'status' }, 422);
    }

    const year = Number(tradingDate.slice(0, 4));
    const contractSymbol = await this.resolveCanonical(rawSymbol, year);
    if (!CONTRACT_RE.test(contractSymbol)) {
      throw AppException.of('error.validation', { field: 'contractSymbol' }, 422);
    }

    const isToday = tradingDate === globexSessionDate(Date.now(), this.config.exchangeTimezone);
    // Any read of the still-open session is inherently provisional (more bars may print).
    const provisional = Boolean(dto.provisional) || isToday;

    const existing = await this.findFile(contractSymbol, tradingDate);
    const hasExistingBars = Boolean(existing?.filePath && existsSync(existing.filePath));

    if (status === 'gap' || status === 'failed') {
      // Never let a secondary provider's gap/error wipe working bars already on disk.
      if (hasExistingBars && !dto.force) {
        if (existing && existing.status === 'pending') {
          // Restore ready status on the preserved file so it doesn't stay pending forever.
          await this.prisma.marketDataFile.update({
            where: { id: existing.id },
            data: { status: 'ready', error: null },
          });
        }
        return {
          accepted: false,
          contractSymbol,
          tradingDate,
          status: 'ready',
          rowCount: existing?.rowCount ?? 0,
          resolution: existing?.resolution ?? resolution,
          provisional: existing?.provisional ?? true,
          reason: 'existing_bars_preserved',
        };
      }

      await this.prisma.marketDataFile.upsert({
        where: { contractSymbol_tradingDate: { contractSymbol, tradingDate } },
        create: {
          contractSymbol,
          tradingDate,
          resolution,
          provider,
          dataset: (dto.dataset ?? '').slice(0, 64),
          status,
          rowCount: 0,
          provisional: false,
          error: status === 'failed' ? (dto.error ?? 'provider fetch failed').slice(0, 500) : null,
          fetchedAt: new Date(),
        },
        update: {
          provider,
          dataset: (dto.dataset ?? '').slice(0, 64),
          status,
          rowCount: 0,
          error: status === 'failed' ? (dto.error ?? 'provider fetch failed').slice(0, 500) : null,
          fetchedAt: new Date(),
        },
      });
      this.events.emit({ kind: 'marketData.updated', contractSymbol });
      return {
        accepted: true,
        contractSymbol,
        tradingDate,
        status,
        rowCount: 0,
        resolution,
        provisional: false,
      };
    }

    // status === 'ready'
    const bars = dto.bars ?? [];
    if (!Array.isArray(bars) || bars.length === 0 || bars.length > MAX_BARS_PER_INGEST) {
      throw AppException.of('error.validation', { field: 'bars' }, 422);
    }

    // Compare against any bars already on disk (even if the row was temporarily marked
    // `pending` for a post-close refresh, `hasExistingBars` preserves higher-quality data).
    const existingMeta =
      existing && hasExistingBars
        ? { status: 'ready' as const, resolution: existing.resolution, provisional: existing.provisional }
        : null;

    if (!shouldAcceptBars(existingMeta, { resolution, provisional, force: dto.force })) {
      return {
        accepted: false,
        contractSymbol,
        tradingDate,
        status: existing?.status ?? 'ready',
        rowCount: existing?.rowCount ?? 0,
        resolution: existing?.resolution ?? resolution,
        provisional: existing?.provisional ?? false,
        reason: 'precedence_rejected',
      };
    }

    const outPath = join(this.config.marketDataDir, contractSymbol, `${tradingDate}.parquet`);
    let rowCount: number;
    try {
      rowCount = await writeBarsToParquet(outPath, this.config.marketDataDir, bars);
    } catch (err) {
      this.logger.warn(`Invalid bar payload for ${contractSymbol} ${tradingDate}: ${String(err)}`);
      throw AppException.of('error.validation', { field: 'bars' }, 422);
    }

    await this.prisma.marketDataFile.upsert({
      where: { contractSymbol_tradingDate: { contractSymbol, tradingDate } },
      create: {
        contractSymbol,
        tradingDate,
        resolution,
        provider,
        dataset: (dto.dataset ?? '').slice(0, 64),
        filePath: outPath,
        rowCount,
        status: 'ready',
        provisional,
        error: null,
        fetchedAt: new Date(),
      },
      update: {
        resolution,
        provider,
        dataset: (dto.dataset ?? '').slice(0, 64),
        filePath: outPath,
        rowCount,
        status: 'ready',
        provisional,
        error: null,
        fetchedAt: new Date(),
      },
    });

    this.events.emit({ kind: 'marketData.updated', contractSymbol });
    return {
      accepted: true,
      contractSymbol,
      tradingDate,
      status: 'ready',
      rowCount,
      resolution,
      provisional,
    };
  }

  /**
   * Queue one registry row for re-fetch by connected providers. Keeps any existing
   * Parquet file on disk while `pending` so charts remain viewable until replaced.
   */
  async refetchFile(id: string): Promise<{ contractSymbol: string; tradingDate: string }> {
    const file = await this.prisma.marketDataFile.findUnique({ where: { id } });
    if (!file) throw AppException.of('error.notFound', { resource: 'marketDataFile' }, 404);
    await this.prisma.marketDataFile.update({
      where: { id },
      data: { status: 'pending', error: null },
    });
    this.providers.notifyDemand([file.contractSymbol]);
    return { contractSymbol: file.contractSymbol, tradingDate: file.tradingDate };
  }

  /**
   * Queue every `(contract, day)` touched by stored executions as `pending` and notify
   * connected market-data providers.
   */
  async refetchAll(): Promise<{ days: number }> {
    const execs = await this.prisma.execution.findMany({
      select: { contractSymbol: true, execTimeUtc: true },
    });
    const days = await this.planTradingDays(execs);
    for (const { contract, date } of days) {
      await this.prisma.marketDataFile.upsert({
        where: { contractSymbol_tradingDate: { contractSymbol: contract, tradingDate: date } },
        create: {
          contractSymbol: contract,
          tradingDate: date,
          resolution: DEFAULT_RESOLUTION,
          provider: 'pending',
          dataset: '',
          status: 'pending',
        },
        update: { status: 'pending', error: null },
      });
    }
    if (days.length > 0) {
      this.providers.notifyDemand(days.map((d) => d.contract));
    }
    return { days: days.length };
  }

  /**
   * Request a fresh read of one `(canonicalContract, tradingDate)` — used by the
   * post-close timer to extend a same-day session past the exit candle. Preserves any
   * existing Parquet file on disk while `pending`.
   */
  async refreshContractDay(contract: string, date: string): Promise<MarketDataStatus> {
    await this.prisma.marketDataFile.upsert({
      where: { contractSymbol_tradingDate: { contractSymbol: contract, tradingDate: date } },
      create: {
        contractSymbol: contract,
        tradingDate: date,
        resolution: DEFAULT_RESOLUTION,
        provider: 'pending',
        dataset: '',
        status: 'pending',
      },
      update: { status: 'pending', error: null },
    });
    this.providers.notifyDemand([contract]);
    return 'pending';
  }

  /**
   * Wake connected providers to upgrade settled sessions that are still `provisional`
   * or coarser than `1s` (e.g. after Globex 17:00 ET close or on boot). Does NOT blank
   * out `ready` status — upgrade providers see them via `reason: 'upgrade'` in `/requests`.
   */
  async refreshProvisional(): Promise<number> {
    const today = globexSessionDate(Date.now(), this.config.exchangeTimezone);
    const rows = await this.prisma.marketDataFile.findMany({
      where: {
        tradingDate: { lt: today },
        OR: [
          { status: 'pending' },
          { status: 'ready', provisional: true },
          { status: 'ready', resolution: { not: '1s' } },
        ],
      },
      select: { contractSymbol: true },
    });
    if (rows.length > 0) {
      this.providers.notifyDemand(rows.map((r) => r.contractSymbol));
      this.logger.log(`Notified providers for ${rows.length} pending/upgradeable market-data session(s)`);
    }
    return rows.length;
  }

  /**
   * Coverage summary for Settings → Data: how many trades currently have no ready chart
   * bars, plus pending & provisional session counts.
   */
  async coverage(accountIds?: string[]): Promise<MarketDataCoverageDto> {
    const [trades, files] = await Promise.all([
      this.prisma.trade.findMany({
        where: accountIds && accountIds.length ? { accountId: { in: accountIds } } : {},
        select: { contractSymbol: true, openedAtUtc: true },
      }),
      this.prisma.marketDataFile.findMany({
        select: { contractSymbol: true, tradingDate: true, status: true, provisional: true, filePath: true },
      }),
    ]);

    const pendingDays = files.filter((f) => f.status === 'pending').length;
    const provisionalDays = files.filter((f) => f.status === 'ready' && f.provisional).length;
    if (trades.length === 0) {
      return { uncoveredTrades: 0, pendingDays, provisionalDays, contractDays: [] };
    }

    const covered = new Set(
      files
        .filter((f) => (f.status === 'ready' || f.filePath !== null) && f.filePath && existsSync(f.filePath))
        .map((f) => `${f.contractSymbol}|${f.tradingDate}`),
    );

    const tz = this.config.exchangeTimezone;
    const canonByRaw = new Map<string, string>();
    const byDay = new Map<string, { contractSymbol: string; tradingDate: string; trades: number }>();
    let uncoveredTrades = 0;

    for (const t of trades) {
      const date = globexSessionDate(t.openedAtUtc.getTime(), tz);
      let canon = canonByRaw.get(t.contractSymbol);
      if (!canon) {
        canon = await this.resolveCanonical(t.contractSymbol, Number(date.slice(0, 4)));
        canonByRaw.set(t.contractSymbol, canon);
      }
      const key = `${canon}|${date}`;
      if (covered.has(key)) continue;
      uncoveredTrades += 1;
      const day = byDay.get(key) ?? { contractSymbol: canon, tradingDate: date, trades: 0 };
      day.trades += 1;
      byDay.set(key, day);
    }

    const contractDays = [...byDay.values()].sort(
      (a, b) => a.contractSymbol.localeCompare(b.contractSymbol) || a.tradingDate.localeCompare(b.tradingDate),
    );
    return { uncoveredTrades, pendingDays, provisionalDays, contractDays };
  }

  /**
   * Which of the given trades have readable chart bars on disk for their opening session.
   */
  async readyTradeIds(
    trades: Array<{ id: string; contractSymbol: string; openedAtUtc: Date }>,
  ): Promise<Set<string>> {
    if (trades.length === 0) return new Set();
    const files = await this.prisma.marketDataFile.findMany({
      where: { filePath: { not: null } },
      select: { contractSymbol: true, tradingDate: true, filePath: true },
    });
    const ready = new Set(
      files.filter((f) => f.filePath && existsSync(f.filePath)).map((f) => `${f.contractSymbol}|${f.tradingDate}`),
    );
    const tz = this.config.exchangeTimezone;
    const canonByRaw = new Map<string, string>();
    const out = new Set<string>();
    for (const t of trades) {
      const date = globexSessionDate(t.openedAtUtc.getTime(), tz);
      let canon = canonByRaw.get(t.contractSymbol);
      if (!canon) {
        canon = await this.resolveCanonical(t.contractSymbol, Number(date.slice(0, 4)));
        canonByRaw.set(t.contractSymbol, canon);
      }
      if (ready.has(`${canon}|${date}`)) out.add(t.id);
    }
    return out;
  }

  /**
   * Queue every uncovered trade session as `pending` and wake connected providers to
   * fulfill missing + provisional sessions.
   */
  async syncMissing(): Promise<{ days: number }> {
    const { contractDays } = await this.coverage();
    for (const { contractSymbol, tradingDate } of contractDays) {
      await this.prisma.marketDataFile.upsert({
        where: { contractSymbol_tradingDate: { contractSymbol, tradingDate } },
        create: {
          contractSymbol,
          tradingDate,
          resolution: DEFAULT_RESOLUTION,
          provider: 'pending',
          dataset: '',
          status: 'pending',
        },
        update: { status: 'pending', error: null },
      });
    }
    const upgradeCount = await this.refreshProvisional();
    if (contractDays.length > 0) {
      this.providers.notifyDemand(contractDays.map((d) => d.contractSymbol));
    }
    return { days: contractDays.length + upgradeCount };
  }

  async listFiles(query: MarketDataFilesQuery): Promise<MarketDataFilesPage> {
    const pageSize = clamp(Math.trunc(Number(query.pageSize) || DEFAULT_PAGE_SIZE), 1, MAX_PAGE_SIZE);
    const sortBy: MarketDataFileSort =
      query.sortBy && FILE_SORTABLE.has(query.sortBy) ? query.sortBy : 'tradingDate';
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';

    const total = await this.prisma.marketDataFile.count();
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = clamp(Math.trunc(Number(query.page) || 1), 1, totalPages);

    const rows = await this.prisma.marketDataFile.findMany({
      orderBy: [{ [sortBy]: sortDir }, { id: 'asc' }] as Prisma.MarketDataFileOrderByWithRelationInput[],
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const items = await Promise.all(rows.map((r) => this.toFileDto(r)));
    return { items, total, page, pageSize };
  }

  async deleteFile(id: string): Promise<{ contractSymbol: string; tradingDate: string }> {
    const file = await this.prisma.marketDataFile.findUnique({ where: { id } });
    if (!file) throw AppException.of('error.notFound', { resource: 'marketDataFile' }, 404);

    if (file.filePath) await this.removeParquet(file.filePath);
    await this.prisma.marketDataFile.delete({ where: { id } });
    return { contractSymbol: file.contractSymbol, tradingDate: file.tradingDate };
  }

  async deleteAllFiles(): Promise<{ filesRemoved: number }> {
    const files = await this.prisma.marketDataFile.findMany({ select: { filePath: true } });
    for (const file of files) {
      if (file.filePath) await this.removeParquet(file.filePath);
    }
    const { count } = await this.prisma.marketDataFile.deleteMany({});
    return { filesRemoved: count };
  }

  private async toFileDto(file: MarketDataFile): Promise<MarketDataFileDto> {
    return {
      id: file.id,
      contractSymbol: file.contractSymbol,
      tradingDate: file.tradingDate,
      resolution: file.resolution,
      provider: file.provider,
      dataset: file.dataset,
      status: file.status,
      rowCount: file.rowCount,
      sizeBytes: await this.fileSize(file.filePath),
      provisional: file.provisional,
      error: file.error,
      fetchedAt: file.fetchedAt ? file.fetchedAt.toISOString() : null,
      createdAt: file.createdAt.toISOString(),
    };
  }

  private async fileSize(filePath: string | null): Promise<number | null> {
    if (!filePath) return null;
    try {
      return (await stat(filePath)).size;
    } catch {
      return null;
    }
  }

  private async removeParquet(filePath: string): Promise<void> {
    const root = this.config.marketDataDir;
    const resolved = resolve(filePath);
    if (resolved !== root && !resolved.startsWith(root + sep)) {
      this.logger.warn(`Refusing to delete market-data file outside ${root}: ${resolved}`);
      return;
    }
    try {
      await rm(resolved, { force: true });
      await rmdir(dirname(resolved)).catch(() => undefined);
    } catch (err) {
      this.logger.warn(`Failed to delete parquet ${resolved}: ${String(err)}`);
    }
  }

  /**
   * Read all stored bars for a set of Globex session dates, time-sorted. Also returns
   * the coarsest resolution across the read files so the frontend snaps execution markers
   * to the actual candle width (`1s`, `5s`, or `1m`).
   */
  async readBarsForDates(contractSymbol: string, dates: string[]): Promise<Bar[]> {
    const bars: Bar[] = [];
    for (const date of dates) {
      const contract = await this.resolveCanonical(contractSymbol, Number(date.slice(0, 4)));
      const reg = await this.findFile(contract, date);
      if (reg?.filePath && existsSync(reg.filePath)) {
        try {
          bars.push(...(await readBarsFromParquet(reg.filePath)));
        } catch (err) {
          this.logger.warn(`Failed to read parquet ${reg.filePath}: ${String(err)}`);
        }
      }
    }
    bars.sort((a, b) => a.timeUtcMs - b.timeUtcMs);
    return bars;
  }

  async readBarsForTrade(
    contractSymbol: string,
    openedAt: Date,
    closedAt: Date | null,
  ): Promise<Bar[]> {
    const tz = this.config.exchangeTimezone;
    const dates = new Set<string>([globexSessionDate(openedAt.getTime(), tz)]);
    if (closedAt) dates.add(globexSessionDate(closedAt.getTime(), tz));
    return this.readBarsForDates(contractSymbol, [...dates]);
  }

  async readBarsForRoot(symbolRoot: string, fromMs: number, toMs: number): Promise<Bar[]> {
    const tz = this.config.exchangeTimezone;
    const dates = new Set<string>([globexSessionDate(fromMs, tz), globexSessionDate(toMs, tz)]);
    const bars: Bar[] = [];
    for (const date of dates) {
      const file = await this.prisma.marketDataFile.findFirst({
        where: {
          tradingDate: date,
          filePath: { not: null },
          contractSymbol: { startsWith: symbolRoot },
        },
        orderBy: { rowCount: 'desc' },
      });
      if (file?.filePath && existsSync(file.filePath)) {
        try {
          bars.push(...(await readBarsFromParquet(file.filePath)));
        } catch (err) {
          this.logger.warn(`Failed to read parquet ${file.filePath}: ${String(err)}`);
        }
      }
    }
    bars.sort((a, b) => a.timeUtcMs - b.timeUtcMs);
    return bars;
  }

  async buildRangeWindowDto(
    contractSymbol: string,
    fromMs: number,
    toMs: number,
  ): Promise<MarketDataWindowDto> {
    const tz = this.config.exchangeTimezone;
    const dates = new Set<string>([globexSessionDate(fromMs, tz), globexSessionDate(toMs, tz)]);
    const bars = await this.readBarsForDates(contractSymbol, [...dates]);
    const fromDate = globexSessionDate(fromMs, tz);
    const fromReg = await this.findFile(
      await this.resolveCanonical(contractSymbol, Number(fromDate.slice(0, 4))),
      fromDate,
    );

    const barDtos: BarDto[] = bars.map((b) => ({
      time: Math.floor(b.timeUtcMs / 1000),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
    const sessionWindow =
      barDtos.length > 0 ? { from: barDtos[0]!.time, to: barDtos[barDtos.length - 1]!.time } : null;

    return {
      status: this.windowStatus(fromReg, barDtos.length > 0),
      contractSymbol,
      resolution: fromReg?.resolution ?? DEFAULT_RESOLUTION,
      bars: barDtos,
      tradeWindow: { from: Math.floor(fromMs / 1000), to: Math.floor(toMs / 1000) },
      sessionWindow,
    };
  }

  async buildWindowDto(
    contractSymbol: string,
    openedAt: Date,
    closedAt: Date | null,
  ): Promise<MarketDataWindowDto> {
    const tz = this.config.exchangeTimezone;
    const bars = await this.readBarsForTrade(contractSymbol, openedAt, closedAt);
    const openDate = globexSessionDate(openedAt.getTime(), tz);
    const openReg = await this.findFile(
      await this.resolveCanonical(contractSymbol, Number(openDate.slice(0, 4))),
      openDate,
    );

    const barDtos: BarDto[] = bars.map((b) => ({
      time: Math.floor(b.timeUtcMs / 1000),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));

    const openSec = Math.floor(openedAt.getTime() / 1000);
    const closeSec = closedAt ? Math.floor(closedAt.getTime() / 1000) : null;
    const sessionWindow =
      barDtos.length > 0 ? { from: barDtos[0]!.time, to: barDtos[barDtos.length - 1]!.time } : null;

    return {
      status: this.windowStatus(openReg, barDtos.length > 0),
      contractSymbol,
      resolution: openReg?.resolution ?? DEFAULT_RESOLUTION,
      bars: barDtos,
      tradeWindow: { from: openSec, to: closeSec },
      sessionWindow,
    };
  }

  private windowStatus(
    reg: { status: string } | null,
    hasBars: boolean,
  ): MarketDataWindowDto['status'] {
    if (hasBars) return 'ready';
    return reg ? (reg.status as MarketDataWindowDto['status']) : 'missing';
  }

  private findFile(contractSymbol: string, tradingDate: string) {
    return this.prisma.marketDataFile.findUnique({
      where: {
        contractSymbol_tradingDate: {
          contractSymbol,
          tradingDate,
        },
      },
    });
  }
}
