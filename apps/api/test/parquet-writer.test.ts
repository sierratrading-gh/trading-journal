import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBarsFromParquet } from '../src/market-data/parquet-reader';
import { writeBarsToParquet } from '../src/market-data/parquet-writer';

describe('parquet-writer <-> parquet-reader round-trip', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('writes GZIP Parquet readable by hyparquet, sorting and deduplicating timestamps', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tj-parquet-'));
    dirs.push(root);
    const out = join(root, 'ESM26', '2026-07-15.parquet');

    const rowCount = await writeBarsToParquet(out, root, [
      { ts: 1752586202, open: 5501.25, high: 5502.0, low: 5501.0, close: 5501.75, volume: 42 },
      { ts: 1752586200, open: 5500.0, high: 5500.5, low: 5499.75, close: 5500.25, volume: 10 },
      // Duplicate timestamp (later record wins)
      { ts: 1752586201, open: 5500.25, high: 5501.0, low: 5500.25, close: 5500.5, volume: 5 },
      { ts: 1752586201, open: 5500.25, high: 5501.5, low: 5500.0, close: 5501.25, volume: 19 },
    ]);

    expect(rowCount).toBe(3);
    const bars = await readBarsFromParquet(out);
    expect(bars).toEqual([
      { timeUtcMs: 1752586200_000, open: 5500.0, high: 5500.5, low: 5499.75, close: 5500.25, volume: 10 },
      { timeUtcMs: 1752586201_000, open: 5500.25, high: 5501.5, low: 5500.0, close: 5501.25, volume: 19 },
      { timeUtcMs: 1752586202_000, open: 5501.25, high: 5502.0, low: 5501.0, close: 5501.75, volume: 42 },
    ]);
  });

  it('round-trips a multi-thousand-bar session accurately', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tj-parquet-lg-'));
    dirs.push(root);
    const out = join(root, 'NQU26', '2026-09-10.parquet');

    const input = Array.from({ length: 5000 }, (_, i) => ({
      ts: 1757500000 + i,
      open: 20000 + i * 0.25,
      high: 20000.5 + i * 0.25,
      low: 19999.75 + i * 0.25,
      close: 20000.25 + i * 0.25,
      volume: (i % 97) + 1,
    }));

    const written = await writeBarsToParquet(out, root, input);
    expect(written).toBe(5000);

    const readBack = await readBarsFromParquet(out);
    expect(readBack).toHaveLength(5000);
    expect(readBack[0]).toEqual({
      timeUtcMs: 1757500000_000,
      open: 20000,
      high: 20000.5,
      low: 19999.75,
      close: 20000.25,
      volume: 1,
    });
    expect(readBack[4999]).toEqual({
      timeUtcMs: (1757500000 + 4999) * 1000,
      open: 20000 + 4999 * 0.25,
      high: 20000.5 + 4999 * 0.25,
      low: 19999.75 + 4999 * 0.25,
      close: 20000.25 + 4999 * 0.25,
      volume: (4999 % 97) + 1,
    });
  });

  it('rejects path traversal outside allowedRootDir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tj-parquet-sec-'));
    dirs.push(root);
    await expect(
      writeBarsToParquet(join(root, '..', 'escaped.parquet'), root, [
        { ts: 1752586200, open: 100, high: 101, low: 99, close: 100.5, volume: 1 },
      ]),
    ).rejects.toThrow(/outside market-data root/);
  });
});
