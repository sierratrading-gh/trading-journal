import { zonedWallClockToUtcMs } from '@trading-journal/shared';

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * Parse currency, accounting-negative `(123.45)`, US `1,234.56`, and European `1.234,56` numbers.
 * Never invents a value on unparseable input.
 */
export function parseFlexibleNumber(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (!s) return null;

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Strip currency codes, symbols, spaces, and non-breaking spaces.
  s = s.replace(/[\s\u00A0$€£¥₹CHFUSD]+/gi, '');
  if (!s) return null;
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }

  // Determine decimal vs thousands separator when both `,` and `.` appear, or single `,`.
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European: 1.234,56
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 1,234.56
      s = s.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const after = s.length - lastComma - 1;
    // Treat single comma with 1–2 digits (or >3 digits like crypto) as decimal; 3 digits as thousands.
    if (after === 3 && s.indexOf(',') === lastComma && !s.startsWith('0,')) {
      s = s.replace(/,/g, '');
    } else {
      s = s.replace(',', '.');
    }
  }

  if (!/^\d*(?:\.\d+)?$/.test(s) || s === '' || s === '.') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

function toUtcIso(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  sec: number,
  frac: string,
  sourceTimezone: string,
): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) {
    return null;
  }
  const baseMs = zonedWallClockToUtcMs(y, mo, d, h, mi, sec, sourceTimezone);
  if (!Number.isFinite(baseMs)) return null;
  const ms = frac ? Number((frac + '000').slice(0, 3)) : 0;
  const iso = new Date(baseMs + ms).toISOString();
  if (frac.length <= 3) return iso;
  return iso.replace(/\.\d{3}Z$/, `.${(frac + '000000').slice(0, 6)}Z`);
}

/**
 * Parse broker statement timestamps across ISO-8601, IBKR Flex (`YYYYMMDD;HHmmss`),
 * IBKR Activity (`YYYY-MM-DD, HH:mm:ss`), MetaTrader (`YYYY.MM.DD HH:mm:ss`),
 * US (`MM/DD/YYYY HH:mm:ss [AM|PM]`), European (`DD.MM.YYYY HH:mm:ss`),
 * named-month dates (`Jan 5, 2026 09:30:00`), and epoch ms/s.
 *
 * Explicit offsets (`Z` or `±HH:MM`) are always respected; naive wall-clock timestamps
 * convert DST-safely using `sourceTimezone`.
 */
export function parseStatementTimestamp(raw: string | undefined | null, sourceTimezone: string): string | null {
  if (raw == null) return null;
  let s = raw.trim();
  if (!s) return null;

  // Epoch timestamps (10-digit seconds or 13-digit milliseconds)
  if (/^\d{13}$/.test(s)) {
    const ms = Number(s);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (/^\d{10}$/.test(s)) {
    const ms = Number(s) * 1000;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  // Strip trailing timezone abbreviations like "EST", "EDT", "UTC", "GMT" (handling UTC/GMT explicitly)
  if (/\s+(UTC|GMT)$/i.test(s)) {
    s = s.replace(/\s+(UTC|GMT)$/i, '').trim();
    sourceTimezone = 'UTC';
  } else {
    s = s.replace(/\s+(EST|EDT|CST|CDT|MST|MDT|PST|PDT|ET|CT|PT)$/i, '').trim();
  }

  // 1. Explicit ISO offset (…Z or ±HH[:]MM)
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?\s*([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const normalized = s.replace(/\s+/, 'T').replace(/\s+([zZ]|[+-])/, '$1');
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }

  // 2. IBKR Flex compact: YYYYMMDD;HHmmss or YYYYMMDD:HHmmss or YYYYMMDD
  let m = s.match(/^(\d{4})(\d{2})(\d{2})(?:[;:\sT](\d{2})(\d{2})(\d{2}))?$/);
  if (m) {
    const [, y, mo, d, h, mi, sec] = m;
    return toUtcIso(+y!, +mo!, +d!, h ? +h : 0, mi ? +mi : 0, sec ? +sec : 0, '', sourceTimezone);
  }

  // 3. ISO / IBKR Activity / MetaTrader: YYYY[-/.]MM[-/.]DD [, T]+ HH:mm[:ss][.frac] [AM|PM]
  m = s.match(
    /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?\s*([AaPp][Mm])?)?$/,
  );
  if (m) {
    const [, y, mo, d, hRaw, miRaw, secRaw, frac, ampm] = m;
    let h = hRaw ? +hRaw : 0;
    if (ampm) {
      const pm = ampm.toLowerCase() === 'pm';
      if (h === 12) h = pm ? 12 : 0;
      else if (pm) h += 12;
    }
    return toUtcIso(+y!, +mo!, +d!, h, miRaw ? +miRaw : 0, secRaw ? +secRaw : 0, frac ?? '', sourceTimezone);
  }

  // 4. US slash format: M/D/YYYY[ HH:mm[:ss][.frac] [AM|PM]]
  m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?\s*([AaPp][Mm])?)?$/,
  );
  if (m) {
    const [, mo, d, yRaw, hRaw, miRaw, secRaw, frac, ampm] = m;
    const y = yRaw!.length === 2 ? 2000 + +yRaw! : +yRaw!;
    let h = hRaw ? +hRaw : 0;
    if (ampm) {
      const pm = ampm.toLowerCase() === 'pm';
      if (h === 12) h = pm ? 12 : 0;
      else if (pm) h += 12;
    }
    return toUtcIso(y, +mo!, +d!, h, miRaw ? +miRaw : 0, secRaw ? +secRaw : 0, frac ?? '', sourceTimezone);
  }

  // 5. European dotted format: DD.MM.YYYY HH:mm[:ss]
  m = s.match(
    /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,6}))?)?$/,
  );
  if (m) {
    const [, d, mo, y, hRaw, miRaw, secRaw, frac] = m;
    return toUtcIso(+y!, +mo!, +d!, hRaw ? +hRaw : 0, miRaw ? +miRaw : 0, secRaw ? +secRaw : 0, frac ?? '', sourceTimezone);
  }

  // 6. Named month: "Jan 5, 2026 09:30:00" or "5 Jan 2026 09:30:00"
  m = s.match(
    /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/,
  );
  if (m) {
    const mo = MONTHS[m[1]!.toLowerCase()];
    if (mo) {
      let h = m[4] ? +m[4] : 0;
      if (m[7]) {
        const pm = m[7].toLowerCase() === 'pm';
        if (h === 12) h = pm ? 12 : 0;
        else if (pm) h += 12;
      }
      return toUtcIso(+m[3]!, mo, +m[2]!, h, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0, '', sourceTimezone);
    }
  }

  return null;
}
