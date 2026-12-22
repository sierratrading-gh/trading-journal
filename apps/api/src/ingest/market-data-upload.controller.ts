import { Controller, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { RESOLUTIONS, type Resolution } from '@trading-journal/shared';
import { AppException } from '../common/app-error';
import { parseOhlcvCsv } from '../market-data/ohlcv-csv';
import { IngestService } from './ingest.service';

const MAX_OHLCV_BYTES = 15 * 1024 * 1024;

interface MultipartPart {
  type: 'file' | 'field';
  fieldname?: string;
  filename?: string;
  value?: unknown;
  toBuffer?: () => Promise<Buffer>;
}

/**
 * Browser-facing endpoint for uploading custom OHLCV market-data CSV/TSV files
 * directly into the Parquet bar store (reusing `IngestService.ingestBars()` so
 * MFE/MAE excursions and Day-Type classification recompute automatically).
 */
@Controller('market-data')
export class MarketDataUploadController {
  constructor(private readonly ingest: IngestService) {}

  @Post('upload-csv')
  async uploadCsv(@Req() req: FastifyRequest): Promise<{
    contractSymbol: string;
    resolution: Resolution;
    totalBars: number;
    skippedRows: number;
    tradingDays: string[];
  }> {
    const parts = (req as unknown as { parts?: () => AsyncIterableIterator<MultipartPart> }).parts;
    if (!parts) throw AppException.of('error.import.noRows', {}, 400);

    let fileBuffer: Buffer | undefined;
    let contractSymbol = '';
    let resolutionRaw = '1m';
    let sourceTimezone = 'UTC';
    let force = false;

    for await (const part of parts.call(req)) {
      if (part.type === 'file' && part.toBuffer) {
        fileBuffer = await part.toBuffer();
      } else if (part.type === 'field' && typeof part.value === 'string') {
        if (part.fieldname === 'contractSymbol') contractSymbol = part.value.trim().toUpperCase();
        else if (part.fieldname === 'resolution') resolutionRaw = part.value.trim();
        else if (part.fieldname === 'sourceTimezone') sourceTimezone = part.value.trim() || 'UTC';
        else if (part.fieldname === 'force') force = part.value === 'true' || part.value === '1';
      }
    }

    if (!fileBuffer || fileBuffer.length === 0 || fileBuffer.length > MAX_OHLCV_BYTES || fileBuffer.subarray(0, 8192).includes(0)) {
      throw AppException.of('error.import.noRows', {}, 400);
    }
    if (!contractSymbol || contractSymbol.length > 32) {
      throw AppException.of('error.validation', { field: 'contractSymbol' }, 422);
    }
    const resolution: Resolution = (RESOLUTIONS as readonly string[]).includes(resolutionRaw)
      ? (resolutionRaw as Resolution)
      : '1m';

    const parsed = parseOhlcvCsv(fileBuffer.toString('utf-8'), sourceTimezone);
    if (parsed.totalBars === 0) {
      throw AppException.of('error.import.noRows', {}, 422);
    }

    const tradingDays: string[] = [];
    for (const [tradingDate, bars] of parsed.byTradingDate.entries()) {
      await this.ingest.ingestBars({
        contractSymbol,
        tradingDate,
        provider: 'csv-upload',
        dataset: 'CUSTOM_CSV',
        resolution,
        provisional: false,
        status: 'ready',
        force,
        bars,
      });
      tradingDays.push(tradingDate);
    }

    return {
      contractSymbol,
      resolution,
      totalBars: parsed.totalBars,
      skippedRows: parsed.skippedRows,
      tradingDays: tradingDays.sort(),
    };
  }
}
