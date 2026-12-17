import { describe, it, expect } from 'vitest';
import {
  extractInfoToken,
  buildCalendarUrl,
  parseCalendarResponse,
  normalizeEconEvents,
  econImportanceLabel,
  econSanityCheck,
  type RawEconEvent,
} from '../src/econ-calendar';

/** A raw FinancialJuice event with sane defaults; override what a case cares about. */
function raw(over: Partial<RawEconEvent> = {}): RawEconEvent {
  return {
    ID: 'guid-1',
    Title: 'US Initial Jobless Claims',
    RealDate: '2026-07-23T12:30:00',
    CountryCode: 'US',
    ImpID: '1',
    TypeID: '1',
    Forecast: '210.5k',
    Previous: '208k',
    Actual: '-',
    Revision: '',
    ...over,
  };
}

describe('extractInfoToken', () => {
  it('pulls the anonymous token out of the homepage bootstrap', () => {
    const html = "…var replayInterval= 10;var mode= '';var info = 'EAAAABOfBpwzeuqug8e7';var x=1;";
    expect(extractInfoToken(html)).toBe('EAAAABOfBpwzeuqug8e7');
  });
  it('returns null when the page shape changed', () => {
    expect(extractInfoToken('<html>no token here</html>')).toBeNull();
    expect(extractInfoToken("var info = '';")).toBeNull();
  });
});

describe('buildCalendarUrl', () => {
  it('url-encodes and double-quote-wraps the token, default TimeOffset=0 (UTC)', () => {
    const url = buildCalendarUrl('AB/C+D=');
    expect(url).toBe(
      'https://live.financialjuice.com/FJService.asmx/GetCalendar?info=%22AB%2FC%2BD%3D%22&TimeOffset=0',
    );
  });
  it('honors a custom TimeOffset', () => {
    expect(buildCalendarUrl('X', -4)).toContain('&TimeOffset=-4');
  });
});

describe('econImportanceLabel', () => {
  it('maps the inverted ImpID scale (1=high, 2=medium, 3=low→null)', () => {
    expect(econImportanceLabel(1)).toBe('high');
    expect(econImportanceLabel(2)).toBe('medium');
    expect(econImportanceLabel(3)).toBeNull();
    expect(econImportanceLabel(0)).toBeNull();
  });
});

describe('parseCalendarResponse', () => {
  const arr = JSON.stringify([{ ID: 'a', Title: 'x', CountryCode: 'US', ImpID: '1', RealDate: '2026-07-23T12:30:00' }]);

  it('parses the JSON {"d":"…"} envelope', () => {
    const events = parseCalendarResponse(JSON.stringify({ d: arr }));
    expect(events).toHaveLength(1);
    expect(events[0]!.ID).toBe('a');
  });

  it('parses the ASP.NET <string> XML envelope and unescapes entities', () => {
    const xmlInner = JSON.stringify([{ ID: 'b', Title: 'S&P PMI', CountryCode: 'US', ImpID: '2', RealDate: '2026-07-24T13:45:00' }])
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const body = `<?xml version="1.0" encoding="utf-8"?>\n<string xmlns="http://tempuri.org/">${xmlInner}</string>`;
    const events = parseCalendarResponse(body);
    expect(events[0]!.Title).toBe('S&P PMI');
  });

  it('throws on an unrecognized envelope', () => {
    expect(() => parseCalendarResponse('total garbage')).toThrow();
  });
});

describe('normalizeEconEvents', () => {
  it('interprets RealDate (TimeOffset=0) as a UTC instant', () => {
    const [e] = normalizeEconEvents([raw({ RealDate: '2026-07-23T12:30:00' })]);
    expect(new Date(e!.realDateUtcMs).toISOString()).toBe('2026-07-23T12:30:00.000Z');
  });

  it('keeps only the trader country set', () => {
    const events = normalizeEconEvents([
      raw({ ID: '1', CountryCode: 'US' }),
      raw({ ID: '2', CountryCode: 'EU' }),
      raw({ ID: '3', CountryCode: 'AU' }), // dropped
      raw({ ID: '4', CountryCode: 'SE' }), // dropped
      raw({ ID: '5', CountryCode: 'CN' }),
    ]);
    expect(events.map((e) => e.country).sort()).toEqual(['CN', 'EU', 'US']);
  });

  it('drops low importance (ImpID 3) and maps the rest', () => {
    const events = normalizeEconEvents([
      raw({ ID: '1', ImpID: '1' }),
      raw({ ID: '2', ImpID: '2' }),
      raw({ ID: '3', ImpID: '3' }), // dropped
    ]);
    expect(events.map((e) => e.importance)).toEqual(['high', 'medium']);
  });

  it('normalizes "-" and "" fields to null', () => {
    const [e] = normalizeEconEvents([raw({ Actual: '-', Revision: '', Forecast: '210.5k' })]);
    expect(e!.actual).toBeNull();
    expect(e!.revision).toBeNull();
    expect(e!.forecast).toBe('210.5k');
  });

  it('dedups within a batch on the FJ id, last revision wins', () => {
    const events = normalizeEconEvents([
      raw({ ID: 'dup', Actual: '-' }),
      raw({ ID: 'dup', Actual: '209k' }), // a later revision in the same payload
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]!.actual).toBe('209k');
  });

  it('falls back to a composite dedup key when the FJ id is missing', () => {
    const [e] = normalizeEconEvents([raw({ ID: '', RealDate: '2026-07-23T12:30:00', CountryCode: 'US', Title: 'X' })]);
    expect(e!.extId).toBeNull();
    expect(e!.dedupKey).toBe('2026-07-23T12:30:00|US|X');
  });

  it('skips events with an unparseable RealDate or empty title', () => {
    const events = normalizeEconEvents([
      raw({ ID: '1', RealDate: undefined }),
      raw({ ID: '2', Title: '   ' }),
      raw({ ID: '3' }),
    ]);
    expect(events.map((e) => e.extId)).toEqual(['3']);
  });
});

describe('econSanityCheck', () => {
  it('rejects an empty feed', () => {
    expect(econSanityCheck([]).ok).toBe(false);
  });
  it('rejects a feed with no high-importance events (mapping likely broke)', () => {
    const medOnly = normalizeEconEvents([raw({ ImpID: '2' })]);
    expect(econSanityCheck(medOnly).ok).toBe(false);
  });
  it('passes a healthy feed', () => {
    const ok = normalizeEconEvents([raw({ ID: '1', ImpID: '1' }), raw({ ID: '2', ImpID: '2' })]);
    expect(econSanityCheck(ok).ok).toBe(true);
  });
});
