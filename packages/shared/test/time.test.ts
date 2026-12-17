import { describe, it, expect } from 'vitest';
import {
  tradingDateInTz,
  globexSessionDate,
  rthSessionBoundsUtc,
  fullGlobexSessionBoundsUtc,
  zonedWallClockToUtcMs,
  timeZoneOffsetMs,
  localPartsInTz,
  addDaysYmd,
  startOfWeekYmd,
} from '../src/time';

const ET = 'America/New_York';

describe('addDaysYmd', () => {
  it('adds and subtracts days', () => {
    expect(addDaysYmd('2026-06-03', 6)).toBe('2026-06-09');
    expect(addDaysYmd('2026-06-03', -7)).toBe('2026-05-27');
  });

  it('rolls over month and year boundaries', () => {
    expect(addDaysYmd('2026-05-31', 1)).toBe('2026-06-01');
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysYmd('2026-01-01', -1)).toBe('2025-12-31');
  });

  it('handles the leap-day boundary', () => {
    expect(addDaysYmd('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('startOfWeekYmd — Sunday start', () => {
  it('returns the Sunday on/before the date', () => {
    // 2026-06-03 is a Wednesday → week starts Sunday 2026-05-31.
    expect(startOfWeekYmd('2026-06-03')).toBe('2026-05-31');
  });

  it('is idempotent on a Sunday', () => {
    expect(startOfWeekYmd('2026-05-31')).toBe('2026-05-31');
  });

  it('a Saturday belongs to the week that began the prior Sunday', () => {
    // 2026-06-06 is a Saturday → same week as 2026-05-31.
    expect(startOfWeekYmd('2026-06-06')).toBe('2026-05-31');
  });
});

describe('tradingDateInTz', () => {
  it('maps a UTC instant to the ET calendar date', () => {
    // 2026-03-16T13:31:00Z = 09:31 ET → trading date 2026-03-16
    expect(tradingDateInTz(Date.parse('2026-03-16T13:31:00Z'), ET)).toBe('2026-03-16');
  });

  it('rolls back across midnight UTC that is still the previous ET day', () => {
    // 2026-03-17T02:00:00Z = 2026-03-16 22:00 ET → still 2026-03-16
    expect(tradingDateInTz(Date.parse('2026-03-17T02:00:00Z'), ET)).toBe('2026-03-16');
  });
});

describe('globexSessionDate', () => {
  it('keeps the calendar date for daytime / overnight fills (<18:00 ET)', () => {
    // 06:56 ET (the flagged pre-market trade) → same session day.
    expect(globexSessionDate(Date.parse('2026-05-18T10:56:00Z'), ET)).toBe('2026-05-18');
    // 02:00 ET overnight → same session day.
    expect(globexSessionDate(Date.parse('2026-05-18T06:00:00Z'), ET)).toBe('2026-05-18');
  });

  it('rolls a ≥18:00 ET evening fill to the next session day', () => {
    // 2026-05-18 18:30 ET = 22:30Z → session day 2026-05-19.
    expect(globexSessionDate(Date.parse('2026-05-18T22:30:00Z'), ET)).toBe('2026-05-19');
    // 2026-05-18 23:50 ET = 2026-05-19T03:50Z → session day 2026-05-19.
    expect(globexSessionDate(Date.parse('2026-05-19T03:50:00Z'), ET)).toBe('2026-05-19');
  });

  it('rolls across a month/year boundary', () => {
    // 2026-12-31 20:00 ET (EST) = 2027-01-01T01:00Z → session day 2027-01-01.
    expect(globexSessionDate(Date.parse('2027-01-01T01:00:00Z'), ET)).toBe('2027-01-01');
  });

  it('is DST-safe (summer EDT): the 18:00 boundary is in local wall time', () => {
    // 18:00 ET = 22:00Z in EDT → rolls; 17:59 ET = 21:59Z → no roll.
    expect(globexSessionDate(Date.parse('2026-07-15T22:00:00Z'), ET)).toBe('2026-07-16');
    expect(globexSessionDate(Date.parse('2026-07-15T21:59:00Z'), ET)).toBe('2026-07-15');
  });
});

describe('rthSessionBoundsUtc — DST safety', () => {
  it('winter (EST, UTC-5): 09:30 ET = 14:30 UTC, 16:00 ET = 21:00 UTC', () => {
    const b = rthSessionBoundsUtc('2026-01-15', ET, 0);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-01-15T14:30:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-01-15T21:00:00.000Z');
  });

  it('summer (EDT, UTC-4): 09:30 ET = 13:30 UTC, 16:00 ET = 20:00 UTC', () => {
    const b = rthSessionBoundsUtc('2026-07-15', ET, 0);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-07-15T13:30:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-07-15T20:00:00.000Z');
  });

  it('spring-forward day (2026-03-08): session is already EDT', () => {
    // DST begins 02:00 ET on 2026-03-08; the 09:30 open is EDT (UTC-4) → 13:30 UTC.
    const b = rthSessionBoundsUtc('2026-03-08', ET, 0);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-03-08T13:30:00.000Z');
  });

  it('applies the symmetric buffer in minutes', () => {
    const b = rthSessionBoundsUtc('2026-07-15', ET, 5);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-07-15T13:25:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-07-15T20:05:00.000Z');
  });
});

describe('fullGlobexSessionBoundsUtc — DST handling', () => {
  it('winter (EST, UTC-5): 18:00 prev day -> 23:00Z, 17:00 -> 22:00Z', () => {
    const b = fullGlobexSessionBoundsUtc('2026-01-15', ET, 5);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-01-14T22:55:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-01-15T22:05:00.000Z');
  });

  it('summer (EDT, UTC-4): 18:00 prev day -> 22:00Z, 17:00 -> 21:00Z', () => {
    const b = fullGlobexSessionBoundsUtc('2026-07-15', ET, 5);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-07-14T21:55:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-07-15T21:05:00.000Z');
  });

  it('spring-forward boundary (2026-03-09): Sunday open already EDT (UTC-4)', () => {
    // DST started 02:00 on Sunday 2026-03-08, so 18:00 Sunday is already EDT.
    const b = fullGlobexSessionBoundsUtc('2026-03-09', ET, 0);
    expect(new Date(b.fromMs).toISOString()).toBe('2026-03-08T22:00:00.000Z');
    expect(new Date(b.toMs).toISOString()).toBe('2026-03-09T21:00:00.000Z');
  });
});

describe('zonedWallClockToUtcMs', () => {
  it('round-trips a known winter instant', () => {
    const ms = zonedWallClockToUtcMs(2026, 1, 15, 9, 30, 0, ET);
    expect(new Date(ms).toISOString()).toBe('2026-01-15T14:30:00.000Z');
  });

  it('offset is -5h in winter and -4h in summer', () => {
    expect(timeZoneOffsetMs(Date.parse('2026-01-15T12:00:00Z'), ET)).toBe(-5 * 3600_000);
    expect(timeZoneOffsetMs(Date.parse('2026-07-15T12:00:00Z'), ET)).toBe(-4 * 3600_000);
  });
});

describe('localPartsInTz — DST + zone-correct weekday', () => {
  it('summer (EDT, UTC-4): 13:30Z is 09:30 local', () => {
    const p = localPartsInTz(Date.parse('2026-07-15T13:30:00Z'), ET);
    expect(p.hour).toBe(9);
    expect(p.minute).toBe(30);
    expect(p.ymd).toBe('2026-07-15');
  });

  it('winter (EST, UTC-5): the same 09:30 local hour comes from 14:30Z', () => {
    const p = localPartsInTz(Date.parse('2026-01-15T14:30:00Z'), ET);
    expect(p.hour).toBe(9);
    expect(p.ymd).toBe('2026-01-15');
    expect(p.weekday).toBe(4); // 2026-01-15 is a Thursday
  });

  it('weekday + date follow the zone, not UTC, across midnight', () => {
    // 2026-01-16T02:00Z = 2026-01-15 21:00 ET → still Thursday (4), not Friday (5).
    const p = localPartsInTz(Date.parse('2026-01-16T02:00:00Z'), ET);
    expect(p.ymd).toBe('2026-01-15');
    expect(p.hour).toBe(21);
    expect(p.weekday).toBe(4);
  });
});
