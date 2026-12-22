import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { Prisma, type ImportBatch, type Job } from '@prisma/client';
import {
  appMessage,
  type ImportAccountsDto,
  type ImportBatchDto,
  type ImportPreviewDto,
  type ImportTemplate,
  type MappedPreviewRow,
  type TranslatableMessage,
} from '@trading-journal/shared';
import { canonicalContract, isDecodableContract } from '../symbology/futures';
import { PrismaService } from '../prisma/prisma.service';
import { JobsService } from '../jobs/jobs.service';
import { InProcessQueue } from '../jobs/in-process-queue';
import { EventsService } from '../events/events.service';
import { InstrumentsService } from '../instruments/instruments.service';
import { MarketDataService } from '../market-data/market-data.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { DecisionsService } from '../decisions/decisions.service';
import { AppConfigService } from '../config/app-config.service';
import { AnnotationsService } from '../annotations/annotations.service';
import { AppException } from '../common/app-error';
import { ImportTemplatesService } from './import-templates.service';
import { parseCsv } from './csv-parser';
import { mapRows } from './row-mapper';
import { detectAndParseStatement, type AutoParsedStatement } from './parsers/format-registry';
import { isZipBuffer } from './parsers/xlsx-reader';
import type { ParsedExecution } from './types';

/** Rows shown in the confirm-screen live preview. */
const PREVIEW_ROWS = 8;

interface PersistResult {
  inserted: number;
  duplicatesSkipped: number;
  accountIds: string[];
}

@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly queue: InProcessQueue,
    private readonly events: EventsService,
    private readonly instruments: InstrumentsService,
    private readonly marketData: MarketDataService,
    private readonly reconstruction: ReconstructionService,
    private readonly decisions: DecisionsService,
    private readonly templates: ImportTemplatesService,
    private readonly config: AppConfigService,
    private readonly annotations: AnnotationsService,
  ) {}

  private buildAutoTemplate(detected: AutoParsedStatement, sourceTzOverride?: string): ImportTemplate {
    return {
      id: `auto-${detected.formatId}`,
      source: detected.formatId,
      name: detected.formatLabel,
      mapping: {
        execTime: 'auto',
        account: 'auto',
        contractSymbol: 'auto',
        side: 'auto',
        qty: 'auto',
        price: 'auto',
      },
      options: {
        sourceTimezone: sourceTzOverride || detected.defaultTimezone || 'UTC',
        buyValues: ['Buy'],
        sellValues: ['Sell'],
        decimalSeparator: '.',
        delimiter: ',',
        stripThousands: true,
        priceScale: 1,
      },
    };
  }

  /**
   * Parse a dropped file's header + first rows without committing it: auto-detect
   * known broker/statement formats first, otherwise suggest a column mapping, then
   * map the sample under the applied template so the UI can show a live preview.
   */
  async preview(fileBuffer: Buffer, templateRaw?: unknown): Promise<ImportPreviewDto> {
    const requestedTz =
      templateRaw &&
      typeof templateRaw === 'object' &&
      'options' in templateRaw &&
      typeof (templateRaw as { options?: { sourceTimezone?: unknown } }).options?.sourceTimezone === 'string'
        ? (templateRaw as { options: { sourceTimezone: string } }).options.sourceTimezone
        : undefined;
    const requestedSource =
      templateRaw && typeof templateRaw === 'object' && 'source' in templateRaw
        ? String((templateRaw as { source?: unknown }).source ?? '')
        : '';

    const detected =
      requestedSource === 'generic_csv'
        ? null
        : detectAndParseStatement(fileBuffer, { sourceTimezone: requestedTz });

    if (detected) {
      const autoTemplate = this.buildAutoTemplate(detected, requestedTz);
      const mappedPreview: MappedPreviewRow[] = detected.executions.slice(0, PREVIEW_ROWS).map((e) => ({
        account: e.accountIdentifier,
        contractSymbol: e.contractSymbol,
        symbolRoot: e.symbolRoot,
        side: e.side,
        qty: e.qty,
        price: e.price,
        execTimeUtc: e.execTimeUtc,
      }));
      return {
        headers: detected.headers,
        rowCountEstimate: detected.rowCountEstimate,
        suggestedTemplate: autoTemplate,
        appliedTemplate: autoTemplate,
        mappedPreview,
        errorCount: detected.errors.length,
        missingColumns: [],
        detectedFormat: detected.formatId,
        detectedFormatLabel: detected.formatLabel,
        warnings: detected.warnings,
        skippedRows: detected.skippedRows,
        reconstructedFromTrades: detected.reconstructedFromTrades,
      };
    }

    const content = fileBuffer.toString('utf-8');
    const suggested = await this.templates.suggestFor(content);
    let applied = suggested;
    if (templateRaw !== undefined) {
      try {
        applied = this.templates.validate(templateRaw);
      } catch {
        applied = suggested; // surface the problem via missingColumns rather than erroring the preview
      }
    }

    const csv = parseCsv(content, applied.options.delimiter);
    const mapped = mapRows({ header: csv.header, rows: csv.rows.slice(0, PREVIEW_ROWS) }, applied);
    const mappedPreview: MappedPreviewRow[] = mapped.executions.map((e) => ({
      account: e.accountIdentifier,
      contractSymbol: e.contractSymbol,
      symbolRoot: e.symbolRoot,
      side: e.side,
      qty: e.qty,
      price: e.price,
      execTimeUtc: e.execTimeUtc,
    }));

    return {
      headers: csv.header,
      rowCountEstimate: csv.rows.length,
      suggestedTemplate: suggested,
      appliedTemplate: applied,
      mappedPreview,
      errorCount: mapped.errors.length,
      missingColumns: mapped.missingColumns,
    };
  }

  /**
   * Scan the whole file for the distinct accounts it contains, with per-account fill
   * counts + symbols — the import account-selection step. Uses the same mapping as a
   * real import (so counts match what would import), under the applied or suggested
   * template. Unlike `preview`, this sees the entire file, not a head slice.
   */
  async previewAccounts(fileBuffer: Buffer, templateRaw?: unknown): Promise<ImportAccountsDto> {
    const requestedTz =
      templateRaw &&
      typeof templateRaw === 'object' &&
      'options' in templateRaw &&
      typeof (templateRaw as { options?: { sourceTimezone?: unknown } }).options?.sourceTimezone === 'string'
        ? (templateRaw as { options: { sourceTimezone: string } }).options.sourceTimezone
        : undefined;
    const requestedSource =
      templateRaw && typeof templateRaw === 'object' && 'source' in templateRaw
        ? String((templateRaw as { source?: unknown }).source ?? '')
        : '';

    let executions: ParsedExecution[];
    const detected =
      requestedSource === 'generic_csv'
        ? null
        : detectAndParseStatement(fileBuffer, { sourceTimezone: requestedTz });
    if (detected) {
      executions = detected.executions;
    } else {
      const content = fileBuffer.toString('utf-8');
      const suggested = await this.templates.suggestFor(content);
      let applied = suggested;
      if (templateRaw !== undefined) {
        try {
          applied = this.templates.validate(templateRaw);
        } catch {
          applied = suggested;
        }
      }
      const csv = parseCsv(content, applied.options.delimiter);
      executions = mapRows(csv, applied).executions;
    }

    const byAccount = new Map<string, { fillCount: number; symbols: Set<string> }>();
    for (const e of executions) {
      let agg = byAccount.get(e.accountIdentifier);
      if (!agg) {
        agg = { fillCount: 0, symbols: new Set() };
        byAccount.set(e.accountIdentifier, agg);
      }
      agg.fillCount += 1;
      agg.symbols.add(e.contractSymbol);
    }

    const accounts = [...byAccount.entries()]
      .map(([identifier, v]) => ({ identifier, fillCount: v.fillCount, symbols: [...v.symbols].sort() }))
      .sort((a, b) => b.fillCount - a.fillCount || a.identifier.localeCompare(b.identifier));
    return { accounts };
  }

  /** Create the batch + job, enqueue the pipeline, and return immediately (async). */
  async createImport(
    filename: string,
    fileBuffer: Buffer,
    template: ImportTemplate,
    accounts?: string[],
  ): Promise<ImportBatchDto> {
    const job = await this.jobs.create('import', { filename });
    let batch = await this.prisma.importBatch.create({
      data: {
        label: filename,
        source: template.source,
        originalFilename: filename,
        status: 'pending',
        jobId: job.id,
        template: template as unknown as Prisma.InputJsonValue,
      },
      include: { job: true },
    });

    // Archive the original upload for record-keeping (best-effort — never blocks the
    // import). Stored under a per-batch subfolder so re-imports of the same file are
    // all retained; the batch row gets the path/hash/size.
    const archive = await this.archiveUpload(batch.id, filename, fileBuffer);
    if (archive) {
      batch = await this.prisma.importBatch.update({
        where: { id: batch.id },
        data: archive,
        include: { job: true },
      });
    }

    if (!isZipBuffer(fileBuffer) && (template.source === 'sierra_csv' || template.source === 'generic_csv')) {
      await this.templates.rememberFor(fileBuffer.toString('utf-8'), template);
    }
    this.queue.enqueue(() => this.runPipeline(batch.id, fileBuffer, template, accounts));
    return this.toDto(batch, batch.job, []);
  }

  /** Safe basename for an upload (no path traversal, no separators, bounded length). */
  private safeFilename(filename: string): string {
    const base = basename(filename).replace(/[^\w.\-]+/g, '_').slice(0, 200);
    return base.length > 0 ? base : 'upload.csv';
  }

  /**
   * Write the original upload to the archive dir under a per-batch subfolder and
   * return its path/hash/size. Best-effort: logs and returns null on failure so a
   * disk problem never fails the import itself.
   */
  private async archiveUpload(
    batchId: string,
    filename: string,
    buffer: Buffer,
  ): Promise<{ archivePath: string; fileHash: string; fileSizeBytes: number } | null> {
    try {
      const dir = join(this.config.importArchiveDir, batchId);
      await mkdir(dir, { recursive: true });
      const archivePath = join(dir, this.safeFilename(filename));
      await writeFile(archivePath, buffer);
      const fileHash = createHash('sha256').update(buffer).digest('hex');
      return { archivePath, fileHash, fileSizeBytes: buffer.byteLength };
    } catch (err) {
      this.logger.warn(`Failed to archive import ${batchId}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Read an archived original import file for download (path-checked, 404 if absent). */
  async readArchive(batchId: string): Promise<{ buffer: Buffer; filename: string }> {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch?.archivePath) throw AppException.of('error.notFound', { resource: 'file' }, 404);
    // Path-safety: the stored path must resolve under the configured archive dir.
    const root = resolve(this.config.importArchiveDir);
    const full = resolve(batch.archivePath);
    if (full !== root && !full.startsWith(root + sep)) {
      throw AppException.of('error.notFound', { resource: 'file' }, 404);
    }
    try {
      return { buffer: await readFile(full), filename: batch.originalFilename };
    } catch {
      throw AppException.of('error.notFound', { resource: 'file' }, 404);
    }
  }

  /** Best-effort removal of a batch's archived files (on batch delete). */
  private async removeArchiveDir(batchId: string): Promise<void> {
    try {
      await rm(join(this.config.importArchiveDir, batchId), { recursive: true, force: true });
    } catch (err) {
      this.logger.warn(`Failed to remove archive for ${batchId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * The full import pipeline as a background job: parse → store
   * executions (dedup) → fetch market data per (contract,day) → reconstruct trades
   * → compute MFE/MAE → mark ready. Market-data failures never abort the import.
   */
  private async runPipeline(
    batchId: string,
    fileBuffer: Buffer,
    template: ImportTemplate,
    accounts?: string[],
  ): Promise<void> {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    const jobId = batch?.jobId;
    if (!batch || !jobId) return;

    try {
      await this.jobs.setStatus(jobId, 'running', 5);
      await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'processing' } });
      this.emit(batchId, jobId, 'processing');

      let parsedExecutions: ParsedExecution[];
      const detected =
        template.source === 'generic_csv'
          ? null
          : detectAndParseStatement(fileBuffer, { sourceTimezone: template.options.sourceTimezone });
      if (detected) {
        parsedExecutions = detected.executions;
      } else {
        const csv = parseCsv(fileBuffer.toString('utf-8'), template.options.delimiter);
        const mapped = mapRows(csv, template);
        if (mapped.missingColumns.length > 0) {
          const first = mapped.missingColumns[0]!;
          throw AppException.of('error.import.unmappedRequiredField', { field: first.field }, 422);
        }
        parsedExecutions = mapped.executions;
      }

      // Account selection: keep only the chosen accounts. `undefined` = no filter
      // (import every account, back-compat); an explicit list imports only those.
      const includeSet = accounts ? new Set(accounts) : null;
      const executions = includeSet
        ? parsedExecutions.filter((e) => includeSet.has(e.accountIdentifier))
        : parsedExecutions;

      if (executions.length === 0) {
        const message = appMessage('import.empty', {});
        await this.finishBatch(batchId, jobId, message);
        return;
      }

      await this.jobs.setProgress(jobId, 20);

      const { inserted, duplicatesSkipped, accountIds } = await this.persist(batchId, executions, template.source);
      await this.prisma.importBatch.update({
        where: { id: batchId },
        data: { rowCount: executions.length },
      });
      await this.jobs.setProgress(jobId, 35);

      // Queue market-data demand for every (contract, day) this batch touched and notify
      // connected external providers (non-blocking: trades finish reconstructing immediately).
      const batchExecs = await this.prisma.execution.findMany({
        where: { importBatchId: batchId },
        select: { contractSymbol: true, execTimeUtc: true },
      });
      await this.marketData.ensureForExecutions(
        batchExecs.map((e) => ({
          contractSymbol: e.contractSymbol,
          execTimeUtc: e.execTimeUtc,
        })),
        (frac) => void this.jobs.setProgress(jobId, 35 + Math.round(frac * 40)),
      );
      await this.jobs.setProgress(jobId, 78);

      // Reconstruct + excursions for every affected account.
      for (const accountId of accountIds) {
        await this.reconstruction.recomputeAccount(accountId);
      }
      // Imports can backfill any date range, so re-derive decision grouping globally
      // (cheap when nothing moved — see DecisionsService.regroup).
      await this.decisions.regroup();
      await this.jobs.setProgress(jobId, 90);
      for (const accountId of accountIds) {
        await this.reconstruction.computeExcursionsForAccount(accountId);
      }
      // A re-import can change trade boundaries (deleting stale trades); clean up any
      // now-orphaned screenshot files.
      await this.annotations.sweepOrphans();

      const tradesReconstructed = await this.prisma.trade.count({
        where: { accountId: { in: accountIds.length ? accountIds : ['__none__'] } },
      });

      const message = appMessage('import.result', {
        rows: executions.length,
        inserted,
        duplicatesSkipped,
        accountsDiscovered: accountIds.length,
        tradesReconstructed,
      });
      await this.finishBatch(batchId, jobId, message);
    } catch (err) {
      const error: TranslatableMessage =
        err instanceof AppException
          ? { code: err.apiError.code, data: err.apiError.data }
          : { code: 'error.internal', data: {} };
      this.logger.error(`Import ${batchId} failed: ${err instanceof Error ? err.stack : String(err)}`);
      await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'failed' } });
      await this.jobs.fail(jobId, error);
      this.emit(batchId, jobId, 'failed', error);
    }
  }

  private async finishBatch(batchId: string, jobId: string, message: TranslatableMessage): Promise<void> {
    await this.prisma.importBatch.update({
      where: { id: batchId },
      data: { status: 'ready', resultMessage: message as unknown as Prisma.InputJsonValue },
    });
    await this.jobs.complete(jobId);
    this.emit(batchId, jobId, 'ready', message);
  }

  /** Upsert accounts, resolve instruments (auto-registering non-futures), insert executions with dedup. */
  private async persist(batchId: string, parsed: ParsedExecution[], sourceLabel = 'sierra_csv'): Promise<PersistResult> {
    const identifiers = [...new Set(parsed.map((p) => p.accountIdentifier))];
    // Newly discovered accounts attach to the default commission profile (if one is
    // set) so their trades pick up rates immediately; re-imported accounts keep
    // whatever profile they're already on (`update: {}`).
    const defaultProfile = await this.prisma.commissionProfile.findFirst({
      where: { isDefault: true },
      select: { id: true },
    });
    const accountByIdentifier = new Map<string, string>();
    for (const identifier of identifiers) {
      const account = await this.prisma.account.upsert({
        where: { identifier },
        create: { identifier, sourceLabel, commissionProfileId: defaultProfile?.id ?? null },
        update: {},
      });
      accountByIdentifier.set(identifier, account.id);
    }

    const rootMap = await this.instruments.loadRootMap();
    const unknownFutures: string[] = [];
    for (const p of parsed) {
      if (rootMap.has(p.symbolRoot)) continue;
      if (p.assetClass && p.assetClass !== 'futures') {
        const created = await this.instruments.ensureNonFuturesInstrument(p.symbolRoot, p.assetClass);
        rootMap.set(created.symbolRoot, created);
      } else if (!unknownFutures.includes(p.symbolRoot)) {
        unknownFutures.push(p.symbolRoot);
      }
    }
    if (unknownFutures.length > 0) {
      throw AppException.of('error.instrument.unknownSymbol', { symbol: unknownFutures.join(', ') }, 422);
    }

    // Record the raw→canonical symbol mapping (the download-once unit, reviewable in
    // Settings → Symbols). Reference year comes from the fill so single-digit years
    // disambiguate; `update: {}` preserves any manual canonical override the user set.
    const yearBySymbol = new Map<string, number>();
    for (const p of parsed) {
      if (!yearBySymbol.has(p.contractSymbol)) {
        yearBySymbol.set(p.contractSymbol, Number(p.execTimeUtc.slice(0, 4)));
      }
    }
    for (const [raw, year] of yearBySymbol) {
      await this.prisma.symbolAlias.upsert({
        where: { rawSymbol: raw },
        create: { rawSymbol: raw, canonicalSymbol: canonicalContract(raw, year), decoded: isDecodableContract(raw) },
        update: {},
      });
    }

    const rows: Prisma.ExecutionCreateManyInput[] = parsed.map((p) => ({
      importBatchId: batchId,
      accountId: accountByIdentifier.get(p.accountIdentifier)!,
      instrumentId: rootMap.get(p.symbolRoot)!.id,
      contractSymbol: p.contractSymbol,
      side: p.side,
      qty: p.qty,
      price: p.price,
      execTimeUtc: new Date(p.execTimeUtc),
      externalId: p.externalId ?? null,
      dedupKey: p.dedupKey,
      seq: p.seq,
      rawRow: p.rawRow as Prisma.InputJsonValue,
    }));

    const attempted = rows.length;
    const result = await this.prisma.execution.createMany({ data: rows, skipDuplicates: true });
    return {
      inserted: result.count,
      duplicatesSkipped: attempted - result.count,
      accountIds: [...accountByIdentifier.values()],
    };
  }

  async list(): Promise<ImportBatchDto[]> {
    const batches = await this.prisma.importBatch.findMany({
      include: { job: true },
      orderBy: { importedAt: 'desc' },
    });
    if (batches.length === 0) return [];

    const batchIds = batches.map((b) => b.id);
    const [accountLinks, execCounts] = await Promise.all([
      this.prisma.execution.findMany({
        where: { importBatchId: { in: batchIds } },
        select: { importBatchId: true, accountId: true },
        distinct: ['importBatchId', 'accountId'],
      }),
      this.prisma.execution.groupBy({
        by: ['importBatchId'],
        where: { importBatchId: { in: batchIds } },
        _count: { _all: true },
      }),
    ]);

    const accountsByBatch = new Map<string, string[]>();
    for (const link of accountLinks) {
      const list = accountsByBatch.get(link.importBatchId) ?? [];
      list.push(link.accountId);
      accountsByBatch.set(link.importBatchId, list);
    }
    const countByBatch = new Map(execCounts.map((c) => [c.importBatchId, c._count._all]));

    return batches.map((b) => {
      const isProgrammatic = b.sourceKey !== null || b.source === 'manual_reconcile';
      const rowCount = isProgrammatic ? (countByBatch.get(b.id) ?? 0) : b.rowCount;
      return this.toDto({ ...b, rowCount }, b.job, accountsByBatch.get(b.id) ?? []);
    });
  }

  /** Delete a batch's executions and recompute trades for the affected accounts. */
  async deleteBatch(batchId: string): Promise<{ executionsRemoved: number; tradesRecomputed: number }> {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw AppException.of('error.notFound', { resource: 'import' }, 404);

    const affected = await this.prisma.execution.findMany({
      where: { importBatchId: batchId },
      select: { accountId: true },
      distinct: ['accountId'],
    });
    const accountIds = affected.map((a) => a.accountId);
    const executionsRemoved = await this.prisma.execution.count({ where: { importBatchId: batchId } });

    await this.prisma.importBatch.delete({ where: { id: batchId } }); // cascades executions
    await this.removeArchiveDir(batchId);
    if (batch.jobId) {
      await this.prisma.job.delete({ where: { id: batch.jobId } }).catch(() => undefined);
    }

    let tradesRecomputed = 0;
    for (const accountId of accountIds) {
      tradesRecomputed += await this.reconstruction.recomputeAccount(accountId);
      await this.reconstruction.computeExcursionsForAccount(accountId);
    }
    await this.decisions.regroup(); // deleted trades leave clusters — re-derive
    await this.annotations.sweepOrphans(); // remove screenshots of any deleted trades
    return { executionsRemoved, tradesRecomputed };
  }

  /**
   * Delete *every* import batch (the Settings "delete all" action). Batches cascade
   * their executions, which cascade their trade links; the now-sourceless trades are
   * derived data, so they're dropped wholesale. Accounts are left in place (empty),
   * mirroring per-batch delete. Market data is shared/re-fetchable and untouched.
   */
  async deleteAllBatches(): Promise<{ batchesRemoved: number; executionsRemoved: number }> {
    const executionsRemoved = await this.prisma.execution.count();
    const jobs = await this.prisma.importBatch.findMany({
      where: { jobId: { not: null } },
      select: { jobId: true },
    });

    const { count: batchesRemoved } = await this.prisma.importBatch.deleteMany({}); // cascades executions
    await this.prisma.trade.deleteMany({}); // no executions remain → no valid trades
    await this.prisma.decision.deleteMany({}); // decisions are derived from trades
    // Clear all archived originals (every batch is gone). Best-effort.
    try {
      await rm(this.config.importArchiveDir, { recursive: true, force: true });
    } catch (err) {
      this.logger.warn(`Failed to clear import archive dir: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.annotations.sweepOrphans(); // every trade is gone → drop all screenshots
    const jobIds = jobs.map((j) => j.jobId).filter((id): id is string => id !== null);
    if (jobIds.length > 0) {
      await this.prisma.job.deleteMany({ where: { id: { in: jobIds } } }).catch(() => undefined);
    }
    return { batchesRemoved, executionsRemoved };
  }

  private emit(
    importBatchId: string,
    jobId: string,
    status: string,
    message?: TranslatableMessage,
  ): void {
    this.events.emit({ kind: 'import.updated', importBatchId, jobId, status, message: message ?? null });
  }

  private toDto(batch: ImportBatch, job: Job | null, accountIds: string[]): ImportBatchDto {
    return {
      id: batch.id,
      label: batch.label,
      source: batch.source,
      originalFilename: batch.originalFilename,
      importedAt: batch.importedAt.toISOString(),
      rowCount: batch.rowCount,
      status: batch.status,
      notes: batch.notes,
      hasArchive: batch.archivePath !== null,
      fileSizeBytes: batch.fileSizeBytes,
      job: job ? this.jobs.toSummary(job) : null,
      resultMessage: (batch.resultMessage as TranslatableMessage | null) ?? null,
      accountIds,
    };
  }
}
