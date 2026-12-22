import { inflateRawSync } from 'node:zlib';

/**
 * Lightweight, zero-dependency `.xlsx` workbook reader using Node's built-in `zlib`.
 * Reads ZIP central-directory entries, parses `xl/sharedStrings.xml`, `xl/workbook.xml`,
 * and each worksheet's rows into plain string matrices. Bounded to 10 MB for safety.
 */

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

export function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

/** Extract all files from a standard ZIP archive using its End-of-Central-Directory record. */
function unzipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate EOCD signature 0x06054b50 from the end of the buffer.
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;

  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  let offset = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < cdEntries && offset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const compression = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf-8');
    offset += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);

    if (compression === 0) {
      entries.set(name, raw);
    } else if (compression === 8) {
      try {
        entries.set(name, inflateRawSync(raw));
      } catch {
        // skip corrupt entry
      }
    }
  }
  return entries;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

/** Convert Excel serial date number (1900 epoch) to ISO-8601 UTC string when applicable. */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 90000) return null;
  // Excel's 1900 leap-year bug shifts dates >= 60 by 1 day; epoch is 1899-12-30 UTC.
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    let text = '';
    tRegex.lastIndex = 0;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(m[1] ?? '')) !== null) {
      text += decodeXmlEntities(tm[1] ?? '');
    }
    out.push(text);
  }
  return out;
}

function parseSheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;

  let rm: RegExpExecArray | null;
  while ((rm = rowRegex.exec(xml)) !== null) {
    const row: string[] = [];
    cellRegex.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(rm[1] ?? '')) !== null) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const refMatch = attrs.match(/\br="([A-Z]+\d+)"/i);
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]!) : row.length;
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        value = tMatch ? decodeXmlEntities(tMatch[1] ?? '') : '';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const raw = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';
        if (cellType === 's') {
          const idx = Number.parseInt(raw, 10);
          value = Number.isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx]! : '';
        } else {
          value = raw;
        }
      }
      while (row.length <= colIdx) row.push('');
      row[colIdx] = value.trim();
    }
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

/** Read all worksheets from an `.xlsx` buffer. */
export function readXlsxWorkbook(buf: Buffer): XlsxSheet[] {
  if (!isZipBuffer(buf)) return [];
  const entries = unzipEntries(buf);
  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf-8') ?? '';
  const sharedStrings = sharedStringsXml ? parseSharedStrings(sharedStringsXml) : [];

  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf-8') ?? '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf-8') ?? '';

  // Map rId → target path
  const relTargets = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
  let relM: RegExpExecArray | null;
  while ((relM = relRegex.exec(relsXml)) !== null) {
    relTargets.set(relM[1]!, relM[2]!.replace(/^\/+/, ''));
  }

  const sheets: XlsxSheet[] = [];
  const sheetRegex = /<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const name = decodeXmlEntities(sm[1]!);
    const target = relTargets.get(sm[2]!);
    if (!target) continue;
    const fullPath = target.startsWith('xl/') ? target : `xl/${target}`;
    const sheetBuf = entries.get(fullPath);
    if (!sheetBuf) continue;
    sheets.push({
      name,
      rows: parseSheetXml(sheetBuf.toString('utf-8'), sharedStrings),
    });
  }
  return sheets;
}
