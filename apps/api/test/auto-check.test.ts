import { describe, expect, it } from 'vitest';
import type { CockpitAlertType } from '@trading-journal/shared';
import { deriveAutoCheck, type AutoCheckSignals } from '../src/playbooks/auto-check';

function signals(over: Partial<AutoCheckSignals> = {}): AutoCheckSignals {
  return { hasStop: false, stopWidened: false, alertTypes: new Set<CockpitAlertType>(), ...over };
}

describe('deriveAutoCheck', () => {
  describe('stop_respected', () => {
    it('is na when no stop existed (mental stops are a style, never a demerit)', () => {
      expect(deriveAutoCheck('stop_respected', signals({ hasStop: false, stopWidened: true }))).toBe('na');
    });

    it('is followed when a stop existed and was not widened', () => {
      expect(deriveAutoCheck('stop_respected', signals({ hasStop: true, stopWidened: false }))).toBe('followed');
    });

    it('is broken when the stop was widened', () => {
      expect(deriveAutoCheck('stop_respected', signals({ hasStop: true, stopWidened: true }))).toBe('broken');
    });
  });

  describe('alert-based keys', () => {
    const cases: Array<[Parameters<typeof deriveAutoCheck>[0], CockpitAlertType]> = [
      ['no_revenge', 'revenge'],
      ['cooldown_respected', 'cooldown_violation'],
      ['no_size_escalation', 'size_escalation'],
      ['no_violation', 'daily_stop'],
    ];

    for (const [key, alert] of cases) {
      it(`${key} is followed with no matching alert`, () => {
        expect(deriveAutoCheck(key, signals())).toBe('followed');
      });
      it(`${key} is broken when ${alert} flagged the trade`, () => {
        expect(deriveAutoCheck(key, signals({ alertTypes: new Set([alert]) }))).toBe('broken');
      });
      it(`${key} ignores unrelated alerts`, () => {
        expect(deriveAutoCheck(key, signals({ alertTypes: new Set(['approaching_stop']) }))).toBe('followed');
      });
    }
  });

  it('within_session is reserved → na until a session window is configured', () => {
    expect(deriveAutoCheck('within_session', signals({ hasStop: true }))).toBe('na');
  });
});
