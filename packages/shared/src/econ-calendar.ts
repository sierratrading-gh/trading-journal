/**
 * Pure, dependency-free parsing + normalization for the FinancialJuice economic
 * calendar feed. Kept DB- and network-free so the tricky bits — the
 * two response envelopes, the inverted importance mapping, UTC interpretation of
 * `RealDate`, and stable dedup — are exhaustively unit-testable. The API service
 * owns the side-effectful parts (scraping the anonymous token, the HTTP GET, and
 * resolving the ET trading date from `realDateUtcMs` via `tradingDateInTz`).
 *
 * Feed shape (verified live): a logged-out GET of financialjuice.com/home embeds a
 * fresh anonymous `info` token; `FJService.asmx/GetCalendar?info="<token>"&TimeOffset=0`
 * returns ALL upcoming events (unfiltered — FinancialJuice filters client-side), each
 * with `CountryCode`, `ImpID` (1=High, 2=Medium, 3=Low — inverted from intuition),
 * `RealDate` (UTC wall-clock at TimeOffset=0), and Forecast/Previous/Actual/Revision.
 */

/** Countries we keep (the trader's filter): Canada, China, Euro zone, UK, Japan, US. */
export const ECON_CALENDAR_COUNTRIES = ['CA', 'CN', 'EU', 'GB', 'JP', 'US'] as const;
export type EconCountry = (typeof ECON_CALENDAR_COUNTRIES)[number];

/** Importances we keep. FinancialJuice `ImpID` is inverted: 1=high, 2=medium, 3=low (dropped). */
export const ECON_CALENDAR_IMPORTANCES = [1, 2] as const;
export type EconImportanceId = (typeof ECON_CALENDAR_IMPORTANCES)[number];
export type EconImportance = 'high' | 'medium';

/** ImpID → label. Verified against real releases (ECB/BoJ decisions, CPI YoY = 1; PMI detail = 2). */
export function econImportanceLabel(impId: number): EconImportance | null {
  if (impId === 1) return 'high';
  if (impId === 2) return 'medium';
  return null; // 3 = low, or anything unexpected
}

/** The raw FinancialJuice event fields we consume (the response has more we ignore). */
export interface RawEconEvent {
  ID?: string;
  Title?: string;
  RealDate?: string; // "YYYY-MM-DDTHH:MM:SS" — UTC wall-clock when fetched at TimeOffset=0
  Date?: string;
  Time?: string;
  CountryCode?: string;
  ImpID?: string | number;
  TypeID?: string | number;
  Forecast?: string;
  Previous?: string;
  Actual?: string;
  Revision?: string;
}

/** One filtered, normalized calendar event ready to persist. */
export interface EconEventParsed {
  /** Stable dedup key: the FinancialJuice GUID when present, else a composite. Token-independent. */
  dedupKey: string;
  /** FinancialJuice event id ("ID"), when present. */
  extId: string | null;
  /** Event instant as UTC epoch milliseconds (from `RealDate` read at TimeOffset=0). */
  realDateUtcMs: number;
  country: EconCountry;
  importanceId: EconImportanceId;
  importance: EconImportance;
  typeId: number;
  title: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  revision: string | null;
}

/**
 * Pull the anonymous `info` token out of the FinancialJuice homepage HTML. The page
 * embeds it as `var info = 'EAAAA…';`. Returns null if the page shape changed (the
 * caller treats that as a sync failure and keeps prior data).
 */
export function extractInfoToken(html: string): string | null {
  const m = /var\s+info\s*=\s*'([^']+)'/.exec(html);
  const token = m?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

/**
 * Build the GetCalendar request URL. The endpoint requires the token URL-encoded AND
 * wrapped in literal double-quotes (an empty/garbage token 500s). `timeOffset=0` makes
 * `RealDate` come back as UTC wall-clock, which we store verbatim.
 */
export function buildCalendarUrl(token: string, timeOffset = 0): string {
  const info = `%22${encodeURIComponent(token)}%22`;
  return `https://live.financialjuice.com/FJService.asmx/GetCalendar?info=${info}&TimeOffset=${timeOffset}`;
}

function unescapeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&'); // last: don't double-unescape
}

/**
 * Parse a GetCalendar response into raw events, handling both envelopes the endpoint
 * emits: JSON `{"d":"<json-string>"}` (when Content-Type is application/json) and the
 * ASP.NET `<string xmlns="…">…</string>` XML wrapper (its default). Throws on neither
 * shape matching, so the caller can fail the sync loudly rather than store nothing.
 */
export function parseCalendarResponse(raw: string): RawEconEvent[] {
  const trimmed = raw.trimStart();
  let jsonArrayText: string;
  if (trimmed.startsWith('{')) {
    const outer = JSON.parse(raw) as { d?: unknown };
    if (typeof outer.d !== 'string') throw new Error('econ calendar: JSON envelope missing string "d"');
    jsonArrayText = outer.d;
  } else {
    const m = /<string[^>]*>([\s\S]*)<\/string>/.exec(raw);
    if (!m) throw new Error('econ calendar: response is neither JSON nor <string> XML');
    jsonArrayText = unescapeXmlEntities(m[1]!);
  }
  const parsed = JSON.parse(jsonArrayText);
  if (!Array.isArray(parsed)) throw new Error('econ calendar: payload is not an array');
  return parsed as RawEconEvent[];
}

/** Parse "YYYY-MM-DDTHH:MM:SS" as a UTC instant (ms). Null on an unrecognized shape. */
function parseRealDateUtcMs(realDate: string | undefined): number | null {
  if (!realDate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(realDate);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

function cleanField(v: string | undefined): string | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  return t === '' || t === '-' ? null : t;
}

const ALLOWED_COUNTRIES = new Set<string>(ECON_CALENDAR_COUNTRIES);

export interface NormalizeOptions {
  /** Override the kept country set (defaults to the trader's list). */
  countries?: readonly string[];
  /** Override the kept importance ids (defaults to {1,2} — high + medium). */
  importances?: readonly number[];
}

/**
 * Filter raw events to the kept countries × importances and normalize each to
 * `EconEventParsed`. Events missing a parseable `RealDate` or importance are dropped.
 * De-duplicates within the batch on `dedupKey` (keeping the last occurrence, so a
 * later revision in the same payload wins). Output order follows first appearance.
 */
export function normalizeEconEvents(raw: RawEconEvent[], opts: NormalizeOptions = {}): EconEventParsed[] {
  const countries = opts.countries ? new Set(opts.countries) : ALLOWED_COUNTRIES;
  const importances = new Set(opts.importances ?? ECON_CALENDAR_IMPORTANCES);
  const byKey = new Map<string, EconEventParsed>();
  for (const ev of raw) {
    const country = (ev.CountryCode ?? '').trim();
    if (!countries.has(country)) continue;
    const impId = Number(ev.ImpID);
    if (!importances.has(impId)) continue;
    const importance = econImportanceLabel(impId);
    if (!importance) continue;
    const realDateUtcMs = parseRealDateUtcMs(ev.RealDate);
    if (realDateUtcMs === null) continue;
    const title = (ev.Title ?? '').trim();
    if (!title) continue;
    const extId = ev.ID && ev.ID.trim() ? ev.ID.trim() : null;
    const dedupKey = extId ?? `${ev.RealDate}|${country}|${title}`;
    byKey.set(dedupKey, {
      dedupKey,
      extId,
      realDateUtcMs,
      country: country as EconCountry,
      importanceId: impId as EconImportanceId,
      importance,
      typeId: Number(ev.TypeID) || 0,
      title,
      forecast: cleanField(ev.Forecast),
      previous: cleanField(ev.Previous),
      actual: cleanField(ev.Actual),
      revision: cleanField(ev.Revision),
    });
  }
  return [...byKey.values()];
}

export interface EconSanityResult {
  ok: boolean;
  reason: string | null;
}

/**
 * Guard a freshly-parsed batch before it overwrites stored data. Catches a silently
 * broken scrape (empty feed, or the ImpID mapping flipping under us) so the sync fails
 * closed and keeps the last good data instead of wiping the calendar.
 */
export function econSanityCheck(events: EconEventParsed[]): EconSanityResult {
  if (events.length === 0) return { ok: false, reason: 'empty feed' };
  if (!events.some((e) => e.importance === 'high')) {
    return { ok: false, reason: 'no high-importance events (importance mapping may have changed)' };
  }
  return { ok: true, reason: null };
}
