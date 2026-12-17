import { describe, expect, it } from 'vitest';
import type { CockpitAlertSeverity, CockpitAlertType } from '@trading-journal/shared';
import {
  evaluateTiltRules,
  loudestAlertType,
  resolveActiveCooldown,
  type CooldownInput,
  type TiltConfig,
  type TiltTrade,
} from '../src/cockpit/tilt-engine';

const CONFIG: TiltConfig = {
  cooldownSec: 120,
  cooldownMinTrades: 0,
  cooldownResetBreakMin: 0,
  revengeEnabled: true,
  revengeWindowSec: 120,
  revengeScratchTicks: 0,
  revengeMinLossUsd: 0,
  sizeEscalationEnabled: true,
  sizeEscalationPct: 50,
  consecutiveLossesEnabled: true,
  maxConsecutiveLosses: 3,
  dailyStopEnabled: true,
  approachingStopPct: 80,
  overtradingEnabled: true,
};

const MIN = 60_000;
let t0 = 1_700_000_000_000;

/** Build a closed trade at a relative minute with a P/L and size. */
function closed(
  openMin: number,
  closeMin: number,
  pnl: number,
  qty = 1,
  /** Scratch-band inputs: ticks/contract the trade made, and the instrument's own band. */
  ticks?: { pnlTicksPerContract?: number | null; scratchTicks?: number | null },
): TiltTrade {
  return {
    id: `c${openMin}-${closeMin}`,
    openedAtMs: t0 + openMin * MIN,
    closedAtMs: t0 + closeMin * MIN,
    status: 'closed',
    qty,
    realizedPnl: pnl,
    ...ticks,
  };
}

function run(
  trades: TiltTrade[],
  opts: {
    stop?: number | null;
    maxTrades?: number | null;
    config?: Partial<TiltConfig>;
    manualWindow?: { startMs: number; endMs: number } | null;
  } = {},
) {
  return evaluateTiltRules({
    account: 'ACC1',
    trades,
    config: { ...CONFIG, ...opts.config },
    dailyMaxLossUsd: opts.stop ?? null,
    maxTrades: opts.maxTrades ?? null,
    manualWindow: opts.manualWindow ?? null,
  });
}

const typesOf = (alerts: ReturnType<typeof run>) => alerts.map((a) => a.type).sort();

describe('tilt engine', () => {
  it('fires daily_stop (critical) when realized loss reaches the stop', () => {
    const alerts = run([closed(0, 1, -300), closed(2, 3, -250)], { stop: 500 });
    const stop = alerts.find((a) => a.type === 'daily_stop');
    expect(stop).toBeTruthy();
    expect(stop?.severity).toBe('critical');
    expect(alerts.some((a) => a.type === 'approaching_stop')).toBe(false); // not both
  });

  it('fires approaching_stop (warning) below the stop but past the threshold', () => {
    const alerts = run([closed(0, 1, -450)], { stop: 500 }); // 90% of 500, ≥80%
    expect(alerts.some((a) => a.type === 'approaching_stop')).toBe(true);
    expect(alerts.some((a) => a.type === 'daily_stop')).toBe(false);
  });

  it('does not flag the stop when none is configured', () => {
    const alerts = run([closed(0, 1, -9999)], { stop: null });
    expect(alerts.some((a) => a.type === 'daily_stop' || a.type === 'approaching_stop')).toBe(false);
  });

  it('fires consecutive_losses on a trailing losing streak', () => {
    const alerts = run([closed(0, 1, -10), closed(2, 3, -10), closed(4, 5, -10)]);
    expect(alerts.some((a) => a.type === 'consecutive_losses')).toBe(true);
  });

  it('resets the streak after a win', () => {
    const alerts = run([closed(0, 1, -10), closed(2, 3, -10), closed(4, 5, 20), closed(6, 7, -10)]);
    expect(alerts.some((a) => a.type === 'consecutive_losses')).toBe(false);
  });

  it('flags revenge re-entry within the window after a loss, dedup-keyed per trade', () => {
    // loss closes at min 1; next trade opens at min 2 (60s later) → within 120s revenge window.
    const trades = [closed(0, 1, -50), closed(2, 5, 30)];
    const alerts = run(trades);
    const revenge = alerts.find((a) => a.type === 'revenge');
    expect(revenge).toBeTruthy();
    expect(revenge?.tradeId).toBe(trades[1]!.id);
    expect(revenge?.dedupKey).toBe(`revenge:${trades[1]!.id}`);
    // revenge suppresses the generic cooldown alert for the same entry
    expect(alerts.some((a) => a.type === 'cooldown_violation' && a.tradeId === trades[1]!.id)).toBe(false);
  });

  describe('scratch closes do not trigger revenge', () => {
    // -1 tick on a 1-lot: a scratch that cost commission, not a loss to avenge.
    const scratch = (band: number | null) =>
      closed(0, 1, -6, 1, { pnlTicksPerContract: -1, scratchTicks: band });

    it('suppresses revenge when the prior close is inside the instrument band', () => {
      const alerts = run([scratch(2), closed(2, 5, 30)]);
      expect(alerts.some((a) => a.type === 'revenge')).toBe(false);
      // The generic "too soon after any close" guard still applies — only revenge is scratch-aware.
      expect(alerts.some((a) => a.type === 'cooldown_violation')).toBe(true);
    });

    it('still flags revenge when the loss is outside the band', () => {
      // NQ-style 8-tick band; this one lost 20 ticks.
      const loss = closed(0, 1, -100, 1, { pnlTicksPerContract: -20, scratchTicks: 8 });
      expect(run([loss, closed(2, 5, 30)]).some((a) => a.type === 'revenge')).toBe(true);
    });

    it('falls back to the config band when the instrument sets none', () => {
      const trades = [scratch(null), closed(2, 5, 30)];
      expect(run(trades, { config: { revengeScratchTicks: 2 } }).some((a) => a.type === 'revenge')).toBe(false);
      expect(run(trades, { config: { revengeScratchTicks: 0 } }).some((a) => a.type === 'revenge')).toBe(true);
    });

    it('lets a per-instrument 0 opt out of the global band', () => {
      const trades = [scratch(0), closed(2, 5, 30)];
      expect(run(trades, { config: { revengeScratchTicks: 8 } }).some((a) => a.type === 'revenge')).toBe(true);
    });

    it('suppresses revenge for a loss under the money floor, ticks unknown', () => {
      const nick = closed(0, 1, -12, 1, { pnlTicksPerContract: null });
      expect(run([nick, closed(2, 5, 30)], { config: { revengeMinLossUsd: 25 } }).some((a) => a.type === 'revenge')).toBe(
        false,
      );
      expect(run([nick, closed(2, 5, 30)], { config: { revengeMinLossUsd: 10 } }).some((a) => a.type === 'revenge')).toBe(
        true,
      );
    });

    it('still flags size_escalation after a scratch (only revenge is scratch-aware)', () => {
      const trades = [
        closed(0, 1, -6, 2, { pnlTicksPerContract: -1, scratchTicks: 2 }),
        closed(2, 5, 10, 4), // +100% size, 60s later — inside the cooldown window
      ];
      expect(run(trades).some((a) => a.type === 'size_escalation')).toBe(true);
    });

    it('compares the band per contract, not per trade', () => {
      // A 10-lot scratched for 1 tick each: 10 tick-contracts total, still 1 tick of pain.
      const trades = [closed(0, 1, -60, 10, { pnlTicksPerContract: -1, scratchTicks: 2 }), closed(2, 5, 30)];
      expect(run(trades).some((a) => a.type === 'revenge')).toBe(false);
    });
  });

  it('flags cooldown_violation (not revenge) when the prior close was a win', () => {
    const trades = [closed(0, 1, 40), closed(2, 5, 10)]; // 60s gap after a WIN
    const alerts = run(trades);
    expect(alerts.some((a) => a.type === 'cooldown_violation')).toBe(true);
    expect(alerts.some((a) => a.type === 'revenge')).toBe(false);
  });

  it('flags size_escalation when sizing up after a loss', () => {
    const trades = [closed(0, 1, -50, 2), closed(2, 5, 10, 4)]; // 2 → 4 contracts (+100%) 60s after a loss
    const alerts = run(trades);
    const esc = alerts.find((a) => a.type === 'size_escalation');
    expect(esc).toBeTruthy();
    expect(esc?.tradeId).toBe(trades[1]!.id);
  });

  it('does not flag size_escalation once the cooldown has elapsed since the loss', () => {
    const trades = [closed(0, 1, -50, 2), closed(10, 12, 10, 4)]; // same +100%, but 9 min later
    expect(run(trades).some((a) => a.type === 'size_escalation')).toBe(false);
  });

  it('flags size_escalation regardless of the gap when no cooldown is configured', () => {
    const trades = [closed(0, 1, -50, 2), closed(10, 12, 10, 4)];
    expect(run(trades, { config: { cooldownSec: 0 } }).some((a) => a.type === 'size_escalation')).toBe(true);
  });

  it('flags overtrading past the day-plan cap', () => {
    const trades = [closed(0, 1, 5), closed(2, 3, 5), closed(4, 5, 5)];
    expect(run(trades, { maxTrades: 2 }).some((a) => a.type === 'overtrading')).toBe(true);
    expect(run(trades, { maxTrades: 5 }).some((a) => a.type === 'overtrading')).toBe(false);
  });

  it('respects disabled rules', () => {
    const trades = [closed(0, 1, -10), closed(2, 3, -10), closed(4, 5, -10)];
    const alerts = run(trades, {
      stop: 100,
      config: { dailyStopEnabled: false, consecutiveLossesEnabled: false, revengeEnabled: false },
    });
    expect(typesOf(alerts)).not.toContain('daily_stop');
    expect(typesOf(alerts)).not.toContain('consecutive_losses');
  });

  it('suppresses cooldown_violation until the warm-up trade count is reached', () => {
    // Two wins, the 2nd re-entered 60s later: normally a cooldown violation, but with a
    // 2-trade warm-up only 1 trade has closed before that entry, so the gate stays shut.
    const early = run([closed(0, 1, 40), closed(2, 5, 10)], { config: { cooldownMinTrades: 2 } });
    expect(early.some((a) => a.type === 'cooldown_violation')).toBe(false);

    // A third quick re-entry now has 2 prior closes → the gate opens and it fires.
    const trades = [closed(0, 1, 40), closed(2, 3, 40), closed(4, 7, 10)];
    const warmed = run(trades, { config: { cooldownMinTrades: 2 } });
    const cd = warmed.find((a) => a.type === 'cooldown_violation');
    expect(cd?.tradeId).toBe(trades[2]!.id);
  });

  it('resets the warm-up trade count after a trading break', () => {
    const cfg = { cooldownMinTrades: 2, cooldownResetBreakMin: 30 };
    // Two trades, a 37-min break, then a quick re-entry: only 1 trade in the NEW set, so the
    // 2-trade warm-up isn't met and the cooldown stays suppressed.
    const afterBreak = run([closed(0, 1, 40), closed(2, 3, 40), closed(40, 41, 40), closed(42, 45, 10)], {
      config: cfg,
    });
    expect(afterBreak.some((a) => a.type === 'cooldown_violation')).toBe(false);

    // One more trade into the new set warms it back up → the next quick re-entry fires.
    const trades = [closed(0, 1, 40), closed(40, 41, 40), closed(42, 43, 40), closed(44, 47, 10)];
    const warmed = run(trades, { config: cfg });
    expect(warmed.find((a) => a.type === 'cooldown_violation')?.tradeId).toBe(trades[3]!.id);

    // Without the break-reset, the same break is ignored — the cumulative count crosses 2 → fires.
    const cumulative = run([closed(0, 1, 40), closed(2, 3, 40), closed(40, 41, 40), closed(42, 45, 10)], {
      config: { cooldownMinTrades: 2, cooldownResetBreakMin: 0 },
    });
    expect(cumulative.some((a) => a.type === 'cooldown_violation')).toBe(true);
  });

  describe('manual cooldown window', () => {
    // A window covering minutes 10..20 of the session clock.
    const window = { startMs: t0 + 10 * MIN, endMs: t0 + 20 * MIN };

    it('flags an entry inside the window — even the first trade of the session', () => {
      const trades = [closed(12, 14, 25)]; // no prior close at all
      const alerts = run(trades, { manualWindow: window });
      const cd = alerts.find((a) => a.type === 'cooldown_violation');
      expect(cd).toBeTruthy();
      expect(cd?.tradeId).toBe(trades[0]!.id);
      expect(cd?.dedupKey).toBe(`cooldown_violation:${trades[0]!.id}`);
      expect(cd?.message.code).toBe('cockpit.alert.manualCooldown');
    });

    it('ignores entries outside the window', () => {
      const alerts = run([closed(2, 4, 25), closed(25, 27, 25)], { manualWindow: window });
      expect(alerts.some((a) => a.type === 'cooldown_violation')).toBe(false);
    });

    it('ignores the warm-up gate — an explicit timer always flags', () => {
      const alerts = run([closed(12, 14, 25)], { manualWindow: window, config: { cooldownMinTrades: 5 } });
      expect(alerts.some((a) => a.type === 'cooldown_violation')).toBe(true);
    });

    it('emits a single cooldown alert when the automatic rule would also fire', () => {
      // First trade ENTERS before the window (min 8) so only the re-entry is in scope:
      // it opens at min 12 — 60s after the close (inside the automatic 120s cooldown)
      // AND inside the manual window — one alert, the manual one (shared dedup key).
      const trades = [closed(8, 11, 40), closed(12, 15, 10)];
      const alerts = run(trades, { manualWindow: window });
      const cds = alerts.filter((a) => a.type === 'cooldown_violation');
      expect(cds).toHaveLength(1);
      expect(cds[0]!.message.code).toBe('cockpit.alert.manualCooldown');
    });
  });

  describe('triggeredAtMs (when the tripping activity happened)', () => {
    it('stamps entry rules with the offending entry time', () => {
      const trades = [closed(0, 1, -50), closed(2, 5, 30)];
      const revenge = run(trades).find((a) => a.type === 'revenge');
      expect(revenge?.triggeredAtMs).toBe(t0 + 2 * MIN);
    });

    it('stamps daily_stop with the close that crossed the stop, not the latest close', () => {
      const alerts = run([closed(0, 1, -300), closed(2, 3, -250), closed(30, 40, 10)], { stop: 500 });
      expect(alerts.find((a) => a.type === 'daily_stop')?.triggeredAtMs).toBe(t0 + 3 * MIN);
    });

    it('stamps approaching_stop with the crossing close', () => {
      const alerts = run([closed(0, 1, -450), closed(10, 11, 5)], { stop: 500 });
      expect(alerts.find((a) => a.type === 'approaching_stop')?.triggeredAtMs).toBe(t0 + 1 * MIN);
    });

    it('stamps consecutive_losses with the loss that hit the limit', () => {
      const alerts = run([closed(0, 1, -10), closed(2, 3, -10), closed(4, 5, -10), closed(20, 21, -10)]);
      expect(alerts.find((a) => a.type === 'consecutive_losses')?.triggeredAtMs).toBe(t0 + 5 * MIN);
    });

    it('stamps overtrading with the entry that went past the plan', () => {
      const alerts = run([closed(0, 1, 5), closed(10, 11, 5), closed(20, 21, 5), closed(30, 31, 5)], { maxTrades: 2 });
      expect(alerts.find((a) => a.type === 'overtrading')?.triggeredAtMs).toBe(t0 + 20 * MIN);
    });
  });
});

describe('resolveActiveCooldown', () => {
  const NOW = t0 + 100 * MIN;

  function resolve(over: Partial<CooldownInput> = {}) {
    return resolveActiveCooldown({
      nowMs: NOW,
      manualEndsAtMs: null,
      closedTrades: [],
      cooldownSec: 120,
      cooldownMinTrades: 0,
      cooldownResetBreakMin: 0,
      ...over,
    });
  }

  /** A closed trade at absolute minutes relative to t0. */
  const trade = (openMin: number, closeMin: number) => ({
    openedAtMs: t0 + openMin * MIN,
    closedAtMs: t0 + closeMin * MIN,
  });

  it('returns null with no manual timer and no closed trades', () => {
    expect(resolve()).toBeNull();
  });

  // The regression this whole field exists for: the automatic post-close window used
  // to live only in the browser, so the enforcer study saw no cooldown and never
  // locked SierraChart while the Cockpit clock was visibly counting down.
  it('reports the AUTOMATIC post-close window while it is still running', () => {
    const cd = resolve({ closedTrades: [trade(98, 99)] }); // closed 1min ago, 120s cooldown
    expect(cd).toEqual({ endsAtMs: t0 + 99 * MIN + 120_000, source: 'auto' });
  });

  it('returns null once the automatic window has elapsed', () => {
    expect(resolve({ closedTrades: [trade(90, 95)] })).toBeNull();
  });

  it('returns null when the automatic cooldown is disabled (cooldownSec 0)', () => {
    expect(resolve({ closedTrades: [trade(98, 99)], cooldownSec: 0 })).toBeNull();
  });

  it('takes the LAST close, whatever order the trades arrive in', () => {
    const cd = resolve({ closedTrades: [trade(98, 99), trade(80, 85)] });
    expect(cd?.endsAtMs).toBe(t0 + 99 * MIN + 120_000);
  });

  it('honours the warm-up gate — under the trade count there is no cooldown', () => {
    expect(resolve({ closedTrades: [trade(98, 99)], cooldownMinTrades: 3 })).toBeNull();
    const cd = resolve({ closedTrades: [trade(94, 95), trade(96, 97), trade(98, 99)], cooldownMinTrades: 3 });
    expect(cd?.source).toBe('auto');
  });

  it('resets the warm-up count after a trading break', () => {
    // Three closes, but a 30-minute gap before the last one starts a new set of 1.
    const trades = [trade(50, 52), trade(53, 55), trade(98, 99)];
    expect(resolve({ closedTrades: trades, cooldownMinTrades: 3, cooldownResetBreakMin: 30 })).toBeNull();
    // Without the reset window the whole session counts and the gate opens.
    expect(resolve({ closedTrades: trades, cooldownMinTrades: 3 })?.source).toBe('auto');
  });

  it('lets a running manual timer win over the automatic window', () => {
    const manualEndsAtMs = NOW + 5 * MIN;
    expect(resolve({ manualEndsAtMs, closedTrades: [trade(98, 99)] })).toEqual({
      endsAtMs: manualEndsAtMs,
      source: 'manual',
    });
  });

  it('falls back to the automatic window once the manual timer expires', () => {
    const cd = resolve({ manualEndsAtMs: NOW - MIN, closedTrades: [trade(98, 99)] });
    expect(cd?.source).toBe('auto');
  });

  it('ignores the warm-up gate for a manual timer', () => {
    const manualEndsAtMs = NOW + MIN;
    expect(resolve({ manualEndsAtMs, cooldownMinTrades: 99 })?.source).toBe('manual');
  });

  it('does not mutate the caller’s trade array', () => {
    const trades = [trade(98, 99), trade(80, 85)];
    const snapshot = [...trades];
    resolve({ closedTrades: trades });
    expect(trades).toEqual(snapshot);
  });
});

describe('loudestAlertType', () => {
  const alert = (type: CockpitAlertType, severity: CockpitAlertSeverity, atMin: number) => ({
    type,
    severity,
    createdAtMs: t0 + atMin * MIN,
  });

  it('returns null when nothing is live', () => {
    expect(loudestAlertType([])).toBeNull();
  });

  it('picks severity over recency — a critical outranks a newer info', () => {
    const live = [alert('daily_stop', 'critical', 10), alert('overtrading', 'info', 50)];
    expect(loudestAlertType(live)).toBe('daily_stop');
  });

  it('breaks ties on recency within the same severity', () => {
    const live = [alert('revenge', 'warning', 10), alert('consecutive_losses', 'warning', 40)];
    expect(loudestAlertType(live)).toBe('consecutive_losses');
  });

  it('is independent of input order', () => {
    const a = alert('daily_stop', 'critical', 10);
    const b = alert('overtrading', 'info', 50);
    expect(loudestAlertType([a, b])).toBe(loudestAlertType([b, a]));
  });
});
