import { describe, expect, it } from 'vitest';
import { detectException, type ExceptionInput, type ExceptionToday } from '../src/cockpit/exceptions';
import type { CockpitAlertType } from '@trading-journal/shared';

function today(over: Partial<ExceptionToday> = {}): ExceptionToday {
  return { lossCount: 0, tradeCount: 0, maxTrades: null, firedTypes: new Set(), ...over };
}

function run(
  t: ExceptionToday,
  firedDays: Partial<Record<CockpitAlertType, number>> = {},
  minFiredDays = 3,
): CockpitAlertType | null {
  const firedDaysByType = new Map(Object.entries(firedDays) as [CockpitAlertType, number][]);
  const input: ExceptionInput = { today: t, firedDaysByType, minFiredDays };
  return detectException(input);
}

describe('detectException', () => {
  it('flags a frequent pattern whose condition was met but did not fire today', () => {
    // revenge fired on 4 recent days (frequent); today had a loss + kept trading, no revenge.
    expect(run(today({ lossCount: 1, tradeCount: 3 }), { revenge: 4 })).toBe('revenge');
  });

  it('does not flag a pattern that is not historically frequent', () => {
    expect(run(today({ lossCount: 1, tradeCount: 3 }), { revenge: 2 })).toBeNull();
  });

  it('does not flag when the condition was absent today (no loss)', () => {
    expect(run(today({ lossCount: 0, tradeCount: 3 }), { revenge: 5 })).toBeNull();
  });

  it('does not flag a pattern that DID fire today', () => {
    expect(
      run(today({ lossCount: 2, tradeCount: 4, firedTypes: new Set(['revenge']) }), { revenge: 5 }),
    ).toBeNull();
  });

  it('returns null when there were no trades today', () => {
    expect(run(today({ lossCount: 0, tradeCount: 0 }), { revenge: 5 })).toBeNull();
  });

  it('respects the priority order (revenge before cooldown)', () => {
    // Both frequent + conditions met; revenge is checked first.
    const t = today({ lossCount: 2, tradeCount: 4 });
    expect(run(t, { revenge: 4, cooldown_violation: 4 })).toBe('revenge');
    // Without revenge frequency, cooldown wins.
    expect(run(t, { cooldown_violation: 4 })).toBe('cooldown_violation');
  });

  it('overtrading: approached the cap but stayed under', () => {
    expect(run(today({ tradeCount: 5, maxTrades: 6 }), { overtrading: 3 })).toBe('overtrading');
    // Over the cap ⇒ not an exception (they overtraded).
    expect(run(today({ tradeCount: 7, maxTrades: 6 }), { overtrading: 3 })).toBeNull();
  });
});
