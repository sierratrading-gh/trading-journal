import { describe, it, expect } from 'vitest';
import { DEFAULT_SIERRA_TEMPLATE, type ImportTemplate } from '@trading-journal/shared';
import { parseCsv } from '../src/import/csv-parser';
import {
  mapRows,
  parseNumber,
  normalizeSide,
  parseTimestampToUtcIso,
} from '../src/import/row-mapper';

const template: ImportTemplate = { id: 't1', ...DEFAULT_SIERRA_TEMPLATE };

/** Build a tab-separated document from rows of columns (matches the real export). */
function tsv(rows: string[][]): string {
  return rows.map((r) => r.join('\t')).join('\n');
}

// A faithful slice of the Sierra "Trade Activity Log": tab-separated, prices
// scaled ×100, `Quantity` is the per-fill qty while `FilledQuantity` is the
// order's running cumulative total. Rows 1–2 share a millisecond and differ only
// in microseconds (a real Sierra fill burst). Nets flat: +1 +1 −2.
const HEADER = ['DateTime', 'TradeAccount', 'Symbol', 'BuySell', 'Quantity', 'FillPrice', 'FilledQuantity'];
const SAMPLE = tsv([
  HEADER,
  ['2026-03-23  11:28:46.940122', 'APEX-1', 'MESM6.CME', 'Buy', '1', '666775.0000000', '1'],
  ['2026-03-23  11:28:46.940123', 'APEX-1', 'MESM6.CME', 'Buy', '1', '666775.0000000', '2'],
  ['2026-03-23  11:29:03.096292', 'APEX-1', 'MESM6.CME', 'Sell', '2', '666850.0000000', '2'],
]);

describe('parseTimestampToUtcIso', () => {
  it('normalizes a naive ET timestamp to UTC (EDT in March)', () => {
    // 09:31:05 ET on 2026-03-16 (after DST start) = 13:31:05 UTC
    expect(parseTimestampToUtcIso('2026-03-16 09:31:05', 'America/New_York')).toBe(
      '2026-03-16T13:31:05.000Z',
    );
  });

  it('normalizes a naive ET timestamp in winter (EST)', () => {
    expect(parseTimestampToUtcIso('2026-01-15 09:31:00', 'America/New_York')).toBe(
      '2026-01-15T14:31:00.000Z',
    );
  });

  it('handles the Sierra export format: double space + microseconds', () => {
    // The real export separates date and time with TWO spaces and carries 6
    // fractional digits; both must survive (microseconds feed the dedup key).
    expect(parseTimestampToUtcIso('2026-03-23  11:28:46.940122', 'America/New_York')).toBe(
      '2026-03-23T15:28:46.940122Z',
    );
  });

  it('keeps millisecond output when ≤3 fractional digits are present', () => {
    expect(parseTimestampToUtcIso('2026-03-23  11:28:46.94', 'America/New_York')).toBe(
      '2026-03-23T15:28:46.940Z',
    );
  });

  it('trusts an explicit offset / Z', () => {
    expect(parseTimestampToUtcIso('2026-03-16T13:31:05Z', 'America/New_York')).toBe(
      '2026-03-16T13:31:05.000Z',
    );
    expect(parseTimestampToUtcIso('2026-03-16 09:31:05-04:00', 'America/New_York')).toBe(
      '2026-03-16T13:31:05.000Z',
    );
  });

  it('parses US M/D/YYYY with AM/PM', () => {
    expect(parseTimestampToUtcIso('3/16/2026 1:45:00 PM', 'America/New_York')).toBe(
      '2026-03-16T17:45:00.000Z',
    );
  });
});

describe('parseNumber', () => {
  it('parses US-style numbers and strips thousands', () => {
    expect(parseNumber('1,234.50', template.options)).toBe(1234.5);
    expect(parseNumber('$5,400.25', template.options)).toBe(5400.25);
  });

  it('parses European decimals when configured', () => {
    const euro = { ...template.options, decimalSeparator: ',' as const };
    expect(parseNumber('5.400,25', euro)).toBe(5400.25);
  });
});

describe('normalizeSide', () => {
  it('maps configured vocab case-insensitively', () => {
    expect(normalizeSide('Buy', template.options)).toBe('buy');
    expect(normalizeSide('SLD', template.options)).toBe('sell');
    expect(normalizeSide('huh', template.options)).toBeNull();
  });
});

describe('mapRows (Sierra Trade Activity Log)', () => {
  it('maps the tab-separated export, scaling prices and using per-fill Quantity', () => {
    const result = mapRows(parseCsv(SAMPLE, template.options.delimiter), template);
    expect(result.missingColumns).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.executions).toHaveLength(3);

    const [a, , c] = result.executions;
    expect(a).toMatchObject({
      accountIdentifier: 'APEX-1',
      contractSymbol: 'MESM6.CME',
      symbolRoot: 'MES',
      side: 'buy',
      qty: 1,
      price: 6667.75, // 666775 / priceScale(100)
      execTimeUtc: '2026-03-23T11:28:46.940122Z',
      seq: 1,
    });
    // No external id is mapped → synthesized, microsecond-precise dedup key.
    expect(a!.dedupKey).toBe('syn:MESM6.CME|2026-03-23T11:28:46.940122Z|buy|1|6667.75');
    // Closing fill scales price too.
    expect(c!.price).toBe(6668.5);
  });

  it('uses Quantity (per fill), not FilledQuantity (order running total)', () => {
    const result = mapRows(parseCsv(SAMPLE, template.options.delimiter), template);
    // Row 2 has FilledQuantity=2 (cumulative) but the fill itself is 1 lot.
    expect(result.executions[1]!.qty).toBe(1);
    // Whole sample nets flat under per-fill quantities: +1 +1 −2 = 0.
    const net = result.executions.reduce((s, e) => s + (e.side === 'buy' ? e.qty : -e.qty), 0);
    expect(net).toBe(0);
  });

  it('gives microsecond-distinct fills distinct dedup keys (no false dedup in bursts)', () => {
    const result = mapRows(parseCsv(SAMPLE, template.options.delimiter), template);
    const [a, b] = result.executions;
    // Same ms, same price/side/qty — distinguishable only by microseconds.
    expect(a!.dedupKey).not.toBe(b!.dedupKey);
    expect(b!.dedupKey).toBe('syn:MESM6.CME|2026-03-23T11:28:46.940123Z|buy|1|6667.75');
  });

  it('reports missing required columns without throwing', () => {
    const csv = parseCsv(tsv([['TradeAccount', 'Symbol', 'BuySell', 'Quantity', 'FillPrice']]), '\t');
    const result = mapRows(csv, template);
    expect(result.missingColumns.map((m) => m.field)).toContain('execTime');
    expect(result.executions).toHaveLength(0);
  });

  it('collects per-row errors and still imports valid rows', () => {
    const csv = parseCsv(
      tsv([
        HEADER,
        ['2026-03-23  11:28:46.940122', 'APEX-1', 'MESM6.CME', 'Buy', '1', '666775.0000000', '1'],
        ['2026-03-23  11:28:47.000000', 'APEX-1', 'MESM6.CME', 'WAT', '1', '666800.0000000', '1'],
      ]),
      '\t',
    );
    const result = mapRows(csv, template);
    expect(result.executions).toHaveLength(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ line: 3, field: 'side' });
  });
});

describe('mapRows — dedup by order id + fill id', () => {
  // Header carrying the broker ids the default template maps for dedup.
  const H = [
    'DateTime', 'TradeAccount', 'Symbol', 'BuySell', 'Quantity', 'FillPrice',
    'ServiceOrderID', 'FillExecutionServiceID',
  ];

  it('keys on ServiceOrderID + FillExecutionServiceID, preserving an order’s partial fills', () => {
    // One order (ServiceOrderID 900) filled in two rows — a multi-fill order. The
    // shared ServiceOrderID must NOT collapse them; the distinct fill ids keep them apart.
    const csv = parseCsv(
      tsv([
        H,
        ['2026-03-23  11:28:46.940122', 'APEX-1', 'MESM6.CME', 'Buy', '1', '666775.0000000', '900', '5001'],
        ['2026-03-23  11:28:46.940123', 'APEX-1', 'MESM6.CME', 'Buy', '1', '666775.0000000', '900', '5002'],
      ]),
      '\t',
    );
    const r = mapRows(csv, template);
    expect(r.executions).toHaveLength(2);
    expect(r.executions[0]!.dedupKey).toBe('oid:900:5001');
    expect(r.executions[1]!.dedupKey).toBe('oid:900:5002');
    // The broker order id is surfaced in the stored externalId column.
    expect(r.executions[0]!.externalId).toBe('900');
  });

  it('falls back to the synthesized key when no order id column is present', () => {
    // SAMPLE has no ServiceOrderID/FillExecutionServiceID → unchanged syn: behavior.
    const r = mapRows(parseCsv(SAMPLE, template.options.delimiter), template);
    expect(r.executions[0]!.dedupKey).toBe('syn:MESM6.CME|2026-03-23T11:28:46.940122Z|buy|1|6667.75');
  });
});
