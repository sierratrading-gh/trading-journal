import {
  sniffDelimiter,
  type AssetClass,
  type ImportSource,
  type Side,
} from '@trading-journal/shared';
import { extractRoot } from '../../symbology/futures';
import { buildDedupKey } from '../../common/fills';
import { parseCsv } from '../csv-parser';
import type { ParsedExecution, RowError } from '../types';
import { extractHtmlTableRows } from './html-table';
import { parseFlexibleNumber, parseStatementTimestamp } from './number-time';
import { excelSerialToIso, isZipBuffer, readXlsxWorkbook } from './xlsx-reader';

export interface AutoParsedStatement {
  formatId: ImportSource;
  formatLabel: string;
  defaultTimezone: string;
  headers: string[];
  rowCountEstimate: number;
  executions: ParsedExecution[];
  errors: RowError[];
  warnings: string[];
  skippedRows: number;
  reconstructedFromTrades: boolean;
}

const KNOWN_FUTURES_ROOTS = new Set([
  'ES', 'MES', 'NQ', 'MNQ', 'YM', 'MYM', 'RTY', 'M2K',
  'CL', 'MCL', 'NG', 'MNG', 'GC', 'MGC', 'SI', 'SIL', 'HG', 'MHG',
  'ZB', 'ZN', 'ZF', 'ZT', 'UB', '6E', 'M6E', '6B', '6J', '6A', '6C',
  'ZC', 'ZS', 'ZW', 'HE', 'LE', 'VX', 'FDAX', 'FESX', 'NKD', 'MBT', 'MET',
]);

function inferAssetClass(symbol: string, hint: AssetClass = 'equity'): AssetClass {
  const clean = symbol.trim().toUpperCase();
  if (!clean) return hint;
  if (hint === 'crypto' || hint === 'forex' || hint === 'option') return hint;
  if (clean.includes('USDT') || clean.includes('USDC') || clean.includes('-USD') || clean.includes('/USD')) {
    return 'crypto';
  }
  const root = extractRoot(clean);
  if (KNOWN_FUTURES_ROOTS.has(root)) return 'futures';
  return hint;
}

function makeExec(params: {
  accountIdentifier: string;
  contractSymbol: string;
  side: Side;
  qty: number;
  price: number;
  execTimeUtc: string;
  seq: number;
  orderId?: string;
  fillId?: string;
  externalId?: string;
  assetClass?: AssetClass;
  rawRow: Record<string, string>;
}): ParsedExecution {
  const contractSymbol = params.contractSymbol.trim().toUpperCase();
  const assetClass = inferAssetClass(contractSymbol, params.assetClass ?? 'equity');
  const symbolRoot = assetClass === 'futures' ? extractRoot(contractSymbol) : contractSymbol;
  const dedupKey = buildDedupKey(
    { orderId: params.orderId, fillId: params.fillId, externalId: params.externalId },
    {
      contractSymbol,
      execTimeUtc: params.execTimeUtc,
      side: params.side,
      qty: params.qty,
      price: params.price,
    },
  );
  return {
    externalId: params.orderId ?? params.externalId,
    accountIdentifier: params.accountIdentifier.trim() || 'IMPORT',
    contractSymbol,
    symbolRoot,
    side: params.side,
    qty: params.qty,
    price: params.price,
    execTimeUtc: params.execTimeUtc,
    dedupKey,
    seq: params.seq,
    assetClass,
    rawRow: params.rawRow,
  };
}

function normHeader(h: string): string {
  return h.trim().toLowerCase().replace(/\s+/g, ' ');
}

function headerSetOf(headers: string[]): Set<string> {
  return new Set(headers.map(normHeader));
}

function findCol(headers: string[], aliases: string[]): number {
  const lower = headers.map(normHeader);
  for (const a of aliases) {
    const idx = lower.indexOf(a.toLowerCase());
    if (idx >= 0) return idx;
  }
  return -1;
}

function parseSideToken(raw: string | undefined): Side | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (
    s === 'buy' || s === 'b' || s === 'bot' || s === 'long' || s === 'bid' ||
    s === 'open long' || s === 'close short' || s === 'buy to open' || s === 'buy to close' ||
    s === 'entry long' || s === 'exit short' || s === 'short > long'
  ) {
    return 'buy';
  }
  if (
    s === 'sell' || s === 's' || s === 'sld' || s === 'short' || s === 'ask' ||
    s === 'open short' || s === 'close long' || s === 'sell to open' || s === 'sell to close' ||
    s === 'entry short' || s === 'exit long' || s === 'long > short'
  ) {
    return 'sell';
  }
  return null;
}

function rowToRecord(headers: string[], row: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < headers.length; i++) {
    out[headers[i]!] = row[i] ?? '';
  }
  return out;
}

// --- XML Parser: IBKR Flex Query XML ----------------------------------------

function parseIbkrFlexXml(content: string, sourceTimezone: string): AutoParsedStatement {
  const executions: ParsedExecution[] = [];
  const warnings: string[] = [];
  let skippedRows = 0;
  let seq = 0;

  const tradeTagRegex = /<Trade\b([^>]*)\/?>/gi;
  const attrRegex = /(\w+)="([^"]*)"/g;
  const accountsSeen = new Set<string>();

  let m: RegExpExecArray | null;
  while ((m = tradeTagRegex.exec(content)) !== null) {
    const attrs: Record<string, string> = {};
    attrRegex.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = attrRegex.exec(m[1] ?? '')) !== null) {
      attrs[am[1]!] = am[2]!;
    }

    const level = (attrs.levelOfDetail ?? 'EXECUTION').toUpperCase();
    if (level !== 'EXECUTION') {
      skippedRows++;
      continue;
    }

    const symbol = (attrs.symbol ?? '').trim();
    const qtyRaw = parseFlexibleNumber(attrs.quantity);
    const price = parseFlexibleNumber(attrs.tradePrice ?? attrs.price);
    const side = parseSideToken(attrs.buySell) ?? (qtyRaw !== null && qtyRaw < 0 ? 'sell' : qtyRaw !== null && qtyRaw > 0 ? 'buy' : null);
    const tsRaw = attrs.dateTime || `${attrs.tradeDate ?? ''}${attrs.tradeTime ? ';' + attrs.tradeTime : ''}`;
    const execTimeUtc = parseStatementTimestamp(tsRaw, sourceTimezone);

    if (!symbol || !side || qtyRaw === null || qtyRaw === 0 || price === null || price <= 0 || !execTimeUtc) {
      skippedRows++;
      continue;
    }

    const accountId = (attrs.accountId ?? 'IBKR').trim();
    accountsSeen.add(accountId);
    const assetCat = (attrs.assetCategory ?? '').toUpperCase();
    const assetClass: AssetClass =
      assetCat === 'FUT' || assetCat === 'FOP'
        ? 'futures'
        : assetCat === 'OPT'
          ? 'option'
          : assetCat === 'CASH'
            ? 'forex'
            : assetCat === 'CRYPTO'
              ? 'crypto'
              : 'equity';

    executions.push(
      makeExec({
        accountIdentifier: accountId,
        contractSymbol: symbol,
        side,
        qty: Math.abs(qtyRaw),
        price,
        execTimeUtc,
        seq: ++seq,
        orderId: attrs.ibOrderID,
        fillId: attrs.ibExecID || attrs.tradeID,
        externalId: attrs.tradeID,
        assetClass,
        rawRow: attrs,
      }),
    );
  }

  if (skippedRows > 0) {
    warnings.push(`Skipped ${skippedRows} non-execution, zero-price, or untimed Flex XML row(s).`);
  }

  return {
    formatId: 'ibkr_flex_xml',
    formatLabel: 'Interactive Brokers — Flex Query XML',
    defaultTimezone: sourceTimezone,
    headers: ['accountId', 'symbol', 'buySell', 'quantity', 'tradePrice', 'dateTime'],
    rowCountEstimate: executions.length + skippedRows,
    executions,
    errors: [],
    warnings,
    skippedRows,
    reconstructedFromTrades: false,
  };
}

// --- XLSX Parser: XTB xStation Workbook -------------------------------------

function parseXtbWorkbook(buf: Buffer, sourceTimezone: string): AutoParsedStatement | null {
  const sheets = readXlsxWorkbook(buf);
  if (sheets.length === 0) return null;

  const closedSheet = sheets.find((s) => /closed\s*position/i.test(s.name));
  const openSheet = sheets.find((s) => /open\s*position/i.test(s.name));
  if (!closedSheet && !openSheet) return null;

  const executions: ParsedExecution[] = [];
  const warnings: string[] = [];
  let skippedRows = 0;
  let seq = 0;

  const parseXtbTime = (raw: string): string | null => {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 20000 && asNum < 90000) {
      return excelSerialToIso(asNum);
    }
    return parseStatementTimestamp(raw, sourceTimezone);
  };

  if (closedSheet) {
    const hdrIdx = closedSheet.rows.findIndex((r) =>
      r.some((c) => /^symbol$/i.test(c)) && r.some((c) => /open\s*price/i.test(c)),
    );
    if (hdrIdx >= 0) {
      const headers = closedSheet.rows[hdrIdx]!;
      const symCol = findCol(headers, ['symbol']);
      const typeCol = findCol(headers, ['type']);
      const volCol = findCol(headers, ['volume']);
      const openTimeCol = findCol(headers, ['open time']);
      const openPriceCol = findCol(headers, ['open price']);
      const closeTimeCol = findCol(headers, ['close time']);
      const closePriceCol = findCol(headers, ['close price']);
      const posCol = findCol(headers, ['position']);

      for (let i = hdrIdx + 1; i < closedSheet.rows.length; i++) {
        const row = closedSheet.rows[i]!;
        const symbol = row[symCol]?.trim() ?? '';
        const side = parseSideToken(row[typeCol]);
        const qty = parseFlexibleNumber(row[volCol]);
        const openPrice = parseFlexibleNumber(row[openPriceCol]);
        const closePrice = parseFlexibleNumber(row[closePriceCol]);
        const openTime = parseXtbTime(row[openTimeCol] ?? '');
        const closeTime = parseXtbTime(row[closeTimeCol] ?? '');
        if (!symbol || !side || !qty || qty <= 0 || !openPrice || !closePrice || !openTime || !closeTime) {
          skippedRows++;
          continue;
        }
        const posId = row[posCol]?.trim();
        const rawRow = rowToRecord(headers, row);
        executions.push(
          makeExec({
            accountIdentifier: 'XTB',
            contractSymbol: symbol,
            side,
            qty,
            price: openPrice,
            execTimeUtc: openTime,
            seq: ++seq,
            externalId: posId ? `${posId}-open` : undefined,
            assetClass: 'equity',
            rawRow,
          }),
        );
        executions.push(
          makeExec({
            accountIdentifier: 'XTB',
            contractSymbol: symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            qty,
            price: closePrice,
            execTimeUtc: closeTime,
            seq: ++seq,
            externalId: posId ? `${posId}-close` : undefined,
            assetClass: 'equity',
            rawRow,
          }),
        );
      }
    }
  }

  if (openSheet) {
    const hdrIdx = openSheet.rows.findIndex((r) =>
      r.some((c) => /^symbol$/i.test(c)) && r.some((c) => /open\s*price/i.test(c)),
    );
    if (hdrIdx >= 0) {
      const headers = openSheet.rows[hdrIdx]!;
      const symCol = findCol(headers, ['symbol']);
      const typeCol = findCol(headers, ['type']);
      const volCol = findCol(headers, ['volume']);
      const openTimeCol = findCol(headers, ['open time']);
      const openPriceCol = findCol(headers, ['open price']);
      const posCol = findCol(headers, ['position']);

      for (let i = hdrIdx + 1; i < openSheet.rows.length; i++) {
        const row = openSheet.rows[i]!;
        const symbol = row[symCol]?.trim() ?? '';
        const side = parseSideToken(row[typeCol]);
        const qty = parseFlexibleNumber(row[volCol]);
        const openPrice = parseFlexibleNumber(row[openPriceCol]);
        const openTime = parseXtbTime(row[openTimeCol] ?? '');
        if (!symbol || !side || !qty || qty <= 0 || !openPrice || !openTime) {
          skippedRows++;
          continue;
        }
        const posId = row[posCol]?.trim();
        executions.push(
          makeExec({
            accountIdentifier: 'XTB',
            contractSymbol: symbol,
            side,
            qty,
            price: openPrice,
            execTimeUtc: openTime,
            seq: ++seq,
            externalId: posId ? `${posId}-open` : undefined,
            assetClass: 'equity',
            rawRow: rowToRecord(headers, row),
          }),
        );
      }
    }
  }

  warnings.push('Closed positions from XTB workbook were reconstructed into entry and exit fills.');
  return {
    formatId: 'xtb_xlsx',
    formatLabel: 'XTB xStation — Account Workbook (.xlsx)',
    defaultTimezone: 'UTC',
    headers: ['Position', 'Symbol', 'Type', 'Volume', 'Open Time', 'Open Price', 'Close Time', 'Close Price'],
    rowCountEstimate: executions.length + skippedRows,
    executions,
    errors: [],
    warnings,
    skippedRows,
    reconstructedFromTrades: true,
  };
}

// --- HTML Parsers: MetaTrader 4 & MetaTrader 5 ------------------------------

function parseMetaTraderHtml(content: string, sourceTimezone: string): AutoParsedStatement | null {
  const rows = extractHtmlTableRows(content);
  if (rows.length === 0) return null;

  // Check for MT5 Deals table first
  const dealsHeaderIdx = rows.findIndex(
    (r) => r.some((c) => /^deal$/i.test(c)) && r.some((c) => /^symbol$/i.test(c)) && r.some((c) => /^direction$/i.test(c)),
  );
  if (dealsHeaderIdx >= 0) {
    const headers = rows[dealsHeaderIdx]!;
    const timeCol = findCol(headers, ['time']);
    const dealCol = findCol(headers, ['deal']);
    const symCol = findCol(headers, ['symbol']);
    const typeCol = findCol(headers, ['type']);
    const volCol = findCol(headers, ['volume']);
    const priceCol = findCol(headers, ['price']);
    const orderCol = findCol(headers, ['order']);

    const executions: ParsedExecution[] = [];
    let skippedRows = 0;
    let seq = 0;
    for (let i = dealsHeaderIdx + 1; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.length < 6) continue;
      const symbol = row[symCol]?.trim() ?? '';
      const side = parseSideToken(row[typeCol]);
      const qty = parseFlexibleNumber(row[volCol]);
      const price = parseFlexibleNumber(row[priceCol]);
      const execTimeUtc = parseStatementTimestamp(row[timeCol], sourceTimezone);
      if (!symbol || !side || !qty || qty <= 0 || !price || price <= 0 || !execTimeUtc) {
        skippedRows++;
        continue;
      }
      executions.push(
        makeExec({
          accountIdentifier: 'MT5',
          contractSymbol: symbol,
          side,
          qty,
          price,
          execTimeUtc,
          seq: ++seq,
          orderId: row[orderCol]?.trim() || undefined,
          fillId: row[dealCol]?.trim() || undefined,
          externalId: row[dealCol]?.trim() || undefined,
          assetClass: 'forex',
          rawRow: rowToRecord(headers, row),
        }),
      );
    }

    return {
      formatId: 'mt5_deals',
      formatLabel: 'MetaTrader 5 — Deals Report (HTML)',
      defaultTimezone: sourceTimezone,
      headers,
      rowCountEstimate: executions.length + skippedRows,
      executions,
      errors: [],
      warnings: skippedRows > 0 ? [`Skipped ${skippedRows} non-trade/balance row(s).`] : [],
      skippedRows,
      reconstructedFromTrades: false,
    };
  }

  // Check for MT4 Closed Transactions table
  const mt4HeaderIdx = rows.findIndex(
    (r) => r.some((c) => /^ticket$/i.test(c)) && r.some((c) => /^open time$/i.test(c)) && r.some((c) => /^item$/i.test(c)),
  );
  if (mt4HeaderIdx >= 0) {
    const headers = rows[mt4HeaderIdx]!;
    const ticketCol = findCol(headers, ['ticket']);
    const openTimeCol = findCol(headers, ['open time']);
    const typeCol = findCol(headers, ['type']);
    const sizeCol = findCol(headers, ['size', 'volume']);
    const itemCol = findCol(headers, ['item', 'symbol']);
    const openPriceCol = findCol(headers, ['price']);
    const closeTimeCol = findCol(headers, ['close time']);
    // Second "Price" column in MT4 is close price (usually after T/P)
    const closePriceCol = headers.map(normHeader).lastIndexOf('price');

    const executions: ParsedExecution[] = [];
    let skippedRows = 0;
    let seq = 0;
    for (let i = mt4HeaderIdx + 1; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.length < 9) continue;
      const side = parseSideToken(row[typeCol]);
      const symbol = row[itemCol]?.trim() ?? '';
      const qty = parseFlexibleNumber(row[sizeCol]);
      const openPrice = parseFlexibleNumber(row[openPriceCol]);
      const closePrice = parseFlexibleNumber(row[closePriceCol]);
      const openTime = parseStatementTimestamp(row[openTimeCol], sourceTimezone);
      const closeTime = parseStatementTimestamp(row[closeTimeCol], sourceTimezone);
      if (!side || !symbol || !qty || qty <= 0 || !openPrice || !openTime) {
        skippedRows++;
        continue;
      }
      const ticket = row[ticketCol]?.trim();
      const rawRow = rowToRecord(headers, row);
      executions.push(
        makeExec({
          accountIdentifier: 'MT4',
          contractSymbol: symbol,
          side,
          qty,
          price: openPrice,
          execTimeUtc: openTime,
          seq: ++seq,
          externalId: ticket ? `${ticket}-open` : undefined,
          assetClass: 'forex',
          rawRow,
        }),
      );
      if (closePrice && closeTime) {
        executions.push(
          makeExec({
            accountIdentifier: 'MT4',
            contractSymbol: symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            qty,
            price: closePrice,
            execTimeUtc: closeTime,
            seq: ++seq,
            externalId: ticket ? `${ticket}-close` : undefined,
            assetClass: 'forex',
            rawRow,
          }),
        );
      }
    }

    return {
      formatId: 'mt4_html',
      formatLabel: 'MetaTrader 4 — Trade Statement (HTML)',
      defaultTimezone: sourceTimezone,
      headers,
      rowCountEstimate: executions.length + skippedRows,
      executions,
      errors: [],
      warnings: ['MetaTrader 4 closed positions were reconstructed into entry and exit fills.'],
      skippedRows,
      reconstructedFromTrades: true,
    };
  }

  return null;
}

// --- Section-based CSV Parsers: IBKR Activity & ThinkorSwim -----------------

function parseIbkrActivityCsv(content: string, sourceTimezone: string): AutoParsedStatement {
  const lines = content.split(/\r?\n/);
  let headers: string[] = [];
  const executions: ParsedExecution[] = [];
  let skippedRows = 0;
  let seq = 0;

  for (const line of lines) {
    if (!line.startsWith('Trades,')) continue;
    const parsed = parseCsv(line, ',');
    const row = parsed.header;
    if (row[1] === 'Header') {
      headers = row;
      continue;
    }
    if (row[1] !== 'Data' || headers.length === 0) continue;
    if ((row[2] ?? '').toLowerCase() !== 'order') {
      skippedRows++;
      continue;
    }
    const symCol = findCol(headers, ['symbol']);
    const timeCol = findCol(headers, ['date/time', 'datetime']);
    const qtyCol = findCol(headers, ['quantity']);
    const priceCol = findCol(headers, ['t. price', 'trade price', 'price']);
    const catCol = findCol(headers, ['asset category']);

    const symbol = row[symCol]?.trim() ?? '';
    const qtyRaw = parseFlexibleNumber(row[qtyCol]);
    const price = parseFlexibleNumber(row[priceCol]);
    const execTimeUtc = parseStatementTimestamp(row[timeCol], sourceTimezone);
    if (!symbol || qtyRaw === null || qtyRaw === 0 || price === null || price <= 0 || !execTimeUtc) {
      skippedRows++;
      continue;
    }
    const cat = (row[catCol] ?? '').toLowerCase();
    const assetClass: AssetClass = cat.includes('future')
      ? 'futures'
      : cat.includes('option')
        ? 'option'
        : cat.includes('forex')
          ? 'forex'
          : 'equity';

    executions.push(
      makeExec({
        accountIdentifier: 'IBKR',
        contractSymbol: symbol,
        side: qtyRaw > 0 ? 'buy' : 'sell',
        qty: Math.abs(qtyRaw),
        price,
        execTimeUtc,
        seq: ++seq,
        assetClass,
        rawRow: rowToRecord(headers, row),
      }),
    );
  }

  return {
    formatId: 'ibkr_activity_csv',
    formatLabel: 'Interactive Brokers — Activity Statement CSV',
    defaultTimezone: sourceTimezone,
    headers,
    rowCountEstimate: executions.length + skippedRows,
    executions,
    errors: [],
    warnings: skippedRows > 0 ? [`Skipped ${skippedRows} summary/subtotal row(s).`] : [],
    skippedRows,
    reconstructedFromTrades: false,
  };
}

function parseThinkorSwimCsv(content: string, sourceTimezone: string): AutoParsedStatement {
  const lines = content.split(/\r?\n/);
  const sectionIdx = lines.findIndex((l) => /Account Trade History/i.test(l));
  const executions: ParsedExecution[] = [];
  let headers: string[] = [];
  let skippedRows = 0;
  let seq = 0;

  if (sectionIdx >= 0) {
    let i = sectionIdx + 1;
    while (i < lines.length && !lines[i]!.trim()) i++;
    if (i < lines.length) {
      headers = parseCsv(lines[i]!, ',').header;
      i++;
      const timeCol = findCol(headers, ['exec time', 'time']);
      const sideCol = findCol(headers, ['side']);
      const qtyCol = findCol(headers, ['qty', 'quantity']);
      const symCol = findCol(headers, ['symbol']);
      const priceCol = findCol(headers, ['price', 'net price']);
      const typeCol = findCol(headers, ['type']);

      for (; i < lines.length; i++) {
        const line = lines[i]!.trim();
        if (!line || /^[A-Za-z\s]+History|Equities|Profits and Losses/i.test(line)) break;
        const row = parseCsv(line, ',').header;
        const symbol = row[symCol]?.trim() ?? '';
        const side = parseSideToken(row[sideCol]);
        const qtyRaw = parseFlexibleNumber(row[qtyCol]);
        const price = parseFlexibleNumber(row[priceCol]);
        const execTimeUtc = parseStatementTimestamp(row[timeCol], sourceTimezone);
        if (!symbol || !side || qtyRaw === null || qtyRaw === 0 || price === null || price <= 0 || !execTimeUtc) {
          skippedRows++;
          continue;
        }
        const typeStr = (row[typeCol] ?? '').toLowerCase();
        const assetClass: AssetClass = typeStr.includes('future')
          ? 'futures'
          : typeStr.includes('option') || typeStr.includes('call') || typeStr.includes('put')
            ? 'option'
            : 'equity';
        executions.push(
          makeExec({
            accountIdentifier: 'ThinkorSwim',
            contractSymbol: symbol,
            side,
            qty: Math.abs(qtyRaw),
            price,
            execTimeUtc,
            seq: ++seq,
            assetClass,
            rawRow: rowToRecord(headers, row),
          }),
        );
      }
    }
  }

  return {
    formatId: 'thinkorswim_csv',
    formatLabel: 'ThinkorSwim / Schwab — Account Statement CSV',
    defaultTimezone: sourceTimezone,
    headers,
    rowCountEstimate: executions.length + skippedRows,
    executions,
    errors: [],
    warnings: skippedRows > 0 ? [`Skipped ${skippedRows} non-fill row(s).`] : [],
    skippedRows,
    reconstructedFromTrades: false,
  };
}

// --- Tabular CSV Format Parsers ---------------------------------------------

function parseHyperliquidCsv(
  headers: string[],
  rows: string[][],
  sourceTimezone: string,
): AutoParsedStatement {
  const timeCol = findCol(headers, ['time']);
  const coinCol = findCol(headers, ['coin']);
  const dirCol = findCol(headers, ['dir']);
  const pxCol = findCol(headers, ['px']);
  const szCol = findCol(headers, ['sz']);

  const executions: ParsedExecution[] = [];
  let skippedRows = 0;
  let seq = 0;

  for (const row of rows) {
    const dirRaw = (row[dirCol] ?? '').replace(/\(.*?\)/g, '').trim();
    const dirLower = dirRaw.toLowerCase();
    // Skip spot buys/sells (Hyperliquid spot exports lack fee-token currency)
    if (dirLower === 'buy' || dirLower === 'sell') {
      skippedRows++;
      continue;
    }
    const side = parseSideToken(dirRaw);
    let coin = (row[coinCol] ?? '').trim();
    // Normalize HIP-3 display labels like "ANTH (io)" -> "io:ANTH"
    const hip3 = coin.match(/^(.+?)\s*\(([^)]+)\)$/);
    if (hip3) coin = `${hip3[2]!.trim()}:${hip3[1]!.trim()}`;

    const price = parseFlexibleNumber(row[pxCol]);
    const qty = parseFlexibleNumber(row[szCol]);
    const execTimeUtc = parseStatementTimestamp(row[timeCol], sourceTimezone);
    if (!coin || !side || !qty || qty <= 0 || !price || price <= 0 || !execTimeUtc) {
      skippedRows++;
      continue;
    }
    executions.push(
      makeExec({
        accountIdentifier: 'Hyperliquid',
        contractSymbol: coin,
        side,
        qty,
        price,
        execTimeUtc,
        seq: ++seq,
        assetClass: 'crypto',
        rawRow: rowToRecord(headers, row),
      }),
    );
  }

  return {
    formatId: 'hyperliquid_csv',
    formatLabel: 'Hyperliquid — Perpetual Trade History CSV',
    defaultTimezone: sourceTimezone,
    headers,
    rowCountEstimate: rows.length,
    executions,
    errors: [],
    warnings: skippedRows > 0 ? [`Skipped ${skippedRows} spot or invalid row(s).`] : [],
    skippedRows,
    reconstructedFromTrades: false,
  };
}

function parseTradeZellaCsv(
  headers: string[],
  rows: string[][],
  sourceTimezone: string,
): AutoParsedStatement {
  const symCol = findCol(headers, ['symbol', 'instrument']);
  const sideCol = findCol(headers, ['side', 'direction']);
  const openDateCol = findCol(headers, ['open date', 'entry date', 'entry time']);
  const closeDateCol = findCol(headers, ['close date', 'exit date', 'exit time']);
  const entryPriceCol = findCol(headers, ['entry price', 'avg entry', 'open price']);
  const exitPriceCol = findCol(headers, ['exit price', 'avg exit', 'close price']);
  const qtyCol = findCol(headers, ['volume', 'qty', 'quantity', 'size', 'contracts', 'shares']);
  const acctCol = findCol(headers, ['account', 'account name']);

  const executions: ParsedExecution[] = [];
  let skippedRows = 0;
  let seq = 0;

  for (const row of rows) {
    const symbol = row[symCol]?.trim() ?? '';
    const side = parseSideToken(row[sideCol]);
    const qty = parseFlexibleNumber(row[qtyCol]);
    const entryPrice = parseFlexibleNumber(row[entryPriceCol]);
    const exitPrice = parseFlexibleNumber(row[exitPriceCol]);
    const openTime = parseStatementTimestamp(row[openDateCol], sourceTimezone);
    const closeTime = parseStatementTimestamp(row[closeDateCol], sourceTimezone);
    if (!symbol || !side || !qty || qty <= 0 || !entryPrice || !openTime) {
      skippedRows++;
      continue;
    }
    const account = acctCol >= 0 && row[acctCol]?.trim() ? row[acctCol]!.trim() : 'TradeZella';
    const rawRow = rowToRecord(headers, row);
    executions.push(
      makeExec({
        accountIdentifier: account,
        contractSymbol: symbol,
        side,
        qty,
        price: entryPrice,
        execTimeUtc: openTime,
        seq: ++seq,
        assetClass: inferAssetClass(symbol, 'equity'),
        rawRow,
      }),
    );
    if (exitPrice && closeTime) {
      executions.push(
        makeExec({
          accountIdentifier: account,
          contractSymbol: symbol,
          side: side === 'buy' ? 'sell' : 'buy',
          qty,
          price: exitPrice,
          execTimeUtc: closeTime,
          seq: ++seq,
          assetClass: inferAssetClass(symbol, 'equity'),
          rawRow,
        }),
      );
    }
  }

  return {
    formatId: 'tradezella_csv',
    formatLabel: 'TradeZella — Trade Export CSV (Migration)',
    defaultTimezone: sourceTimezone,
    headers,
    rowCountEstimate: rows.length,
    executions,
    errors: [],
    warnings: ['Trade-level rows were reconstructed into entry and exit fills at average prices.'],
    skippedRows,
    reconstructedFromTrades: true,
  };
}

function parseTradingViewStrategyCsv(
  headers: string[],
  rows: string[][],
  sourceTimezone: string,
): AutoParsedStatement {
  const typeCol = findCol(headers, ['type']);
  const timeCol = findCol(headers, ['date/time', 'date and time', 'time']);
  const priceCol = findCol(headers, ['price usdt', 'price usd', 'price']);
  const qtyCol = findCol(headers, ['contracts', 'quantity', 'qty', 'position size (qty)']);
  const symCol = findCol(headers, ['symbol', 'ticker']);
  const tradeNumCol = findCol(headers, ['trade #']);

  const executions: ParsedExecution[] = [];
  let skippedRows = 0;
  let seq = 0;

  for (const row of rows) {
    const side = parseSideToken(row[typeCol]);
    const price = parseFlexibleNumber(row[priceCol]);
    const qty = parseFlexibleNumber(row[qtyCol]);
    const execTimeUtc = parseStatementTimestamp(row[timeCol], sourceTimezone);
    const symbol = (symCol >= 0 ? row[symCol]?.trim() : '') || 'STRATEGY';
    if (!side || !price || price <= 0 || !qty || qty <= 0 || !execTimeUtc) {
      skippedRows++;
      continue;
    }
    const tradeNum = tradeNumCol >= 0 ? row[tradeNumCol]?.trim() : undefined;
    executions.push(
      makeExec({
        accountIdentifier: 'TradingView-Strategy',
        contractSymbol: symbol,
        side,
        qty,
        price,
        execTimeUtc,
        seq: ++seq,
        externalId: tradeNum ? `tv-${tradeNum}-${seq}` : undefined,
        assetClass: inferAssetClass(symbol, 'futures'),
        rawRow: rowToRecord(headers, row),
      }),
    );
  }

  return {
    formatId: 'tradingview_strategy_csv',
    formatLabel: 'TradingView — Strategy Tester Export CSV',
    defaultTimezone: sourceTimezone,
    headers,
    rowCountEstimate: rows.length,
    executions,
    errors: [],
    warnings: skippedRows > 0 ? [`Skipped ${skippedRows} unreadable row(s).`] : [],
    skippedRows,
    reconstructedFromTrades: false,
  };
}

interface DeclarativeFormatSpec {
  id: ImportSource;
  label: string;
  defaultAccount: string;
  defaultAssetClass: AssetClass;
  defaultTimezone: string;
  requiredHeaders: string[][];
  columns: {
    symbol: string[];
    side: string[];
    qty: string[];
    price: string[];
    time: string[];
    date?: string[];
    account?: string[];
    orderId?: string[];
    fillId?: string[];
    status?: string[];
  };
  allowedStatuses?: string[];
}

const DECLARATIVE_FORMATS: readonly DeclarativeFormatSpec[] = [
  {
    id: 'ninjatrader_csv',
    label: 'NinjaTrader 8 — Executions CSV',
    defaultAccount: 'NinjaTrader',
    defaultAssetClass: 'futures',
    defaultTimezone: 'America/New_York',
    requiredHeaders: [['instrument'], ['action'], ['quantity', 'qty'], ['price'], ['time']],
    columns: {
      symbol: ['instrument'],
      side: ['action'],
      qty: ['quantity', 'qty'],
      price: ['price'],
      time: ['time'],
      account: ['account'],
      orderId: ['order id', 'orderid'],
      fillId: ['id', 'execution id', 'executionid'],
    },
  },
  {
    id: 'tradovate_csv',
    label: 'Tradovate — Fills CSV',
    defaultAccount: 'Tradovate',
    defaultAssetClass: 'futures',
    defaultTimezone: 'America/Chicago',
    requiredHeaders: [['contract'], ['b/s'], ['filled qty', 'qty'], ['avg fill price', 'price'], ['fill time', 'timestamp']],
    columns: {
      symbol: ['contract'],
      side: ['b/s'],
      qty: ['filled qty', 'qty'],
      price: ['avg fill price', 'price'],
      time: ['fill time', 'timestamp'],
      account: ['account'],
      orderId: ['orderid', 'order id'],
      fillId: ['fill id', 'fillid', 'id'],
      status: ['status'],
    },
    allowedStatuses: ['filled'],
  },
  {
    id: 'topstepx_csv',
    label: 'TopstepX — Fills CSV',
    defaultAccount: 'TopstepX',
    defaultAssetClass: 'futures',
    defaultTimezone: 'UTC',
    requiredHeaders: [['contractname'], ['executeprice', 'price'], ['filledat', 'enteredat']],
    columns: {
      symbol: ['contractname'],
      side: ['side', 'type'],
      qty: ['size', 'qty', 'quantity'],
      price: ['executeprice', 'price'],
      time: ['filledat', 'enteredat'],
      account: ['accountname', 'account'],
      orderId: ['orderid'],
      fillId: ['id', 'tradeid'],
      status: ['status'],
    },
    allowedStatuses: ['filled', 'completed', ''],
  },
  {
    id: 'tradingview_paper_csv',
    label: 'TradingView — Paper Trading History CSV',
    defaultAccount: 'TradingView',
    defaultAssetClass: 'futures',
    defaultTimezone: 'UTC',
    requiredHeaders: [['symbol'], ['side'], ['qty'], ['fill price']],
    columns: {
      symbol: ['symbol'],
      side: ['side'],
      qty: ['qty'],
      price: ['fill price'],
      time: ['closing time', 'placing time', 'time'],
      orderId: ['order id'],
      status: ['status'],
    },
    allowedStatuses: ['filled', ''],
  },
  {
    id: 'ibkr_flex_csv',
    label: 'Interactive Brokers — Flex Query CSV',
    defaultAccount: 'IBKR',
    defaultAssetClass: 'equity',
    defaultTimezone: 'America/New_York',
    requiredHeaders: [['clientaccountid'], ['symbol'], ['date/time', 'datetime'], ['tradeprice', 'price']],
    columns: {
      symbol: ['symbol'],
      side: ['buy/sell', 'side'],
      qty: ['quantity'],
      price: ['tradeprice', 'price'],
      time: ['date/time', 'datetime'],
      account: ['clientaccountid'],
      orderId: ['iborderid'],
      fillId: ['ibexecid', 'tradeid'],
    },
  },
  {
    id: 'webull_csv',
    label: 'Webull — Orders CSV',
    defaultAccount: 'Webull',
    defaultAssetClass: 'equity',
    defaultTimezone: 'America/New_York',
    requiredHeaders: [['symbol'], ['side'], ['status'], ['filled'], ['avg price']],
    columns: {
      symbol: ['symbol'],
      side: ['side'],
      qty: ['filled'],
      price: ['avg price'],
      time: ['filled time', 'placed time'],
      status: ['status'],
    },
    allowedStatuses: ['filled'],
  },
  {
    id: 'dastrader_csv',
    label: 'DAS Trader Pro — Trades CSV',
    defaultAccount: 'DAS',
    defaultAssetClass: 'equity',
    defaultTimezone: 'America/New_York',
    requiredHeaders: [['symb'], ['b/s'], ['price'], ['time']],
    columns: {
      symbol: ['symb'],
      side: ['b/s'],
      qty: ['shares', 'qty', 'quantity'],
      price: ['price'],
      time: ['time'],
      date: ['date'],
      account: ['account'],
      orderId: ['orderid', 'oid'],
      fillId: ['tradeid', 'execid'],
    },
  },
  {
    id: 'mt5_deals',
    label: 'MetaTrader 5 — Deals CSV',
    defaultAccount: 'MT5',
    defaultAssetClass: 'forex',
    defaultTimezone: 'UTC',
    requiredHeaders: [['deal'], ['symbol'], ['type'], ['direction'], ['volume'], ['price']],
    columns: {
      symbol: ['symbol'],
      side: ['type'],
      qty: ['volume'],
      price: ['price'],
      time: ['time'],
      orderId: ['order'],
      fillId: ['deal'],
    },
  },
  {
    id: 'tradervue_csv',
    label: 'Tradervue — Generic Fill CSV (Migration)',
    defaultAccount: 'Tradervue',
    defaultAssetClass: 'equity',
    defaultTimezone: 'America/New_York',
    requiredHeaders: [['date'], ['time'], ['symbol'], ['quantity'], ['price'], ['side']],
    columns: {
      symbol: ['symbol'],
      side: ['side'],
      qty: ['quantity'],
      price: ['price'],
      time: ['time'],
      date: ['date'],
      account: ['account'],
    },
  },
];

function parseDeclarativeFormat(
  spec: DeclarativeFormatSpec,
  headers: string[],
  rows: string[][],
  sourceTimezone: string,
): AutoParsedStatement {
  const symCol = findCol(headers, spec.columns.symbol);
  const sideCol = findCol(headers, spec.columns.side);
  const qtyCol = findCol(headers, spec.columns.qty);
  const priceCol = findCol(headers, spec.columns.price);
  const timeCol = findCol(headers, spec.columns.time);
  const dateCol = spec.columns.date ? findCol(headers, spec.columns.date) : -1;
  const acctCol = spec.columns.account ? findCol(headers, spec.columns.account) : -1;
  const orderCol = spec.columns.orderId ? findCol(headers, spec.columns.orderId) : -1;
  const fillCol = spec.columns.fillId ? findCol(headers, spec.columns.fillId) : -1;
  const statusCol = spec.columns.status ? findCol(headers, spec.columns.status) : -1;

  const executions: ParsedExecution[] = [];
  const errors: RowError[] = [];
  let skippedRows = 0;
  let seq = 0;

  rows.forEach((row, idx) => {
    if (statusCol >= 0 && spec.allowedStatuses) {
      const st = (row[statusCol] ?? '').trim().toLowerCase();
      if (!spec.allowedStatuses.includes(st)) {
        skippedRows++;
        return;
      }
    }
    const symbol = (row[symCol] ?? '').trim();
    const qtyRaw = parseFlexibleNumber(row[qtyCol]);
    const price = parseFlexibleNumber(row[priceCol]);
    const side =
      parseSideToken(row[sideCol]) ??
      (qtyRaw !== null && qtyRaw < 0 ? 'sell' : qtyRaw !== null && qtyRaw > 0 ? 'buy' : null);

    const rawTime =
      dateCol >= 0 && row[dateCol]?.trim()
        ? `${row[dateCol]!.trim()} ${(row[timeCol] ?? '').trim()}`
        : (row[timeCol] ?? '').trim();
    const execTimeUtc = parseStatementTimestamp(rawTime, sourceTimezone);

    if (!symbol || !side || qtyRaw === null || qtyRaw === 0 || price === null || price <= 0 || !execTimeUtc) {
      skippedRows++;
      errors.push({ line: idx + 2, reason: 'invalid_row' });
      return;
    }

    const accountIdentifier =
      acctCol >= 0 && row[acctCol]?.trim() ? row[acctCol]!.trim() : spec.defaultAccount;

    executions.push(
      makeExec({
        accountIdentifier,
        contractSymbol: symbol,
        side,
        qty: Math.abs(qtyRaw),
        price,
        execTimeUtc,
        seq: ++seq,
        orderId: orderCol >= 0 ? row[orderCol]?.trim() || undefined : undefined,
        fillId: fillCol >= 0 ? row[fillCol]?.trim() || undefined : undefined,
        assetClass: inferAssetClass(symbol, spec.defaultAssetClass),
        rawRow: rowToRecord(headers, row),
      }),
    );
  });

  const warnings: string[] = [];
  if (skippedRows > 0) {
    warnings.push(`Skipped ${skippedRows} non-filled or incomplete row(s).`);
  }

  return {
    formatId: spec.id,
    formatLabel: spec.label,
    defaultTimezone: spec.defaultTimezone,
    headers,
    rowCountEstimate: rows.length,
    executions,
    errors,
    warnings,
    skippedRows,
    reconstructedFromTrades: false,
  };
}

/**
 * Attempt to auto-detect and parse any of the 16+ built-in broker or migration
 * statement formats. Returns `null` for Sierra Chart TSV (handled by the dedicated
 * Sierra template with priceScale) or unrecognized CSVs (handled by the column mapper).
 */
export function detectAndParseStatement(
  fileBuffer: Buffer,
  options?: { sourceTimezone?: string },
): AutoParsedStatement | null {
  // 1. Binary `.xlsx` (XTB xStation workbook)
  if (isZipBuffer(fileBuffer)) {
    return parseXtbWorkbook(fileBuffer, options?.sourceTimezone ?? 'UTC');
  }

  const content = fileBuffer.toString('utf-8').replace(/^\uFEFF/, '');
  const trimmed = content.trimStart();

  // 2. IBKR Flex XML
  if (trimmed.startsWith('<') && /<FlexQueryResponse\b/i.test(trimmed.slice(0, 2000))) {
    return parseIbkrFlexXml(content, options?.sourceTimezone ?? 'America/New_York');
  }

  // 3. MetaTrader 4 / 5 HTML statements
  if (trimmed.startsWith('<') && /<table\b/i.test(trimmed.slice(0, 8000))) {
    return parseMetaTraderHtml(content, options?.sourceTimezone ?? 'UTC');
  }

  // 4. Multi-section statements (IBKR Activity CSV, ThinkorSwim Statement CSV)
  if (/^Trades,Header,/m.test(content)) {
    return parseIbkrActivityCsv(content, options?.sourceTimezone ?? 'America/New_York');
  }
  if (/^Account Trade History\b/im.test(content)) {
    return parseThinkorSwimCsv(content, options?.sourceTimezone ?? 'America/New_York');
  }

  // 5. Standard delimited CSV / TSV
  const firstLine = content.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = sniffDelimiter(firstLine);
  const parsed = parseCsv(content, delimiter);
  const headers = parsed.header;
  if (headers.length === 0) return null;
  const hset = headerSetOf(headers);

  // Preserve Sierra Chart Trade Activity Log on the dedicated Sierra template path (handles priceScale)
  if (hset.has('tradeaccount') && hset.has('fillprice') && (hset.has('serviceorderid') || hset.has('datetime'))) {
    return null;
  }

  // Hyperliquid trade history CSV
  if (hset.has('coin') && hset.has('dir') && hset.has('px') && hset.has('sz')) {
    return parseHyperliquidCsv(headers, parsed.rows, options?.sourceTimezone ?? 'UTC');
  }

  // TradingView Strategy Tester list of trades
  if (hset.has('trade #') && hset.has('type') && (hset.has('date/time') || hset.has('date and time'))) {
    return parseTradingViewStrategyCsv(headers, parsed.rows, options?.sourceTimezone ?? 'UTC');
  }

  // TradeZella trade-level export
  if (hset.has('open date') && (hset.has('entry price') || hset.has('net p&l') || hset.has('net pnl'))) {
    return parseTradeZellaCsv(headers, parsed.rows, options?.sourceTimezone ?? 'America/New_York');
  }

  // Declarative fill formats (NinjaTrader, Tradovate, TopstepX, TradingView Paper, IBKR Flex CSV, Webull, DAS, MT5 CSV, Tradervue)
  for (const spec of DECLARATIVE_FORMATS) {
    const matches = spec.requiredHeaders.every((aliases) => aliases.some((a) => hset.has(a)));
    if (matches) {
      return parseDeclarativeFormat(
        spec,
        headers,
        parsed.rows,
        options?.sourceTimezone ?? spec.defaultTimezone,
      );
    }
  }

  return null;
}
