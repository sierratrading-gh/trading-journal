import { readFile } from 'node:fs/promises';
import type { Bar } from '@trading-journal/shared';

/**
 * hyparquet (and hyparquet-compressors) are ESM-only, but this NestJS app compiles
 * to CommonJS. A normal `import` would be down-leveled to `require()` and crash at
 * runtime (ERR_REQUIRE_ESM), so we load them through a true dynamic import that
 * TypeScript won't rewrite (the `Function` indirection hides it from the compiler).
 */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as <T = unknown>(
  specifier: string,
) => Promise<T>;

async function importEsm<T = unknown>(specifier: string): Promise<T> {
  try {
    return await nativeDynamicImport(specifier);
  } catch {
    return (await import(specifier)) as T;
  }
}

interface HyparquetModule {
  parquetReadObjects: (opts: {
    file: { byteLength: number; slice: (start: number, end?: number) => ArrayBuffer };
    compressors?: unknown;
  }) => Promise<Array<Record<string, unknown>>>;
}
interface CompressorsModule {
  compressors: unknown;
}

async function fileAsyncBuffer(filePath: string): Promise<{
  byteLength: number;
  slice: (start: number, end?: number) => ArrayBuffer;
}> {
  const buf = await readFile(filePath);
  const arr = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  return {
    byteLength: arr.byteLength,
    slice: (start: number, end?: number) => arr.slice(start, end ?? arr.byteLength),
  };
}

/**
 * Read a 1s OHLCV Parquet file (written by the Python fetcher) into bars. The file
 * schema is a hard contract shared with the fetcher: columns `ts` (int64 UTC epoch
 * seconds), `open`/`high`/`low`/`close` (float64), `volume` (int64).
 */
export async function readBarsFromParquet(filePath: string): Promise<Bar[]> {
  const [{ parquetReadObjects }, { compressors }] = await Promise.all([
    importEsm<HyparquetModule>('hyparquet'),
    importEsm<CompressorsModule>('hyparquet-compressors'),
  ]);

  const file = await fileAsyncBuffer(filePath);
  const rows = await parquetReadObjects({ file, compressors });

  const bars: Bar[] = rows.map((r) => ({
    timeUtcMs: Number(r.ts) * 1000,
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
  }));
  bars.sort((a, b) => a.timeUtcMs - b.timeUtcMs);
  return bars;
}
