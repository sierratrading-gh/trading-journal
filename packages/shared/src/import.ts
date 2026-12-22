import { IMPORT_SOURCES, type ImportSource } from './enums';

/**
 * Canonical fields the importer needs per execution. Sierra's export
 * columns vary by configuration, so the importer maps *their* columns onto these.
 * `externalId`, `orderId`, and `fillId` are optional.
 *
 * Commissions are NOT imported per fill — they are configured per account, per
 * symbol via commission profiles (Settings → Commissions) and applied during
 * reconstruction. There is therefore no `commission`/`fees` canonical field.
 *
 * `orderId` + `fillId` drive deduplication: the broker order id (e.g. Sierra's
 * ServiceOrderID) paired with the per-fill execution id (FillExecutionServiceID)
 * is unique per fill and stable across re-exports / symbol-format drift, where the
 * synthesized timestamp key is not.
 */
export const CANONICAL_FIELDS = [
  'execTime',
  'account',
  'contractSymbol',
  'side',
  'qty',
  'price',
  'externalId',
  'orderId',
  'fillId',
] as const;
export type CanonicalField = (typeof CANONICAL_FIELDS)[number];

export const REQUIRED_CANONICAL_FIELDS: readonly CanonicalField[] = [
  'execTime',
  'account',
  'contractSymbol',
  'side',
  'qty',
  'price',
];

/** Maps each canonical field to the source CSV column header it comes from. */
export type ColumnMapping = Partial<Record<CanonicalField, string>>;

/**
 * Parsing options that, together with the column mapping, fully specify how to
 * read a given source's CSV. Saved as part of a reusable template so subsequent
 * imports are one click.
 */
export interface ImportParseOptions {
  /**
   * IANA timezone of the CSV's timestamps. Sierra exports in a configurable tz;
   * we normalize to UTC at the boundary. DST-safe.
   */
  sourceTimezone: string;
  /**
   * Optional explicit timestamp format (tokens: YYYY MM DD HH mm ss SSS). If
   * omitted, the parser accepts ISO-8601 and common Sierra formats.
   */
  timestampFormat?: string;
  /** Source tokens meaning "buy" (case-insensitive), e.g. ["Buy","B","Bot","BOT"]. */
  buyValues: string[];
  /** Source tokens meaning "sell" (case-insensitive), e.g. ["Sell","S","Sld","SLD"]. */
  sellValues: string[];
  /** Decimal separator used by the export. Default ".". */
  decimalSeparator: '.' | ',';
  /** CSV delimiter. Default ",". Sierra's Trade Activity Log export is tab-separated ("\t"). */
  delimiter: string;
  /**
   * Whether quantities/prices may use thousands separators to strip. Default true.
   */
  stripThousands: boolean;
  /**
   * Integer factor the source scaled prices up by; the importer divides by it to
   * recover the real price (`realPrice = rawPrice / priceScale`). Sierra's Trade
   * Activity Log exports CME index futures as integers scaled ×100 (e.g. FillPrice
   * `666775.0000000` is 6667.75). Omit or set 1 for sources that export real prices.
   */
  priceScale?: number;
}

/**
 * A reusable import template: a saved column mapping + parse options for one
 * source (e.g. `sierra_csv`).
 */
export interface ImportTemplate {
  id: string;
  source: ImportSource;
  name: string;
  mapping: ColumnMapping;
  options: ImportParseOptions;
}

/**
 * Default mapping for Sierra Chart's "Trade Activity Log" export, validated
 * against a real 17k-row sample (scope §10 open questions 1–3, now resolved). The
 * UI lets the user remap columns; this is the one-click starting point. Notable
 * facts the real export forced, each of which would silently corrupt the import:
 *
 *  - **Tab-separated**, not comma — 29 columns.
 *  - **`Quantity` is the per-fill quantity**; `FilledQuantity` is the order's
 *    running cumulative total, so mapping qty→FilledQuantity over-counts wildly.
 *    With `Quantity`, every (account, contract) in the sample nets exactly flat.
 *  - **Prices are integers scaled ×100** (`priceScale`); `666775` means 6667.75.
 *  - **Timestamps use `DateTime`** (microsecond fill time), not `FillDateTime`,
 *    and the account is `TradeAccount`, not `Account`.
 *  - **Dedup is by order id + fill id**: `ServiceOrderID` (the broker order id,
 *    stable across re-exports and symbol-format drift) paired with the per-fill
 *    `FillExecutionServiceID`. An order id *alone* repeats across an order's
 *    partial fills (up to 16× in real data) and would collapse them; the per-fill
 *    id alone recycles across orders/accounts; the **pair** is unique per fill.
 *    Falls back to the synthesized microsecond-precise timestamp key if an id is
 *    absent.
 *  - **No commission/fees columns** — commissions are not imported per fill; they
 *    are configured per account/symbol (commission profiles) and applied during
 *    reconstruction, so a trade's net P/L comes from the account's profile.
 */
export const DEFAULT_SIERRA_TEMPLATE: Omit<ImportTemplate, 'id'> = {
  source: 'sierra_csv',
  name: 'Sierra Chart — Trade Activity Log',
  mapping: {
    execTime: 'DateTime',
    account: 'TradeAccount',
    contractSymbol: 'Symbol',
    side: 'BuySell',
    qty: 'Quantity',
    price: 'FillPrice',
    orderId: 'ServiceOrderID',
    fillId: 'FillExecutionServiceID',
  },
  options: {
    // Sierra stamps the export in its configured Time Zone. Our exports are in UTC
    // (verified: fills align to the second against UTC market-data bars; reading
    // them as ET shifted every fill +4/5h and misplaced chart markers). Affects
    // trading-day bucketing and chart alignment only — not netting or P/L. Change
    // this (or confirm it at import) if a given export is stamped in another zone.
    sourceTimezone: 'UTC',
    buyValues: ['Buy', 'B', 'Bot', 'BOT', 'BUY'],
    sellValues: ['Sell', 'S', 'Sld', 'SLD', 'SELL'],
    decimalSeparator: '.',
    delimiter: '\t',
    stripThousands: true,
    priceScale: 100,
  },
};

// --- Column-mapping suggestion (provider-agnostic) --------------------------
//
// Different brokers/data providers label their columns differently, so the
// importer suggests a mapping from a file's header and lets the user confirm it
// in the UI. These helpers are pure (browser- and node-safe) and unit-tested.

/** Normalize a header for tolerant matching: lowercase, drop non-alphanumerics. */
function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Candidate source headers per canonical field, highest-priority first. Matching
 * is by normalized equality, so "Trade Account", "trade_account", and
 * "TradeAccount" all match. NOTE: `qty` intentionally excludes `FilledQuantity` —
 * in Sierra that column is the order's running *cumulative* total, not the
 * per-fill quantity (mapping to it over-counts massively).
 *
 * `orderId` lists `ServiceOrderID` before `InternalOrderID` deliberately: the
 * broker id is stable across re-exports, so it is preferred. `fillId` (the per-fill
 * execution id) discriminates an order's partial fills so they are never collapsed.
 * `externalId` stays absent here — it is a legacy single-column dedup id, opt-in via
 * the UI; `orderId`/`fillId` supersede it.
 */
const HEADER_SYNONYMS: Readonly<Record<Exclude<CanonicalField, 'externalId'>, readonly string[]>> = {
  execTime: ['DateTime', 'FillDateTime', 'TransDateTime', 'FillTime', 'ExecutionTime', 'Time', 'Timestamp'],
  account: ['TradeAccount', 'Account', 'AccountID', 'AccountName', 'AccountNumber'],
  contractSymbol: ['Symbol', 'ContractSymbol', 'Contract', 'Instrument', 'Ticker'],
  side: ['BuySell', 'Side', 'BuyOrSell', 'BS', 'Direction', 'Action'],
  qty: ['Quantity', 'Qty', 'FillQuantity', 'FillQty', 'Size', 'Contracts', 'Shares'],
  price: ['FillPrice', 'Price', 'AvgFillPrice', 'FillAvgPrice', 'ExecutionPrice', 'AveragePrice'],
  orderId: ['ServiceOrderID', 'InternalOrderID', 'OrderID', 'ExchangeOrderID', 'ClientOrderID'],
  fillId: ['FillExecutionServiceID', 'ExecutionID', 'ExecID', 'FillID'],
};

/** Sniff the delimiter from a header line: tab when it dominates, else comma. */
export function sniffDelimiter(headerLine: string): string {
  const tabs = (headerLine.match(/\t/g) ?? []).length;
  const commas = (headerLine.match(/,/g) ?? []).length;
  return tabs > 0 && tabs >= commas ? '\t' : ',';
}

/** Best-effort canonical→source column mapping from a file's headers. */
export function suggestColumnMapping(headers: string[]): ColumnMapping {
  const byNorm = new Map<string, string>();
  for (const h of headers) {
    const n = normalizeHeader(h);
    if (n && !byNorm.has(n)) byNorm.set(n, h);
  }
  const mapping: ColumnMapping = {};
  for (const [field, candidates] of Object.entries(HEADER_SYNONYMS) as [
    Exclude<CanonicalField, 'externalId'>,
    readonly string[],
  ][]) {
    for (const cand of candidates) {
      const hit = byNorm.get(normalizeHeader(cand));
      if (hit) {
        mapping[field] = hit;
        break;
      }
    }
  }
  return mapping;
}

/**
 * A full suggested template for a file: sniffed delimiter, suggested mapping, and
 * sensible parse options. `priceScale` defaults to 100 when the header carries the
 * Sierra Trade Activity Log signature (it scales CME index futures ×100), else 1.
 */
export function suggestImportTemplate(
  headers: string[],
  headerLine: string,
  opts?: { sourceTimezone?: string },
): ImportTemplate {
  const norm = new Set(headers.map(normalizeHeader));
  const looksSierra = norm.has('fillexecutionserviceid') || norm.has('activitytype');
  return {
    id: 'suggested',
    source: 'sierra_csv',
    name: DEFAULT_SIERRA_TEMPLATE.name,
    mapping: suggestColumnMapping(headers),
    options: {
      sourceTimezone: opts?.sourceTimezone ?? DEFAULT_SIERRA_TEMPLATE.options.sourceTimezone,
      buyValues: [...DEFAULT_SIERRA_TEMPLATE.options.buyValues],
      sellValues: [...DEFAULT_SIERRA_TEMPLATE.options.sellValues],
      decimalSeparator: '.',
      delimiter: sniffDelimiter(headerLine),
      stripThousands: true,
      priceScale: looksSierra ? 100 : 1,
    },
  };
}

/**
 * Validate and normalize a user-confirmed template arriving from the UI. Throws
 * `Error(reason)` on a missing required mapping or malformed option — callers wrap
 * it as `error.import.invalidTemplate`.
 */
export function parseImportTemplate(input: unknown): ImportTemplate {
  const fail = (reason: string): never => {
    throw new Error(reason);
  };
  if (!input || typeof input !== 'object') return fail('template is not an object');
  const t = input as Record<string, unknown>;
  const rawMapping = (t.mapping ?? {}) as Record<string, unknown>;
  const rawOptions = (t.options ?? {}) as Record<string, unknown>;

  const rawSource = typeof t.source === 'string' ? t.source : 'sierra_csv';
  const source: ImportSource = (IMPORT_SOURCES as readonly string[]).includes(rawSource)
    ? (rawSource as ImportSource)
    : 'sierra_csv';
  const isAutoDetectedFormat = source !== 'sierra_csv' && source !== 'generic_csv';

  const mapping: ColumnMapping = {};
  for (const field of CANONICAL_FIELDS) {
    const col = rawMapping[field];
    if (col === undefined || col === null || col === '') continue;
    if (typeof col !== 'string') return fail(`mapping.${field} must be a column name`);
    mapping[field] = col;
  }
  if (!isAutoDetectedFormat) {
    for (const field of REQUIRED_CANONICAL_FIELDS) {
      if (!mapping[field]) return fail(`required field "${field}" is unmapped`);
    }
  }

  const delimiter = typeof rawOptions.delimiter === 'string' && rawOptions.delimiter ? rawOptions.delimiter : '\t';
  const decimalSeparator = rawOptions.decimalSeparator === ',' ? ',' : '.';
  const sourceTimezone =
    typeof rawOptions.sourceTimezone === 'string' && rawOptions.sourceTimezone
      ? rawOptions.sourceTimezone
      : DEFAULT_SIERRA_TEMPLATE.options.sourceTimezone;
  const toStrings = (v: unknown, fallback: string[]): string[] =>
    Array.isArray(v) && v.every((x) => typeof x === 'string') && v.length > 0 ? (v as string[]) : fallback;
  const priceScaleRaw = rawOptions.priceScale;
  const priceScale =
    typeof priceScaleRaw === 'number' && priceScaleRaw > 0 ? priceScaleRaw : priceScaleRaw === undefined ? 1 : 1;

  return {
    id: typeof t.id === 'string' ? t.id : 'custom',
    source,
    name: typeof t.name === 'string' && t.name ? t.name : DEFAULT_SIERRA_TEMPLATE.name,
    mapping,
    options: {
      sourceTimezone,
      buyValues: toStrings(rawOptions.buyValues, [...DEFAULT_SIERRA_TEMPLATE.options.buyValues]),
      sellValues: toStrings(rawOptions.sellValues, [...DEFAULT_SIERRA_TEMPLATE.options.sellValues]),
      decimalSeparator,
      delimiter,
      stripThousands: rawOptions.stripThousands !== false,
      priceScale,
    },
  };
}
