import { Controller, Delete, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  appMessage,
  type ImportAccountsDto,
  type ImportBatchDto,
  type ImportPreviewDto,
  type ImportTemplate,
  type TranslatableMessage,
} from '@trading-journal/shared';
import { ImportService } from './import.service';
import { ImportTemplatesService } from './import-templates.service';
import { isZipBuffer } from './parsers/xlsx-reader';
import { AppException } from '../common/app-error';

// @fastify/multipart augments the request with .parts(); narrow to what we use.
interface MultipartPart {
  type: 'file' | 'field';
  fieldname?: string;
  filename?: string;
  value?: unknown;
  toBuffer?: () => Promise<Buffer>;
}

interface MultipartBody {
  fileBuffer?: Buffer;
  filename?: string;
  /** Parsed JSON of the optional `template` form field (the user's confirmed mapping). */
  templateRaw?: unknown;
  /**
   * Parsed JSON of the optional `accounts` field — account identifiers to *include*.
   * Undefined = no filter (import every account, back-compat); [] = import none.
   */
  accounts?: string[];
}

/** Read the uploaded file and the optional `template` / `accounts` fields from a multipart body. */
async function readMultipart(req: FastifyRequest): Promise<MultipartBody> {
  const parts = (req as unknown as { parts?: () => AsyncIterableIterator<MultipartPart> }).parts;
  if (!parts) return {};
  const out: MultipartBody = {};
  for await (const part of parts.call(req)) {
    if (part.type === 'file' && part.toBuffer) {
      out.fileBuffer = await part.toBuffer();
      out.filename = part.filename;
    } else if (part.type === 'field' && part.fieldname === 'template' && typeof part.value === 'string') {
      try {
        out.templateRaw = JSON.parse(part.value);
      } catch {
        // leave undefined → upload falls back to the default template
      }
    } else if (part.type === 'field' && part.fieldname === 'accounts' && typeof part.value === 'string') {
      try {
        const parsed: unknown = JSON.parse(part.value);
        if (Array.isArray(parsed)) out.accounts = parsed.filter((x): x is string => typeof x === 'string');
      } catch {
        // leave undefined → no account filter
      }
    }
  }
  return out;
}

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

/** Reject empty, oversized, or unrecognized binary files (allowing `.xlsx` ZIP workbooks). */
function assertStatementBuffer(buf: Buffer | undefined): asserts buf is Buffer {
  if (!buf || buf.length === 0 || buf.length > MAX_IMPORT_BYTES) {
    throw AppException.of('error.import.noRows', {}, 400);
  }
  if (isZipBuffer(buf)) return;
  if (buf.subarray(0, 8192).includes(0)) {
    throw AppException.of('error.import.noRows', {}, 400);
  }
}

@Controller('imports')
export class ImportController {
  constructor(
    private readonly importService: ImportService,
    private readonly templates: ImportTemplatesService,
  ) {}

  /**
   * Parse a dropped file's header + first rows without committing it: returns the
   * detected columns, a suggested mapping/options, and a live preview of how the
   * first rows map under the applied template. Accepts an optional `template` field
   * so the confirm screen can re-preview as the user edits the mapping/timezone.
   */
  @Post('preview')
  async preview(@Req() req: FastifyRequest): Promise<ImportPreviewDto> {
    const { fileBuffer, templateRaw } = await readMultipart(req);
    assertStatementBuffer(fileBuffer);
    return this.importService.preview(fileBuffer, templateRaw);
  }

  /**
   * Upload a file plus the confirmed `template`; returns the created batch (job
   * queued). The template is validated and persisted on the batch. If no template
   * is sent, the default Sierra mapping applies (back-compat).
   */
  @Post()
  async upload(@Req() req: FastifyRequest): Promise<ImportBatchDto> {
    const { fileBuffer, filename, templateRaw, accounts } = await readMultipart(req);
    assertStatementBuffer(fileBuffer);

    let template: ImportTemplate;
    try {
      template = templateRaw !== undefined ? this.templates.validate(templateRaw) : this.templates.getDefault();
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'invalid template';
      throw AppException.of('error.import.invalidTemplate', { reason }, 422);
    }

    return this.importService.createImport(filename || 'upload.csv', fileBuffer, template, accounts);
  }

  /**
   * Scan the *whole* uploaded file (not just the preview slice) for the distinct
   * accounts it contains, with per-account fill counts + symbols. Powers the import
   * account-selection step, where the user picks which accounts to import.
   */
  @Post('accounts')
  async accounts(@Req() req: FastifyRequest): Promise<ImportAccountsDto> {
    const { fileBuffer, templateRaw } = await readMultipart(req);
    assertStatementBuffer(fileBuffer);
    return this.importService.previewAccounts(fileBuffer, templateRaw);
  }

  @Get()
  list(): Promise<ImportBatchDto[]> {
    return this.importService.list();
  }

  /** Download the archived original upload for a batch (record-keeping). */
  @Get(':id/file')
  async download(@Param('id') id: string, @Res() reply: FastifyReply): Promise<void> {
    const { buffer, filename } = await this.importService.readArchive(id);
    void reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`)
      .send(buffer);
  }

  @Delete()
  async removeAll(): Promise<{ message: TranslatableMessage }> {
    const { batchesRemoved, executionsRemoved } = await this.importService.deleteAllBatches();
    return { message: appMessage('delete.import.allDone', { batchesRemoved, executionsRemoved }) };
  }

  @Delete(':id')
  async remove(@Param('id') id: string): Promise<{ message: TranslatableMessage }> {
    const { executionsRemoved, tradesRecomputed } = await this.importService.deleteBatch(id);
    return { message: appMessage('delete.import.done', { executionsRemoved, tradesRecomputed }) };
  }
}
