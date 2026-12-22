import { describe, expect, it } from 'vitest';
import { parseOhlcvCsv } from '../src/market-data/ohlcv-csv';

describe('parseOhlcvCsv', () => {
  it('parses standard OHLCV CSV, deduplicates timestamps, skips malformed OHLC rows, and groups by ET trading date', () => {
    const csv = [
      'time,open,high,low,close,volume',
      '2026-06-01T13:30:00Z,5500,5505,5498,5502,120',
      '2026-06-01T13:31:00Z,5502,5504,5500,5503,95',
      // Invalid bar (high < close) should be skipped
      '2026-06-01T13:32:00Z,5503,5501,5500,5505,10',
      // Duplicate timestamp overwrites cleanly
      '2026-06-01T13:31:00Z,5502,5506,5500,5504,110',
    ].join('\n');

    const res = parseOhlcvCsv(csv, 'UTC');
    expect(res.totalBars).toBe(2);
    expect(res.skippedRows).toBe(1);
    const dayBars = res.byTradingDate.get('2026-06-01');
    expect(dayBars).toHaveLength(2);
    expect(dayBars![1]!.close).toBe(5504);
    expect(dayBars![1]!.volume).toBe(110);
  });

  it('supports split Date + Time columns and omitted volume column', () => {
    const csv = [
      'Date\tTime\tO\tH\tL\tC',
      '2026-06-01\t09:30:00\t21000\t21010\t20995\t21005',
    ].join('\n');
    const res = parseOhlcvCsv(csv, 'America/New_York');
    expect(res.totalBars).toBe(1);
    expect(res.byTradingDate.get('2026-06-01')![0]!.volume).toBe(0);
  });
});
