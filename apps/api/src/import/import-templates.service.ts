import { Injectable } from '@nestjs/common';
import {
  DEFAULT_SIERRA_TEMPLATE,
  parseImportTemplate,
  sniffDelimiter,
  suggestImportTemplate,
  type ImportTemplate,
} from '@trading-journal/shared';
import { parseCsv } from './csv-parser';

/**
 * The importer is mapping-driven: the UI suggests a column mapping + parse options
 * for a dropped file, the user confirms/adjusts them, and the confirmed template is
 * applied (and persisted on the batch). This service owns the suggest/validate seam;
 * the mapping is keyed by `source = sierra_csv`.
 */
@Injectable()
export class ImportTemplatesService {
  getDefault(): ImportTemplate {
    return { id: 'default-sierra', ...DEFAULT_SIERRA_TEMPLATE };
  }

  /**
   * Suggest a template from a file's header. The source timezone comes from the
   * matched template's own default (UTC for Sierra) and is confirmed in the wizard
   * — deliberately NOT the user's display timezone. The zone a broker stamps its
   * export in is a property of the file, not of how the user prefers to view times;
   * coupling the two read our UTC exports as ET and shifted every fill +4/5h,
   * misplacing chart markers against the (correct, UTC) market-data bars.
   */
  suggestFor(content: string): ImportTemplate {
    const firstLine = content.split(/\r?\n/, 1)[0] ?? '';
    const headers = parseCsv(firstLine, sniffDelimiter(firstLine)).header;
    return suggestImportTemplate(headers, firstLine);
  }

  /** Validate a user-confirmed template; throws `Error(reason)` on malformed input. */
  validate(input: unknown): ImportTemplate {
    return parseImportTemplate(input);
  }
}
