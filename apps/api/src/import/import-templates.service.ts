import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  DEFAULT_SIERRA_TEMPLATE,
  REQUIRED_CANONICAL_FIELDS,
  parseImportTemplate,
  sniffDelimiter,
  suggestImportTemplate,
  type ImportTemplate,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { parseCsv } from './csv-parser';

const SAVED_TEMPLATE_KEY_PREFIX = 'import.template.';

/**
 * The importer is mapping-driven: the UI suggests a column mapping + parse options
 * for a dropped file, the user confirms/adjusts them, and the confirmed template is
 * applied (and persisted on the batch). This service owns the suggest/validate seam
 * and remembers confirmed templates by CSV header SHA-256 so repeat imports from
 * the same broker/export format pre-fill automatically.
 */
@Injectable()
export class ImportTemplatesService {
  private readonly logger = new Logger(ImportTemplatesService.name);

  constructor(private readonly prisma: PrismaService) {}

  getDefault(): ImportTemplate {
    return { id: 'default-sierra', ...DEFAULT_SIERRA_TEMPLATE };
  }

  /** Extract the header row from CSV text and compute its deterministic SHA-256 key. */
  private extractHeaderInfo(content: string): { firstLine: string; headers: string[]; settingKey: string } {
    const firstLine = content.split(/\r?\n/, 1)[0] ?? '';
    const headers = parseCsv(firstLine, sniffDelimiter(firstLine)).header;
    const hash = createHash('sha256').update(JSON.stringify(headers)).digest('hex');
    return { firstLine, headers, settingKey: `${SAVED_TEMPLATE_KEY_PREFIX}${hash}` };
  }

  /**
   * Suggest a template from a file's header. If the user has previously imported a
   * file with the exact same header columns, their last confirmed template is
   * returned; otherwise we fall back to heuristic column-name matching.
   *
   * The source timezone comes from the remembered or matched template's own default
   * (UTC for Sierra) and is confirmed in the wizard — deliberately NOT the user's
   * display timezone.
   */
  async suggestFor(content: string): Promise<ImportTemplate> {
    const { firstLine, headers, settingKey } = this.extractHeaderInfo(content);

    if (headers.length > 0) {
      try {
        const saved = await this.prisma.appSetting.findUnique({ where: { key: settingKey } });
        if (saved?.value) {
          const parsed = parseImportTemplate(saved.value);
          const headerSet = new Set(headers);
          const allRequiredPresent = REQUIRED_CANONICAL_FIELDS.every((f) => {
            const col = parsed.mapping[f];
            return col !== undefined && headerSet.has(col);
          });
          if (allRequiredPresent) {
            return { ...parsed, id: 'remembered' };
          }
        }
      } catch (err) {
        this.logger.warn(
          `Failed to load saved import template for ${settingKey}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return suggestImportTemplate(headers, firstLine);
  }

  /**
   * Persist a user-confirmed template keyed by the file's header SHA-256 so future
   * imports with the same columns reuse it automatically. Best-effort: never throws.
   */
  async rememberFor(content: string, template: ImportTemplate): Promise<void> {
    const { headers, settingKey } = this.extractHeaderInfo(content);
    if (headers.length === 0) return;
    try {
      const value = template as unknown as Prisma.InputJsonValue;
      await this.prisma.appSetting.upsert({
        where: { key: settingKey },
        create: { key: settingKey, value },
        update: { value },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to save import template for ${settingKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Validate a user-confirmed template; throws `Error(reason)` on malformed input. */
  validate(input: unknown): ImportTemplate {
    return parseImportTemplate(input);
  }
}
