/**
 * Provider-agnostic CME futures symbology & canonical contract normalization.
 *
 * Decodes broker futures symbols into `(root, month, year)` and produces a canonical
 * `"<ROOT><MONTH><YY>"` key (e.g. `"ESM26"`) so exchange-suffix and single/double-digit
 * year variants (`MESM6.CME`, `MESM26_FUT_CME`) collapse to one market-data file.
 * Provider-specific ticker translation lives in each external provider under `providers/`.
 */

/** CME futures month codes → calendar month (1-12). */
export const MONTH_CODES: Readonly<Record<string, number>> = {
  F: 1,
  G: 2,
  H: 3,
  J: 4,
  K: 5,
  M: 6,
  N: 7,
  Q: 8,
  U: 9,
  V: 10,
  X: 11,
  Z: 12,
};

export interface DecodedContract {
  /** Normalized input symbol, e.g. "ESM26". */
  raw: string;
  /** Instrument root, e.g. "ES". */
  root: string;
  /** Month code letter, e.g. "M". */
  monthCode: string;
  /** Calendar month 1-12. */
  month: number;
  /** Full 4-digit year, e.g. 2026. */
  year: number;
}

/** Strip any exchange suffix and uppercase: "esm26.CME" -> "ESM26". */
export function normalizeSymbol(symbol: string): string {
  const match = symbol.trim().toUpperCase().match(/^[A-Z0-9]+/);
  return match ? match[0] : '';
}

/**
 * The instrument root of a contract symbol — the leading letters. Falls back to
 * the whole normalized symbol if there is no trailing month/year.
 */
export function extractRoot(symbol: string): string {
  const norm = normalizeSymbol(symbol);
  const decoded = decodeFuturesContract(norm);
  if (decoded) return decoded.root;
  const lead = norm.match(/^[A-Z]+/);
  return lead ? lead[0] : norm;
}

function resolveYear(yearDigits: string, referenceYear: number): number {
  if (yearDigits.length >= 2) return 2000 + Number(yearDigits.slice(-2));
  const d = Number(yearDigits);
  const base = Math.floor(referenceYear / 10) * 10 + d;
  const candidates = [base - 10, base, base + 10];
  let best = base;
  let bestDist = Infinity;
  for (const c of candidates) {
    const dist = Math.abs(c - referenceYear);
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

/**
 * Decode a futures symbol like "ESM26" / "ESM6" / "MNQZ25". Returns null if it
 * does not match the root+month+year pattern. `referenceYear` (default 2026)
 * disambiguates single-digit years.
 */
export function decodeFuturesContract(symbol: string, referenceYear = 2026): DecodedContract | null {
  const norm = normalizeSymbol(symbol);
  const m = norm.match(/^([A-Z0-9]{1,3})([FGHJKMNQUVXZ])(\d{1,2})$/);
  if (!m) return null;
  const [, root, monthCode, yearDigits] = m as unknown as [string, string, string, string];
  if (!/[A-Z]/.test(root)) return null;
  const month = MONTH_CODES[monthCode];
  if (month === undefined) return null;
  return {
    raw: norm,
    root,
    monthCode,
    month,
    year: resolveYear(yearDigits, referenceYear),
  };
}

/**
 * Standard single-digit and two-digit year contract variants (e.g. `["ESM6", "ESM26"]`).
 */
export function contractYearVariants(decoded: DecodedContract): string[] {
  const single = `${decoded.root}${decoded.monthCode}${decoded.year % 10}`;
  const double = `${decoded.root}${decoded.monthCode}${String(decoded.year % 100).padStart(2, '0')}`;
  return single === double ? [single] : [single, double];
}

/**
 * The canonical contract symbol for a raw broker symbol — the "download-once" key.
 */
export function canonicalContract(symbol: string, referenceYear = 2026): string {
  const decoded = decodeFuturesContract(symbol, referenceYear);
  if (!decoded) return normalizeSymbol(symbol);
  const yy = String(decoded.year % 100).padStart(2, '0');
  return `${decoded.root}${decoded.monthCode}${yy}`;
}

/** Whether a raw symbol decodes to a known futures contract (false → needs review). */
export function isDecodableContract(symbol: string): boolean {
  return decodeFuturesContract(symbol) !== null;
}

/** Known CME micro → e-mini/parent roots. */
export const MICRO_PARENT_ROOTS: Readonly<Record<string, string>> = {
  MES: 'ES',
  MNQ: 'NQ',
  MYM: 'YM',
  M2K: 'RTY',
  MGC: 'GC',
  SIL: 'SI',
  MHG: 'HG',
  MCL: 'CL',
  MBT: 'BTC',
  MET: 'ETH',
  M6E: '6E',
  M6A: '6A',
  M6B: '6B',
};

export function isMicroRoot(root: string): boolean {
  return root.trim().toUpperCase() in MICRO_PARENT_ROOTS;
}

export function suggestParentRoot(tradeRoot: string): string | null {
  const r = tradeRoot.trim().toUpperCase();
  if (r in MICRO_PARENT_ROOTS) return MICRO_PARENT_ROOTS[r]!;
  if (r.length >= 3 && r.startsWith('M')) return r.slice(1);
  return null;
}

export function withRoot(canonical: string, newRoot: string, referenceYear = 2026): string | null {
  const d = decodeFuturesContract(canonical, referenceYear);
  if (!d) return null;
  const yy = String(d.year % 100).padStart(2, '0');
  return `${newRoot.trim().toUpperCase()}${d.monthCode}${yy}`;
}
