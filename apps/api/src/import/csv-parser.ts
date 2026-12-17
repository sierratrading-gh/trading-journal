/**
 * A small RFC-4180 CSV tokenizer. Self-contained (no dependency) and pure, so the
 * import path is fully unit-testable without a database. Handles quoted fields,
 * escaped quotes (""), embedded delimiters/newlines, and CRLF or LF line endings.
 */

export interface ParsedCsv {
  header: string[];
  rows: string[][];
}

/** Tokenize CSV text into rows of raw string fields (no header interpretation). */
export function tokenizeCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let fieldStarted = false;
  const delim = delimiter.charAt(0);

  const endField = (): void => {
    row.push(field);
    field = '';
    fieldStarted = false;
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1; // consume the escaped quote
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    if (ch === delim) {
      endField();
      continue;
    }
    if (ch === '\r') {
      // Treat CR or CRLF as a single line break.
      if (text[i + 1] === '\n') i += 1;
      endRow();
      continue;
    }
    if (ch === '\n') {
      endRow();
      continue;
    }
    field += ch;
    fieldStarted = true;
  }

  // Flush the final field/row unless the input ended exactly on a line break.
  if (field !== '' || row.length > 0) endRow();

  return rows;
}

/**
 * Parse CSV into a header + data rows, dropping fully-blank trailing rows. The
 * header is trimmed; data fields are left verbatim (the row mapper trims/normalizes).
 */
export function parseCsv(text: string, delimiter = ','): ParsedCsv {
  const all = tokenizeCsv(text, delimiter).filter(
    (r) => !(r.length === 1 && r[0]!.trim() === ''),
  );
  if (all.length === 0) return { header: [], rows: [] };
  const header = all[0]!.map((h) => h.trim());
  return { header, rows: all.slice(1) };
}
