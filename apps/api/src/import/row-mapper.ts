import {
  REQUIRED_CANONICAL_FIELDS,
  zonedWallClockToUtcMs,
  type CanonicalField,
  type ImportParseOptions,
  type ImportTemplate,
  type Side,
} from '@trading-journal/shared';
import { extractRoot } from '../symbology/futures';
import { buildDedupKey } from '../common/fills';
import type { ParsedCsv } from './csv-parser';
import type { MapResult, ParsedExecution, RowError } from './types';

/** Parse a numeric string honoring decimal/thousands conventions. */
export function parseNumber(raw: string, options: ImportParseOptions): number | null {
  let s = raw.trim();
  if (!s) return null;
  s = s.replace(/[^\d.,\-+]/g, ''); // drop currency symbols, spaces, etc.
  if (options.decimalSeparator === ',') {
    if (options.stripThousands) s = s.replace(/\./g, '');
    s = s.replace(',', '.');
  } else if (options.stripThousands) {
    s = s.replace(/,/g, '');
  }
  if (s === '' || s === '-' || s === '+') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Map a source side token to a canonical side using the template's vocab. */
export function normalizeSide(raw: string, options: ImportParseOptions): Side | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (options.buyValues.some((x) => x.toLowerCase() === v)) return 'buy';
  if (options.sellValues.some((x) => x.toLowerCase() === v)) return 'sell';
  return null;
}

/**
 * Parse a source timestamp to ISO-8601 UTC. Timestamps carrying
 * an explicit offset/Z are trusted as-is; naive timestamps are interpreted as
 * wall-clock in the source timezone and converted DST-safely to UTC.
 *
 * Fractional seconds are preserved up to **microseconds**. Storage is millisecond
 * precision, but the extra digits matter for the synthesized dedup key: Sierra
 * fires bursts of 1-lot fills at an identical price/side within the same
 * millisecond, distinguishable only by microsecond — truncating to ms would make
 * the importer silently drop them as "duplicates". Output is `.SSSZ` when there
 * are ≤3 fractional digits (unchanged) and `.SSSSSSZ` when 4–6 are present.
 */
export function parseTimestampToUtcIso(raw: string, sourceTimezone: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  // 1. ISO-8601 with explicit zone (…Z or ±HH[:]MM) — trust it. (Collapse the
  // date/time separator, which Sierra can emit as two spaces, to a single "T".)
  if (/^\d{4}-\d{2}-\d{2}[ T].*([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const ms = Date.parse(s.replace(/\s+/, 'T'));
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }

  const toUtc = (
    y: number,
    mo: number,
    d: number,
    h: number,
    mi: number,
    sec: number,
    frac: string,
  ): string => {
    const baseMs = zonedWallClockToUtcMs(y, mo, d, h, mi, sec, sourceTimezone);
    const ms = frac ? Number((frac + '000').slice(0, 3)) : 0;
    const iso = new Date(baseMs + ms).toISOString(); // …SSSZ
    if (frac.length <= 3) return iso;
    // 4–6 fractional digits: widen the ISO to microseconds for the dedup key.
    return iso.replace(/\.\d{3}Z$/, `.${(frac + '000000').slice(0, 6)}Z`);
  };

  // 2. ISO-like / Sierra: YYYY[-/]MM[-/]DD (one+ space or T) HH:mm[:ss][.fraction]
  let m = s.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?$/,
  );
  if (m) {
    const [, y, mo, d, h, mi, sec, frac] = m;
    return toUtc(+y!, +mo!, +d!, +h!, +mi!, sec ? +sec : 0, frac ?? '');
  }

  // 3. US: M/D/YYYY HH:mm[:ss][.fraction] [AM|PM]
  m = s.match(
    /^(\d{1,2})[/](\d{1,2})[/](\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?\s*([AaPp][Mm])?$/,
  );
  if (m) {
    const [, mo, d, y, hRaw, mi, sec, frac, ampm] = m;
    let h = +hRaw!;
    if (ampm) {
      const pm = ampm.toLowerCase() === 'pm';
      if (h === 12) h = pm ? 12 : 0;
      else if (pm) h += 12;
    }
    return toUtc(+y!, +mo!, +d!, h, +mi!, sec ? +sec : 0, frac ?? '');
  }

  // 4. Date only: YYYY-MM-DD → midnight in source tz.
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const [, y, mo, d] = m;
    return toUtc(+y!, +mo!, +d!, 0, 0, 0, '');
  }

  return null;
}

// `buildDedupKey` is shared with the live ingestion path — see ../common/fills.

/**
 * Map parsed CSV rows to normalized executions using a template. Valid rows are
 * returned; per-row problems are collected as errors (the importer reports counts
 * and still ingests the good rows). Required columns absent from the header are
 * reported separately so the UI can prompt a remap.
 */
export function mapRows(csv: ParsedCsv, template: ImportTemplate): MapResult {
  const { mapping, options } = template;
  const headerIndex = new Map<string, number>();
  csv.header.forEach((h, i) => headerIndex.set(h, i));

  const missingColumns: MapResult['missingColumns'] = [];
  for (const field of REQUIRED_CANONICAL_FIELDS) {
    const col = mapping[field];
    if (!col || !headerIndex.has(col)) {
      missingColumns.push({ field, column: col ?? '(unmapped)' });
    }
  }

  const executions: ParsedExecution[] = [];
  const errors: RowError[] = [];
  if (missingColumns.length > 0) {
    return { executions, errors, missingColumns };
  }

  const valueOf = (row: string[], field: CanonicalField): string | undefined => {
    const col = mapping[field];
    if (!col) return undefined;
    const idx = headerIndex.get(col);
    return idx === undefined ? undefined : row[idx];
  };

  let seq = 0;
  csv.rows.forEach((row, i) => {
    const line = i + 2; // header is line 1
    const fail = (field: string, reason: string): void => {
      errors.push({ line, field, reason });
    };

    const accountIdentifier = (valueOf(row, 'account') ?? '').trim();
    const contractSymbol = (valueOf(row, 'contractSymbol') ?? '').trim().toUpperCase();
    const sideRaw = valueOf(row, 'side') ?? '';
    const qtyRaw = valueOf(row, 'qty') ?? '';
    const priceRaw = valueOf(row, 'price') ?? '';
    const timeRaw = valueOf(row, 'execTime') ?? '';

    if (!accountIdentifier) return fail('account', 'empty account');
    if (!contractSymbol) return fail('contractSymbol', 'empty contract symbol');

    const side = normalizeSide(sideRaw, options);
    if (!side) return fail('side', `unrecognized side "${sideRaw}"`);

    const qtyNum = parseNumber(qtyRaw, options);
    if (qtyNum === null || qtyNum === 0) return fail('qty', `invalid quantity "${qtyRaw}"`);
    const qty = Math.abs(Math.trunc(qtyNum));
    if (qty === 0) return fail('qty', `invalid quantity "${qtyRaw}"`);

    const rawPrice = parseNumber(priceRaw, options);
    if (rawPrice === null) return fail('price', `invalid price "${priceRaw}"`);
    // Recover the real price from the source's integer scaling (Sierra ×100).
    const scale = options.priceScale && options.priceScale > 0 ? options.priceScale : 1;
    const price = rawPrice / scale;

    const execTimeUtc = parseTimestampToUtcIso(timeRaw, options.sourceTimezone);
    if (!execTimeUtc) return fail('execTime', `unparseable timestamp "${timeRaw}"`);

    const orderId = (valueOf(row, 'orderId') ?? '').trim() || undefined;
    const fillId = (valueOf(row, 'fillId') ?? '').trim() || undefined;
    const mappedExternalId = (valueOf(row, 'externalId') ?? '').trim() || undefined;
    // Surface the broker order id in the stored externalId column (falling back to a
    // legacy externalId mapping) for display/audit; dedup uses orderId+fillId below.
    const externalId = orderId ?? mappedExternalId;

    const base = {
      accountIdentifier,
      contractSymbol,
      symbolRoot: extractRoot(contractSymbol),
      side,
      qty,
      price,
      execTimeUtc,
      ...(externalId !== undefined ? { externalId } : {}),
    };

    const rawRow: Record<string, string> = {};
    csv.header.forEach((h, idx) => {
      rawRow[h] = row[idx] ?? '';
    });

    executions.push({
      ...base,
      dedupKey: buildDedupKey({ orderId, fillId, externalId: mappedExternalId }, base),
      seq: (seq += 1),
      rawRow,
    });
  });

  return { executions, errors, missingColumns };
}
