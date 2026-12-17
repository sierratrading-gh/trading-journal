import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { IngestBarItemDto } from '@trading-journal/shared';

// Thrift Compact Protocol field type tags
const T_STOP = 0;
const T_I32 = 5;
const T_I64 = 6;
const T_BINARY = 8;
const T_LIST = 9;
const T_STRUCT = 12;

// Apache Parquet enum ordinals (parquet.thrift)
const PARQUET_INT64 = 2;
const PARQUET_DOUBLE = 5;
const REPETITION_REQUIRED = 0;
const ENCODING_PLAIN = 0;
const ENCODING_RLE = 3;
const CODEC_GZIP = 2;
const PAGE_DATA_PAGE = 0;

const PARQUET_MAGIC = Buffer.from('PAR1', 'ascii');

/** Minimal Thrift Compact Protocol encoder for Parquet headers & footers. */
class ThriftCompactWriter {
  private readonly bytes: number[] = [];
  private readonly fidStack: number[] = [];
  private lastFid = 0;

  beginStruct(): void {
    this.fidStack.push(this.lastFid);
    this.lastFid = 0;
  }

  endStruct(): void {
    this.bytes.push(T_STOP);
    this.lastFid = this.fidStack.pop() ?? 0;
  }

  private writeFieldHeader(fid: number, type: number): void {
    const delta = fid - this.lastFid;
    if (delta > 0 && delta <= 15) {
      this.bytes.push((delta << 4) | type);
    } else {
      this.bytes.push(type);
      this.writeZigZag32(fid);
    }
    this.lastFid = fid;
  }

  writeVarUint32(n: number): void {
    let u = n >>> 0;
    while (u >= 0x80) {
      this.bytes.push((u & 0x7f) | 0x80);
      u >>>= 7;
    }
    this.bytes.push(u);
  }

  writeZigZag32(n: number): void {
    const zz = ((n << 1) ^ (n >> 31)) >>> 0;
    this.writeVarUint32(zz);
  }

  writeZigZag64(n: bigint): void {
    const sign = n < 0n ? -1n : 0n;
    let u = ((n << 1n) ^ sign) & 0xffffffffffffffffn;
    while (u >= 0x80n) {
      this.bytes.push(Number(u & 0x7fn) | 0x80);
      u >>= 7n;
    }
    this.bytes.push(Number(u));
  }

  fieldI32(fid: number, val: number): void {
    this.writeFieldHeader(fid, T_I32);
    this.writeZigZag32(val);
  }

  fieldI64(fid: number, val: bigint): void {
    this.writeFieldHeader(fid, T_I64);
    this.writeZigZag64(val);
  }

  fieldString(fid: number, str: string): void {
    this.writeFieldHeader(fid, T_BINARY);
    const buf = Buffer.from(str, 'utf8');
    this.writeVarUint32(buf.byteLength);
    for (let i = 0; i < buf.byteLength; i++) this.bytes.push(buf[i]!);
  }

  fieldStructBegin(fid: number): void {
    this.writeFieldHeader(fid, T_STRUCT);
    this.beginStruct();
  }

  fieldListBegin(fid: number, elemType: number, size: number): void {
    this.writeFieldHeader(fid, T_LIST);
    if (size < 15) {
      this.bytes.push((size << 4) | elemType);
    } else {
      this.bytes.push((15 << 4) | elemType);
      this.writeVarUint32(size);
    }
  }

  rawI32(val: number): void {
    this.writeZigZag32(val);
  }

  rawString(str: string): void {
    const buf = Buffer.from(str, 'utf8');
    this.writeVarUint32(buf.byteLength);
    for (let i = 0; i < buf.byteLength; i++) this.bytes.push(buf[i]!);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.bytes);
  }
}

interface ColumnSpec {
  name: 'ts' | 'open' | 'high' | 'low' | 'close' | 'volume';
  parquetType: typeof PARQUET_INT64 | typeof PARQUET_DOUBLE;
}

const COLUMNS: readonly ColumnSpec[] = [
  { name: 'ts', parquetType: PARQUET_INT64 },
  { name: 'open', parquetType: PARQUET_DOUBLE },
  { name: 'high', parquetType: PARQUET_DOUBLE },
  { name: 'low', parquetType: PARQUET_DOUBLE },
  { name: 'close', parquetType: PARQUET_DOUBLE },
  { name: 'volume', parquetType: PARQUET_INT64 },
];

/**
 * Normalize, validate, sort ascending by `ts`, and deduplicate (last write wins) a list
 * of raw OHLCV bar records. Throws a descriptive `Error` on malformed values.
 */
export function normalizeBarsForParquet(rawBars: readonly IngestBarItemDto[]): IngestBarItemDto[] {
  if (rawBars.length === 0) return [];

  const byTs = new Map<number, IngestBarItemDto>();
  for (let i = 0; i < rawBars.length; i++) {
    const b = rawBars[i]!;
    const ts = Math.trunc(Number(b.ts));
    const open = Number(b.open);
    const high = Number(b.high);
    const low = Number(b.low);
    const close = Number(b.close);
    const volume = Math.trunc(Number(b.volume));

    if (!Number.isSafeInteger(ts) || ts <= 0) {
      throw new Error(`invalid bar ts at index ${i}`);
    }
    if (![open, high, low, close].every((n) => Number.isFinite(n))) {
      throw new Error(`non-finite OHLC value at index ${i}`);
    }
    if (!Number.isSafeInteger(volume) || volume < 0) {
      throw new Error(`invalid bar volume at index ${i}`);
    }
    const trueHigh = Math.max(open, high, low, close);
    const trueLow = Math.min(open, high, low, close);
    byTs.set(ts, { ts, open, high: trueHigh, low: trueLow, close, volume });
  }

  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

/** Encode normalized OHLCV bars into an Apache Parquet v1 GZIP-compressed buffer. */
export function encodeBarsToParquetBuffer(rawBars: readonly IngestBarItemDto[]): {
  buffer: Buffer;
  rowCount: number;
} {
  const bars = normalizeBarsForParquet(rawBars);
  const rowCount = bars.length;
  if (rowCount === 0) {
    throw new Error('cannot write an empty Parquet bar file');
  }

  const chunks: Buffer[] = [PARQUET_MAGIC];
  let offset = PARQUET_MAGIC.byteLength;

  const colMetas: Array<{
    spec: ColumnSpec;
    dataPageOffset: number;
    totalUncompressedSize: number;
    totalCompressedSize: number;
  }> = [];

  for (const spec of COLUMNS) {
    const plain = Buffer.allocUnsafe(rowCount * 8);
    const view = new DataView(plain.buffer, plain.byteOffset, plain.byteLength);
    if (spec.parquetType === PARQUET_INT64) {
      for (let i = 0; i < rowCount; i++) {
        const v = spec.name === 'ts' ? bars[i]!.ts : bars[i]!.volume;
        view.setBigInt64(i * 8, BigInt(v), true);
      }
    } else {
      for (let i = 0; i < rowCount; i++) {
        view.setFloat64(i * 8, bars[i]![spec.name], true);
      }
    }

    const compressed = gzipSync(plain);

    const ph = new ThriftCompactWriter();
    ph.beginStruct();
    ph.fieldI32(1, PAGE_DATA_PAGE);
    ph.fieldI32(2, plain.byteLength);
    ph.fieldI32(3, compressed.byteLength);
    ph.fieldStructBegin(5); // DataPageHeader
    ph.fieldI32(1, rowCount);
    ph.fieldI32(2, ENCODING_PLAIN);
    ph.fieldI32(3, ENCODING_RLE);
    ph.fieldI32(4, ENCODING_RLE);
    ph.endStruct();
    ph.endStruct();
    const headerBuf = ph.toBuffer();

    const dataPageOffset = offset;
    const totalUncompressedSize = headerBuf.byteLength + plain.byteLength;
    const totalCompressedSize = headerBuf.byteLength + compressed.byteLength;

    chunks.push(headerBuf, compressed);
    offset += totalCompressedSize;
    colMetas.push({ spec, dataPageOffset, totalUncompressedSize, totalCompressedSize });
  }

  // FileMetaData footer
  const md = new ThriftCompactWriter();
  md.beginStruct();
  md.fieldI32(1, 1); // version = 1

  // schema: 1 root + 6 required primitive columns
  md.fieldListBegin(2, T_STRUCT, COLUMNS.length + 1);
  md.beginStruct();
  md.fieldString(4, 'schema');
  md.fieldI32(5, COLUMNS.length);
  md.endStruct();

  for (const spec of COLUMNS) {
    md.beginStruct();
    md.fieldI32(1, spec.parquetType);
    md.fieldI32(3, REPETITION_REQUIRED);
    md.fieldString(4, spec.name);
    md.endStruct();
  }

  md.fieldI64(3, BigInt(rowCount)); // num_rows

  // row_groups (1 row group covering the session)
  const sumUncompressed = colMetas.reduce((acc, c) => acc + c.totalUncompressedSize, 0);
  const sumCompressed = colMetas.reduce((acc, c) => acc + c.totalCompressedSize, 0);

  md.fieldListBegin(4, T_STRUCT, 1);
  md.beginStruct(); // RowGroup
  md.fieldListBegin(1, T_STRUCT, colMetas.length);
  for (const cm of colMetas) {
    md.beginStruct(); // ColumnChunk
    md.fieldI64(2, BigInt(cm.dataPageOffset));
    md.fieldStructBegin(3); // ColumnMetaData
    md.fieldI32(1, cm.spec.parquetType);
    md.fieldListBegin(2, T_I32, 1);
    md.rawI32(ENCODING_PLAIN);
    md.fieldListBegin(3, T_BINARY, 1);
    md.rawString(cm.spec.name);
    md.fieldI32(4, CODEC_GZIP);
    md.fieldI64(5, BigInt(rowCount));
    md.fieldI64(6, BigInt(cm.totalUncompressedSize));
    md.fieldI64(7, BigInt(cm.totalCompressedSize));
    md.fieldI64(9, BigInt(cm.dataPageOffset));
    md.endStruct(); // ColumnMetaData
    md.endStruct(); // ColumnChunk
  }
  md.fieldI64(2, BigInt(sumUncompressed));
  md.fieldI64(3, BigInt(rowCount));
  md.fieldI64(5, BigInt(colMetas[0]!.dataPageOffset));
  md.fieldI64(6, BigInt(sumCompressed));
  md.endStruct(); // RowGroup

  md.fieldString(6, 'trading-journal-core');
  md.endStruct(); // FileMetaData

  const metaBuf = md.toBuffer();
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(metaBuf.byteLength, 0);
  chunks.push(metaBuf, lenBuf, PARQUET_MAGIC);

  return { buffer: Buffer.concat(chunks), rowCount };
}

/**
 * Atomically write OHLCV bars to `filePath` inside `allowedRootDir`. Guards strictly
 * against path traversal outside `allowedRootDir` and writes via a temp sibling + rename.
 */
export async function writeBarsToParquet(
  filePath: string,
  allowedRootDir: string,
  rawBars: readonly IngestBarItemDto[],
): Promise<number> {
  const root = resolve(allowedRootDir);
  const target = resolve(filePath);
  if (!target.startsWith(root + sep)) {
    throw new Error(`refusing to write Parquet outside market-data root: ${target}`);
  }

  const { buffer, rowCount } = encodeBarsToParquetBuffer(rawBars);
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await writeFile(tmp, buffer);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  return rowCount;
}
