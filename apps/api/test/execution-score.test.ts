import { describe, expect, it } from 'vitest';
import {
  computeExecutionScore,
  type ExecutionScoreAlert,
  type ExecutionScoreConfig,
  type ExecutionScoreInput,
  type ExecutionScoreTrade,
} from '../src/cockpit/execution-score';

/** A fully-inert config — every dimension off, so tests opt in explicitly. */
const OFF: ExecutionScoreConfig = {
  bias: null,
  maxTrades: null,
  cooldownActive: false,
  revengeEnabled: false,
  sizeEscalationEnabled: false,
  dailyStopActive: false,
};

function trade(id: string, over: Partial<ExecutionScoreTrade> = {}): ExecutionScoreTrade {
  return { id, direction: 'long', hasStop: false, stopWidened: false, violation: false, ...over };
}

function run(
  trades: ExecutionScoreTrade[],
  config: Partial<ExecutionScoreConfig> = {},
  alerts: ExecutionScoreAlert[] = [],
): ReturnType<typeof computeExecutionScore> {
  const input: ExecutionScoreInput = { trades, alerts, config: { ...OFF, ...config } };
  return computeExecutionScore(input);
}

const keys = (r: ReturnType<typeof computeExecutionScore>): string[] =>
  (r?.components ?? []).map((c) => c.key);
const scoreOf = (r: ReturnType<typeof computeExecutionScore>, key: string): number | undefined =>
  r?.components.find((c) => c.key === key)?.score;

describe('computeExecutionScore', () => {
  it('returns null when there are no trades', () => {
    expect(run([], { revengeEnabled: true })).toBeNull();
  });

  it('returns null when no dimension applies (bare session, every rule off, no stops/plan)', () => {
    expect(run([trade('a'), trade('b')])).toBeNull();
  });

  it('a clean session with rules on scores 100 / A', () => {
    const r = run([trade('a'), trade('b'), trade('c')], {
      cooldownActive: true,
      revengeEnabled: true,
      sizeEscalationEnabled: true,
    });
    expect(r?.score).toBe(100);
    expect(r?.grade).toBe('A');
    expect(keys(r)).toEqual(['cooldownRespect', 'revengeFree', 'sizeDiscipline']);
  });

  it('bias adherence = fraction of trades matching a directional bias', () => {
    const r = run([trade('a', { direction: 'long' }), trade('b', { direction: 'short' }), trade('c', { direction: 'long' })], {
      bias: 'long',
    });
    // 2 of 3 long → 67.
    expect(scoreOf(r, 'biasAdherence')).toBe(67);
  });

  it('a non-directional bias is not scored', () => {
    const r = run([trade('a')], { bias: null, revengeEnabled: true });
    expect(keys(r)).not.toContain('biasAdherence');
  });

  it('maxTrades: within the cap is 100, over the cap is a continuous penalty', () => {
    expect(scoreOf(run([trade('a'), trade('b')], { maxTrades: 5 }), 'maxTrades')).toBe(100);
    // cap 4, took 8 → 4/8 = 50.
    const eight = Array.from({ length: 8 }, (_, i) => trade(`t${i}`));
    expect(scoreOf(run(eight, { maxTrades: 4 }), 'maxTrades')).toBe(50);
  });

  it('tilt alerts deduct per distinct offending trade', () => {
    const trades = [trade('a'), trade('b'), trade('c'), trade('d')];
    const alerts: ExecutionScoreAlert[] = [
      { type: 'revenge', tradeId: 'b' },
      { type: 'revenge', tradeId: 'b' }, // same trade — counted once
      { type: 'cooldown_violation', tradeId: 'c' },
    ];
    const r = run(trades, { revengeEnabled: true, cooldownActive: true, sizeEscalationEnabled: true }, alerts);
    expect(scoreOf(r, 'revengeFree')).toBe(75); // 1 of 4 offended
    expect(scoreOf(r, 'cooldownRespect')).toBe(75);
    expect(scoreOf(r, 'sizeDiscipline')).toBe(100); // none
  });

  it('alerts on trades outside the session set are ignored', () => {
    const r = run([trade('a'), trade('b')], { revengeEnabled: true }, [{ type: 'revenge', tradeId: 'ghost' }]);
    expect(scoreOf(r, 'revengeFree')).toBe(100);
  });

  it('stopRespected is scored ONLY over trades that had a stop (absence is never a demerit)', () => {
    // 2 stops, 1 widened → 50; the 2 stopless trades are ignored, not counted as failures.
    const r = run(
      [
        trade('a', { hasStop: true, stopWidened: true }),
        trade('b', { hasStop: true, stopWidened: false }),
        trade('c'), // no stop
        trade('d'), // no stop
      ],
      {},
    );
    expect(scoreOf(r, 'stopRespected')).toBe(50);
  });

  it('stopRespected is absent entirely when no trade had a stop', () => {
    const r = run([trade('a'), trade('b')], { revengeEnabled: true });
    expect(keys(r)).not.toContain('stopRespected');
  });

  it('noViolations only applies when a daily stop was in force', () => {
    const trades = [trade('a', { violation: true }), trade('b'), trade('c'), trade('d')];
    expect(keys(run(trades, { revengeEnabled: true }))).not.toContain('noViolations');
    // 1 of 4 violated → 75.
    expect(scoreOf(run(trades, { dailyStopActive: true }), 'noViolations')).toBe(75);
  });

  it('the overall score is the weight-weighted mean (violations count double)', () => {
    // revengeFree 100 (w1.5), noViolations 0 (w2). mean = (1.5*100 + 2*0)/3.5 = 42.86 → 43 → F.
    const trades = [trade('a', { violation: true })];
    const r = run(trades, { revengeEnabled: true, dailyStopActive: true });
    expect(r?.score).toBe(43);
    expect(r?.grade).toBe('F');
  });

  it('components come back in canonical order regardless of which apply', () => {
    const r = run([trade('a', { hasStop: true })], {
      bias: 'long',
      maxTrades: 3,
      cooldownActive: true,
      revengeEnabled: true,
      sizeEscalationEnabled: true,
      dailyStopActive: true,
    });
    expect(keys(r)).toEqual([
      'biasAdherence',
      'maxTrades',
      'cooldownRespect',
      'revengeFree',
      'sizeDiscipline',
      'stopRespected',
      'noViolations',
    ]);
  });
});
