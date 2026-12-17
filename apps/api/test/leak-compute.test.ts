import { describe, expect, it } from 'vitest';
import {
  computeLeakCost,
  deriveLeakTransition,
  type LeakAlertRow,
  type LeakTransitionInput,
} from '../src/leaks/leak-compute';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const NOW = 1_760_000_000_000;

function alert(over: Partial<LeakAlertRow> = {}): LeakAlertRow {
  return { type: 'cooldown_violation', tradeId: 't1', createdAtMs: NOW, ...over };
}

describe('computeLeakCost', () => {
  it('sums realized P/L over DISTINCT offending trades (a trade counted once)', () => {
    const alerts = [
      alert({ tradeId: 'a', createdAtMs: NOW - 2000 }),
      alert({ tradeId: 'a', createdAtMs: NOW - 1000 }), // same trade, second alert
      alert({ tradeId: 'b', createdAtMs: NOW }),
    ];
    const pnl = new Map([
      ['a', -300],
      ['b', -120],
    ]);
    const r = computeLeakCost(alerts, pnl);
    expect(r.costUsd).toBe(-420); // a once + b, not a twice
    expect(r.occurrences).toBe(3); // three fires
    expect(r.lastOccurrenceMs).toBe(NOW);
  });

  it('session-level alerts (no trade) count as occurrences but add no cost', () => {
    const alerts = [alert({ tradeId: null }), alert({ tradeId: null })];
    const r = computeLeakCost(alerts, new Map());
    expect(r.costUsd).toBe(0);
    expect(r.occurrences).toBe(2);
  });

  it('is empty when there are no alerts', () => {
    expect(computeLeakCost([], new Map())).toEqual({ costUsd: 0, occurrences: 0, lastOccurrenceMs: null });
  });
});

describe('deriveLeakTransition', () => {
  const base: LeakTransitionInput = {
    status: 'fixed',
    type: 'revenge',
    correction: 'stand down for 5 min after a loss',
    correctionAtMs: NOW - 4 * WEEK,
    verifiedFixedAtMs: NOW - 2 * WEEK,
    cleanWeeksRequired: 2,
    hasAlertAfterVerified: false,
    hasAlertSinceCorrection: false,
    nowMs: NOW,
  };

  it('reopens a fixed leak that fired again after being verified', () => {
    expect(deriveLeakTransition({ ...base, hasAlertAfterVerified: true })).toBe('reopen');
  });

  it('does not reopen a fixed leak with no recurrence', () => {
    expect(deriveLeakTransition(base)).toBeNull();
  });

  it('verifies a correcting leak after N clean weeks', () => {
    expect(
      deriveLeakTransition({ ...base, status: 'correcting', correctionAtMs: NOW - 3 * WEEK }),
    ).toBe('verify');
  });

  it('does not verify before N clean weeks have elapsed', () => {
    expect(
      deriveLeakTransition({ ...base, status: 'correcting', correctionAtMs: NOW - 1 * WEEK }),
    ).toBeNull();
  });

  it('does not verify when the pattern recurred during the correction window', () => {
    expect(
      deriveLeakTransition({
        ...base,
        status: 'correcting',
        correctionAtMs: NOW - 3 * WEEK,
        hasAlertSinceCorrection: true,
      }),
    ).toBeNull();
  });

  it('never auto-transitions a manual leak (no type)', () => {
    expect(deriveLeakTransition({ ...base, type: null, hasAlertAfterVerified: true })).toBeNull();
  });
});
