import { describe, expect, it } from 'vitest';
import { summarize, type AnalyticsTradeInput, type GroupStat } from '../src/analytics';
import {
  CONFIDENCE_REMINDER_DELAY_MS,
  CONFIDENCE_UNRATED_KEY,
  confidenceCalibration,
  confidenceReminderDelayMs,
  spearman,
} from '../src/confidence';
import { DEFAULT_COCKPIT_SETTINGS, mergeCockpitSettings } from '../src/cockpit';

/** `n` trades each worth `pnl` — enough to give a group a known expectancy and count. */
const group = (key: string, n: number, pnl: number): GroupStat => {
  const trades: AnalyticsTradeInput[] = Array.from({ length: n }, (_, i) => ({
    pnl,
    grossPnl: pnl,
    qty: 1,
    commission: 0,
    fees: 0,
    durationSec: 60,
    closedAtSec: 1_700_000_000 + i,
    mfeUsd: null,
    maeUsd: null,
    mfeEfficiency: null,
    initialRiskUsd: null,
    riskSource: null,
  }));
  return { key, label: key, stats: summarize(trades) };
};

describe('spearman', () => {
  it('is +1 / −1 for perfectly monotone orderings', () => {
    expect(spearman([1, 2, 3], [10, 20, 30])).toBeCloseTo(1);
    expect(spearman([1, 2, 3], [30, 20, 10])).toBeCloseTo(-1);
  });
  it('is null when one side has no spread', () => {
    expect(spearman([1, 2, 3], [5, 5, 5])).toBeNull();
  });
});

describe('confidenceCalibration', () => {
  it('reads higher conviction → higher expectancy as calibrated, rows ordered 5→1 then unrated', () => {
    const c = confidenceCalibration([
      group('2', 12, -20),
      group(CONFIDENCE_UNRATED_KEY, 8, 5),
      group('5', 15, 40),
      group('3', 10, 5),
    ]);
    expect(c.rows.map((r) => r.level)).toEqual([5, 3, 2, null]);
    expect(c.verdict).toBe('calibrated');
    expect(c.rho).toBeCloseTo(1);
    expect(c.ratedCount).toBe(37);
    expect(c.totalCount).toBe(45);
    expect(c.ratedShare).toBeCloseTo(37 / 45);
  });

  it('flags inverted conviction', () => {
    const c = confidenceCalibration([group('1', 10, 30), group('3', 10, 0), group('5', 10, -30)]);
    expect(c.verdict).toBe('inverted');
  });

  it('reads no relationship as flat', () => {
    const c = confidenceCalibration([group('1', 10, 10), group('2', 10, -10), group('4', 10, 10), group('5', 10, -10)]);
    expect(c.verdict).toBe('flat');
  });

  it('needs three well-sampled rated levels; low-sample levels show but do not vote', () => {
    const c = confidenceCalibration([group('5', 20, 40), group('4', 9, 30), group('1', 15, -10)]);
    expect(c.rows.find((r) => r.level === 4)?.lowSample).toBe(true);
    expect(c.verdict).toBe('insufficient');
    expect(c.rho).toBeNull();
  });

  it('never lets the unrated bucket vote', () => {
    // Two rated levels + a big unrated bucket is still insufficient.
    const c = confidenceCalibration([group('5', 20, 40), group('1', 20, -10), group(CONFIDENCE_UNRATED_KEY, 100, 0)]);
    expect(c.verdict).toBe('insufficient');
  });

  it('handles an empty breakdown', () => {
    const c = confidenceCalibration([]);
    expect(c.rows).toEqual([]);
    expect(c.ratedShare).toBeNull();
    expect(c.verdict).toBe('insufficient');
  });
});

describe('confidenceReminderDelayMs', () => {
  const fill = '2026-12-15T14:30:00.000Z';
  const fillMs = Date.parse(fill);

  it('waits out the remainder of the window from the fill time', () => {
    expect(confidenceReminderDelayMs(fill, fillMs + 3_000)).toBe(CONFIDENCE_REMINDER_DELAY_MS - 3_000);
  });
  it('clamps to zero when the window already passed', () => {
    expect(confidenceReminderDelayMs(fill, fillMs + 60_000)).toBe(0);
  });
  it('falls back to the full delay without a usable fill time', () => {
    expect(confidenceReminderDelayMs(undefined, fillMs)).toBe(CONFIDENCE_REMINDER_DELAY_MS);
    expect(confidenceReminderDelayMs('garbage', fillMs)).toBe(CONFIDENCE_REMINDER_DELAY_MS);
  });
});

describe('confidenceReminderEnabled setting', () => {
  it('defaults on, and stays on for settings stored before the field existed', () => {
    expect(DEFAULT_COCKPIT_SETTINGS.confidenceReminderEnabled).toBe(true);
    expect(mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, { cooldownSec: 60 }).confidenceReminderEnabled).toBe(true);
  });
  it('honors an explicit off and ignores junk', () => {
    expect(mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, { confidenceReminderEnabled: false }).confidenceReminderEnabled).toBe(false);
    expect(mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, { confidenceReminderEnabled: 'nope' }).confidenceReminderEnabled).toBe(true);
  });
});
