/**
 * Post-transcription word/phrase replacements for Parakeet TDT (which does not
 * accept a Whisper-style `initial_prompt`).
 *
 * Rules are applied case-insensitively on whole-word boundaries in a single pass
 * (longest keys first, no chained re-matching). Bilingual EN/ES safe: bare words
 * that collide with common words (`es`, `mes`, `si`, `be`, `val`) are intentionally
 * omitted — only spaced/dotted forms (`e s`, `m e s`, `s i`, `b e`) are mapped.
 */
export const DEFAULT_STT_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  // Futures & index tickers (EN & ES)
  's and p 500': 'S&P 500',
  's & p 500': 'S&P 500',
  's and p': 'S&P',
  's & p': 'S&P',
  'e-mini': 'E-mini',
  'e mini': 'E-mini',
  'e s': 'ES',
  'e.s.': 'ES',
  'e ese': 'ES',
  'm e s': 'MES',
  'm.e.s.': 'MES',
  'micro es': 'MES',
  'micro s&p': 'MES',
  'n q': 'NQ',
  'n.q.': 'NQ',
  'en queue': 'NQ',
  'in queue': 'NQ',
  'en cue': 'NQ',
  'ene cu': 'NQ',
  'ene q': 'NQ',
  'm n q': 'MNQ',
  'm.n.q.': 'MNQ',
  'micro nq': 'MNQ',
  'micro nasdaq': 'MNQ',
  'r t y': 'RTY',
  'r.t.y.': 'RTY',
  'm 2 k': 'M2K',
  'm two k': 'M2K',
  'micro russell': 'M2K',
  'y m': 'YM',
  'y.m.': 'YM',
  'm y m': 'MYM',
  'm.y.m.': 'MYM',
  'micro dow': 'MYM',
  's p x': 'SPX',
  's.p.x.': 'SPX',
  's p y': 'SPY',
  's.p.y.': 'SPY',
  'q q q': 'QQQ',
  'triple q': 'QQQ',
  'triple qs': 'QQQ',
  'c l': 'CL',
  'c.l.': 'CL',
  'm c l': 'MCL',
  'm.c.l.': 'MCL',
  'micro crude': 'MCL',
  'micro crudo': 'MCL',
  'g c': 'GC',
  'g.c.': 'GC',
  'm g c': 'MGC',
  'm.g.c.': 'MGC',
  'micro gold': 'MGC',
  'micro oro': 'MGC',
  's i': 'SI',
  'n g': 'NG',
  'z b': 'ZB',
  'z n': 'ZN',
  'z f': 'ZF',
  'six e': '6E',
  'six j': '6J',
  'b t c': 'BTC',
  'b.t.c.': 'BTC',
  'm b t': 'MBT',
  'm.b.t.': 'MBT',
  'micro bitcoin': 'MBT',
  'v i x': 'VIX',
  'd x y': 'DXY',
  dixie: 'DXY',
  nasdaq: 'Nasdaq',

  // Indicators & market structure
  vwap: 'VWAP',
  'v wap': 'VWAP',
  'v-wap': 'VWAP',
  'v.wap': 'VWAP',
  veewap: 'VWAP',
  'v guap': 'VWAP',
  'be wap': 'VWAP',
  'bi wap': 'VWAP',
  twap: 'TWAP',
  't wap': 'TWAP',
  't-wap': 'TWAP',
  ema: 'EMA',
  'e m a': 'EMA',
  'e.m.a.': 'EMA',
  sma: 'SMA',
  's m a': 'SMA',
  's.m.a.': 'SMA',
  atr: 'ATR',
  'a t r': 'ATR',
  'a.t.r.': 'ATR',
  rsi: 'RSI',
  'r s i': 'RSI',
  'r.s.i.': 'RSI',
  macd: 'MACD',
  'mac d': 'MACD',
  'm a c d': 'MACD',
  ifvg: 'IFVG',
  'i f v g': 'IFVG',
  'i.f.v.g.': 'IFVG',
  fvg: 'FVG',
  'f v g': 'FVG',
  'f.v.g.': 'FVG',
  vpoc: 'VPOC',
  'v p o c': 'VPOC',
  'v.p.o.c.': 'VPOC',
  poc: 'POC',
  'p o c': 'POC',
  'p.o.c.': 'POC',
  vah: 'VAH',
  'v a h': 'VAH',
  'v.a.h.': 'VAH',
  'v a l': 'VAL',
  'v.a.l.': 'VAL',
  tpo: 'TPO',
  't p o': 'TPO',
  't.p.o.': 'TPO',
  'o r b': 'ORB',
  'o.r.b.': 'ORB',
  ibh: 'IBH',
  'i b h': 'IBH',
  'i.b.h.': 'IBH',
  ibl: 'IBL',
  'i b l': 'IBL',
  'i.b.l.': 'IBL',
  pdh: 'PDH',
  'p d h': 'PDH',
  'p.d.h.': 'PDH',
  pdl: 'PDL',
  'p d l': 'PDL',
  'p.d.l.': 'PDL',
  onh: 'ONH',
  'o n h': 'ONH',
  'o.n.h.': 'ONH',
  onl: 'ONL',
  'o n l': 'ONL',
  'o.n.l.': 'ONL',
  hod: 'HOD',
  'h o d': 'HOD',
  'h.o.d.': 'HOD',
  lod: 'LOD',
  'l o d': 'LOD',
  'l.o.d.': 'LOD',
  rth: 'RTH',
  'r t h': 'RTH',
  'r.t.h.': 'RTH',
  eth: 'ETH',
  'e t h': 'ETH',
  'e.t.h.': 'ETH',
  cvd: 'CVD',
  'c v d': 'CVD',
  'c.v.d.': 'CVD',
  'd o m': 'DOM',
  'd.o.m.': 'DOM',
  'b o s': 'BOS',
  'b.o.s.': 'BOS',
  choch: 'CHoCH',
  'c h o c h': 'CHoCH',
  smt: 'SMT',
  's m t': 'SMT',
  's.m.t.': 'SMT',
  htf: 'HTF',
  'h t f': 'HTF',
  'h.t.f.': 'HTF',
  ltf: 'LTF',
  'l t f': 'LTF',
  'l.t.f.': 'LTF',
  ath: 'ATH',
  'a t h': 'ATH',
  'a.t.h.': 'ATH',
  atl: 'ATL',
  'a t l': 'ATL',
  'a.t.l.': 'ATL',

  // Orders, risk & journal metrics
  'p. and l.': 'P&L',
  'p and l': 'P&L',
  'p & l': 'P&L',
  'p n l': 'P&L',
  pnl: 'P&L',
  'p y l': 'P&L',
  'pe y ele': 'P&L',
  'r to r': 'R:R',
  'r-to-r': 'R:R',
  'r and r': 'R:R',
  'r multiple': 'R-multiple',
  'r-multiple': 'R-multiple',
  'risk to reward': 'risk/reward',
  'risk reward': 'risk/reward',
  'riesgo beneficio': 'riesgo/beneficio',
  gtc: 'GTC',
  'g t c': 'GTC',
  ioc: 'IOC',
  'i o c': 'IOC',
  oco: 'OCO',
  'o c o': 'OCO',
  'b e': 'BE',
  'b.e.': 'BE',
  's l': 'SL',
  's.l.': 'SL',
  't p': 'TP',
  't.p.': 'TP',
  stoploss: 'stop loss',
  takeprofit: 'take profit',
  orderblock: 'order block',
  'draw down': 'drawdown',
  'pull back': 'pullback',
  'break even': 'breakeven',
  fomo: 'FOMO',
  'f o m o': 'FOMO',

  // Macro events & platforms
  fomc: 'FOMC',
  'f o m c': 'FOMC',
  cpi: 'CPI',
  'c p i': 'CPI',
  ppi: 'PPI',
  'p p i': 'PPI',
  nfp: 'NFP',
  'n f p': 'NFP',
  pce: 'PCE',
  'p c e': 'PCE',
  gdp: 'GDP',
  'g d p': 'GDP',
  ism: 'ISM',
  'i s m': 'ISM',
  jolts: 'JOLTS',
  'j o l t s': 'JOLTS',
  cme: 'CME',
  'c m e': 'CME',
  cboe: 'CBOE',
  'c b o e': 'CBOE',
  dtc: 'DTC',
  'd t c': 'DTC',
  'sierra charts': 'Sierra Chart',
  'sierra chart': 'Sierra Chart',
  'trading view': 'TradingView',
});

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

/**
 * Apply whole-word, case-insensitive replacements in a single pass (longest match first).
 * Replacement values are inserted verbatim (no `$` substitution) and are not re-matched.
 */
export function applySttReplacements(
  text: string,
  replacements: Readonly<Record<string, string>>,
): string {
  if (!text) return text;

  const lookup = new Map<string, string>();
  for (const [rawFrom, rawTo] of Object.entries(replacements)) {
    const from = rawFrom.trim().toLowerCase();
    const to = rawTo.trim();
    if (from && to) lookup.set(from, to);
  }
  if (lookup.size === 0) return text;

  const sortedKeys = [...lookup.keys()].sort((a, b) => b.length - a.length);
  const pattern = sortedKeys
    .map((key) => {
      const lead = isWordChar(key[0]) ? '\\b' : '';
      const trail = isWordChar(key[key.length - 1]) ? '\\b' : '';
      return `${lead}${escapeRegExp(key)}${trail}`;
    })
    .join('|');

  const regex = new RegExp(pattern, 'gi');
  return text.replace(regex, (match) => lookup.get(match.toLowerCase()) ?? match);
}

function unquote(s: string): string {
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  return trimmed;
}

/**
 * Parse a newline-separated `from = to` map (compatible with WinDictation's
 * TOML `[replacements]` lines, e.g. `"s p x" = "SPX"` or `s p x = SPX`).
 * Blank lines and `#` comments are ignored.
 */
export function parseSttReplacements(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '[replacements]') continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const from = unquote(trimmed.slice(0, eq)).trim().toLowerCase();
    const to = unquote(trimmed.slice(eq + 1)).trim();
    if (from && to) out[from] = to;
  }
  return out;
}

/** Format a replacement map as sorted `from = to` lines for the Settings textarea. */
export function formatSttReplacements(map: Readonly<Record<string, string>>): string {
  return Object.entries(map)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([from, to]) => `"${from.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" = "${to.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join('\n');
}
