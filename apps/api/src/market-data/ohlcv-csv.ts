import { sniffDelimiter, tradingDateInTz } from '@trading-journal/shared';
import { parseCsv } from '../import/csv-parser';
import { parseFlexibleNumber, parseStatementTimestamp } from '../import/parsers/number-time';

export interface ParsedBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ParsedOhlcvCsvResult {
  totalBars: number;
  skippedRows: number;
  byTradingDate: Map<string, ParsedBar[]>;
}

function findCol(headers: string[], aliases: string[]): number {
  const lower = headers.map((h) => h.trim().toLowerCase());
  for (const a of aliases) {
    const idx = lower.indexOf(a);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Parse a user-uploaded OHLCV CSV/TSV file into UTC-epoch-second bars grouped by
 * ET trading date (`YYYY-MM-DD`). Supports comma/semicolon/tab delimiters, header
 * aliases (`time/timestamp/datetime/date`, `o/h/l/c/v`), optional volume, and
 * validates OHLC range integrity.
 */
export function parseOhlcvCsv(content: string, sourceTimezone = 'UTC'): ParsedOhlcvCsvResult {
  const cleaned = content.replace(/^\uFEFF/, '');
  const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : sniffDelimiter(firstLine);
  const parsed = parseCsv(cleaned, delimiter);

  const headers = parsed.header;
  const dateCol = findCol(headers, ['date']);
  const timeCol = findCol(headers, ['time', 'timestamp', 'datetime', 'date/time', 'ts']);
  const openCol = findCol(headers, ['open', 'o']);
  const highCol = findCol(headers, ['high', 'h']);
  const lowCol = findCol(headers, ['low', 'l']);
  const closeCol = findCol(headers, ['close', 'c', 'last']);
  const volCol = findCol(headers, ['volume', 'vol', 'v']);

  if ((timeCol < 0 && dateCol < 0) || openCol < 0 || highCol < 0 || lowCol < 0 || closeCol < 0) {
    return { totalBars: 0, skippedRows: parsed.rows.length, byTradingDate: new Map() };
  }

  const dedup = new Map<number, ParsedBar>();
  let skippedRows = 0;

  for (const row of parsed.rows) {
    let rawTime = '';
    if (dateCol >= 0 && timeCol >= 0 && dateCol !== timeCol) {
      rawTime = `${(row[dateCol] ?? '').trim()} ${(row[timeCol] ?? '').trim()}`.trim();
    } else {
      rawTime = (row[timeCol >= 0 ? timeCol : dateCol] ?? '').trim();
    }

    const iso = parseStatementTimestamp(rawTime, sourceTimezone);
    const open = parseFlexibleNumber(row[openCol]);
    const high = parseFlexibleNumber(row[highCol]);
    const low = parseFlexibleNumber(row[lowCol]);
    const close = parseFlexibleNumber(row[closeCol]);
    const volRaw = volCol >= 0 ? parseFlexibleNumber(row[volCol]) : 0;
    const volume = volRaw !== null && volRaw >= 0 ? Math.round(volRaw) : 0;

    if (
      !iso ||
      open === null ||
      high === null ||
      low === null ||
      close === null ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      skippedRows++;
      continue;
    }

    const ts = Math.floor(Date.parse(iso) / 1000);
    if (!Number.isFinite(ts) || ts <= 0) {
      skippedRows++;
      continue;
    }
    dedup.set(ts, { ts, open, high, low, close, volume });
  }

  const sorted = [...dedup.values()].sort((a, b) => a.ts - b.ts);
  const byTradingDate = new Map<string, ParsedBar[]>();
  for (const bar of sorted) {
    const day = tradingDateInTz(bar.ts * 1000, 'America/New_York');
    const list = byTradingDate.get(day);
    if (list) list.push(bar);
    else byTradingDate.set(day, [bar]);
  }

  return {
    totalBars: sorted.length,
    skippedRows,
    byTradingDate,
  };
}
