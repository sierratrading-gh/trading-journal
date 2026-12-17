import {
  appMessage,
  type CockpitAlertSeverity,
  type CockpitAlertType,
  type CooldownSource,
  type TranslatableMessage,
} from '@trading-journal/shared';

/**
 * The deterministic tilt engine: a pure function over one account's session trades
 * that returns the alerts its rules fire. No I/O — the caller persists, dedups, and
 * notifies. Kept pure so it's unit-testable and instant (the AI is a separate layer).
 */

/** One session trade as the engine sees it (a thin projection of the Trade row). */
export interface TiltTrade {
  id: string;
  openedAtMs: number;
  /** Null while the trade is still open. */
  closedAtMs: number | null;
  status: 'open' | 'closed';
  /** Peak size (qtyTotal) — the magnitude the size-escalation rule compares. */
  qty: number;
  /** Realized P/L (net-when-available); 0 for an open trade. */
  realizedPnl: number;
  /**
   * Realized price result in TICKS PER CONTRACT, signed (Trade.pnlTicks / qtyTotal).
   * Null when unknown (an open trade, or a row predating the tick columns) — the
   * scratch test then falls back to the money floor alone.
   */
  pnlTicksPerContract?: number | null;
  /**
   * The instrument's own scratch band in ticks, or null/undefined to use the config
   * default. Carried per trade because one session can span several instruments.
   */
  scratchTicks?: number | null;
}

/** Tilt thresholds (from CockpitSettings.tilt) plus the session cooldown. */
export interface TiltConfig {
  cooldownSec: number;
  /**
   * Warm-up gate for the cooldown_violation alert: only flag once at least this many
   * trades have closed before the offending entry. 0 ⇒ no gate (always flagged).
   */
  cooldownMinTrades: number;
  /**
   * Minutes of trading inactivity (close → next open) that resets the warm-up count, so a
   * fresh set of trades after a break warms up again. 0 ⇒ never reset (count all priors).
   */
  cooldownResetBreakMin: number;
  revengeEnabled: boolean;
  revengeWindowSec: number;
  /** Default scratch band (ticks/contract) for trades whose instrument sets none. 0 ⇒ no band. */
  revengeScratchTicks: number;
  /** Loss magnitudes below this (account currency) never count as a revenge trigger. 0 ⇒ off. */
  revengeMinLossUsd: number;
  sizeEscalationEnabled: boolean;
  sizeEscalationPct: number;
  consecutiveLossesEnabled: boolean;
  maxConsecutiveLosses: number;
  dailyStopEnabled: boolean;
  approachingStopPct: number;
  overtradingEnabled: boolean;
}

export interface TiltInput {
  /** Account identifier — interpolated into the alert messages. */
  account: string;
  trades: TiltTrade[];
  config: TiltConfig;
  /** Effective daily loss stop as a positive magnitude, or null when none is set. */
  dailyMaxLossUsd: number | null;
  /** Day-plan max-trades cap, or null when none. */
  maxTrades: number | null;
  /**
   * The manually-started cooldown window ("no trading until this runs out"), or null
   * when none. Any entry inside it is flagged — no warm-up gate, no prior-close needed:
   * an explicit timer is an explicit rule.
   */
  manualWindow?: { startMs: number; endMs: number } | null;
}

export interface TiltAlert {
  type: CockpitAlertType;
  severity: CockpitAlertSeverity;
  message: TranslatableMessage;
  tradeId: string | null;
  /**
   * Idempotency key within a (session, account). State rules dedup on the type (one
   * per session); entry rules dedup on `${type}:${tradeId}` (one per offending trade).
   */
  dedupKey: string;
  /**
   * When the trade activity that tripped this rule happened: the offending entry for
   * entry rules, the close (or open) that crossed the threshold for state rules. Lets
   * the client tell a live alert from one raised while catching up on a backlog of
   * fills (journal opened mid-session) and stay quiet for the latter.
   */
  triggeredAtMs: number;
}

/**
 * First index in `closed` (ascending by close) at which cumulative realized P/L
 * reaches `threshold` (a negative number) or below, or -1 if it never does.
 */
function firstCumulativeCross(closed: { realizedPnl: number }[], threshold: number): number {
  let sum = 0;
  for (let i = 0; i < closed.length; i++) {
    sum += closed[i]!.realizedPnl;
    if (sum <= threshold) return i;
  }
  return -1;
}

/**
 * Whether the cooldown warm-up gate is open: no threshold set ⇒ always open (legacy
 * behavior), otherwise only once at least `cooldownMinTrades` trades have closed.
 */
function cooldownGateOpen(closedCount: number, config: TiltConfig): boolean {
  return config.cooldownMinTrades <= 0 || closedCount >= config.cooldownMinTrades;
}

/**
 * Whether a closed trade came out flat enough that the next entry can't fairly be
 * called revenge — a scratch, or the kind of nick that costs a tick and some
 * commission. Two independent ways to qualify, either one is enough:
 *
 *  - the price result lands inside the instrument's scratch band (±`scratchTicks`
 *    per contract, falling back to `config.revengeScratchTicks`), or
 *  - the realized loss is smaller than `config.revengeMinLossUsd`.
 *
 * Ticks lead because scratching is a price event: an exit one tick against you is
 * the same non-event on a 1-lot and a 10-lot, while the dollar figure isn't. The
 * money floor is the escape hatch for instruments with no band configured, and for
 * traders who'd rather think in currency.
 *
 * Note the tick figure is compared PER CONTRACT and on a gross-price basis, so the
 * commission that turns a true scratch into a small negative netPnl doesn't drag
 * the trade back over the line.
 */
function isScratchClose(t: TiltTrade, config: TiltConfig): boolean {
  const band = t.scratchTicks ?? config.revengeScratchTicks;
  if (band > 0 && t.pnlTicksPerContract != null && Math.abs(t.pnlTicksPerContract) <= band) return true;
  return config.revengeMinLossUsd > 0 && Math.abs(t.realizedPnl) < config.revengeMinLossUsd;
}

/**
 * Size of the current "set" of trades — the trailing run of `ordered` (ascending by time)
 * where each consecutive pair is separated by less than `breakMs` of idle time
 * (close → next open). breakMs <= 0 ⇒ no reset, so the whole list counts.
 */
function currentSetCount(ordered: { openedAtMs: number; closedAtMs: number }[], breakMs: number): number {
  if (ordered.length === 0) return 0;
  if (breakMs <= 0) return ordered.length;
  let count = 1;
  for (let i = ordered.length - 1; i > 0; i--) {
    if (ordered[i]!.openedAtMs - ordered[i - 1]!.closedAtMs >= breakMs) break;
    count++;
  }
  return count;
}

/** Inputs for {@link resolveActiveCooldown} — session state, not account state. */
export interface CooldownInput {
  nowMs: number;
  /** End of the manually-started timer, or null when none is stored. */
  manualEndsAtMs: number | null;
  /** The session's CLOSED trades, any account (the clock is session-wide). Order irrelevant. */
  closedTrades: { openedAtMs: number; closedAtMs: number }[];
  cooldownSec: number;
  cooldownMinTrades: number;
  cooldownResetBreakMin: number;
}

/**
 * Which cooldown is on the clock right now, or null when none is.
 *
 * There are TWO cooldowns and they must be resolved together, because the enforcer
 * study locks SierraChart off exactly one instant. The manual timer is stored; the
 * automatic post-close window is derived (`cooldownSec` after the last close,
 * behind the `cooldownMinTrades` warm-up gate). The automatic one used to be
 * computed only in the Cockpit page, which is why the study never locked for it —
 * the clock ran in the app while SierraChart stayed open for business.
 *
 * Precedence mirrors the Cockpit card: a running manual timer REPLACED whatever was
 * on the clock, so it wins while it lasts; once it expires the automatic window (if
 * still open) takes over, exactly as the card re-derives its mode on every render.
 */
export function resolveActiveCooldown(input: CooldownInput): { endsAtMs: number; source: CooldownSource } | null {
  const { nowMs, manualEndsAtMs } = input;
  if (manualEndsAtMs != null && manualEndsAtMs > nowMs) return { endsAtMs: manualEndsAtMs, source: 'manual' };
  if (input.cooldownSec <= 0) return null;

  const ordered = [...input.closedTrades].sort((a, b) => a.closedAtMs - b.closedAtMs);
  const lastCloseMs = ordered.at(-1)?.closedAtMs;
  if (lastCloseMs == null) return null;

  const setCount = currentSetCount(ordered, input.cooldownResetBreakMin * 60_000);
  if (input.cooldownMinTrades > 0 && setCount < input.cooldownMinTrades) return null;

  const endsAtMs = lastCloseMs + input.cooldownSec * 1000;
  return endsAtMs > nowMs ? { endsAtMs, source: 'auto' } : null;
}

/** How loud each severity is, for {@link loudestAlertType}. */
const SEVERITY_RANK: Record<CockpitAlertSeverity, number> = { critical: 3, warning: 2, info: 1 };

/**
 * The alert a manual cooldown should be blamed on: the loudest of `live`, newest
 * breaking ties. Null for an empty list.
 *
 * Severity outranks recency deliberately — a `critical` daily_stop must not be hidden
 * behind an `info` that happened to fire a second later. Independent of input order,
 * so callers don't have to pre-sort.
 */
export function loudestAlertType(
  live: { type: CockpitAlertType; severity: CockpitAlertSeverity; createdAtMs: number }[],
): CockpitAlertType | null {
  let best: (typeof live)[number] | null = null;
  for (const a of live) {
    if (
      best == null ||
      SEVERITY_RANK[a.severity] > SEVERITY_RANK[best.severity] ||
      (SEVERITY_RANK[a.severity] === SEVERITY_RANK[best.severity] && a.createdAtMs > best.createdAtMs)
    ) {
      best = a;
    }
  }
  return best?.type ?? null;
}

/** Evaluate every enabled rule and return the alerts that fire (caller dedups + persists). */
export function evaluateTiltRules(input: TiltInput): TiltAlert[] {
  const { account, trades, config, dailyMaxLossUsd: stop, maxTrades, manualWindow } = input;
  const out: TiltAlert[] = [];

  const closed = trades
    .filter((t): t is TiltTrade & { closedAtMs: number } => t.status === 'closed' && t.closedAtMs != null)
    .sort((a, b) => a.closedAtMs - b.closedAtMs);
  const realized = closed.reduce((s, t) => s + t.realizedPnl, 0);
  // Fallback trigger time for a state rule whose crossing point can't be pinned down
  // (cumulative P/L dipped past the line and recovered above it before the final close).
  const lastCloseMs = closed.at(-1)?.closedAtMs ?? 0;

  // --- State-based rules: at most one per session ---------------------------

  if (config.dailyStopEnabled && stop != null && stop > 0) {
    if (realized <= -stop) {
      const i = firstCumulativeCross(closed, -stop);
      out.push({
        type: 'daily_stop',
        severity: 'critical',
        tradeId: null,
        message: appMessage('cockpit.alert.dailyStop', { account }),
        dedupKey: 'daily_stop',
        triggeredAtMs: i >= 0 ? closed[i]!.closedAtMs : lastCloseMs,
      });
    } else if (realized <= -(stop * config.approachingStopPct) / 100) {
      const i = firstCumulativeCross(closed, -(stop * config.approachingStopPct) / 100);
      out.push({
        type: 'approaching_stop',
        severity: 'warning',
        tradeId: null,
        message: appMessage('cockpit.alert.approachingStop', {
          account,
          pct: Math.round((-realized / stop) * 100),
        }),
        dedupKey: 'approaching_stop',
        triggeredAtMs: i >= 0 ? closed[i]!.closedAtMs : lastCloseMs,
      });
    }
  }

  if (config.consecutiveLossesEnabled) {
    let streak = 0;
    for (let i = closed.length - 1; i >= 0 && closed[i]!.realizedPnl < 0; i--) streak++;
    if (streak >= config.maxConsecutiveLosses) {
      // The loss that made the streak hit the limit, not the latest one.
      const crossing = closed[closed.length - streak + Math.max(config.maxConsecutiveLosses, 1) - 1];
      out.push({
        type: 'consecutive_losses',
        severity: 'warning',
        tradeId: null,
        message: appMessage('cockpit.alert.consecutiveLosses', { account, count: streak }),
        dedupKey: 'consecutive_losses',
        triggeredAtMs: crossing?.closedAtMs ?? lastCloseMs,
      });
    }
  }

  if (config.overtradingEnabled && maxTrades != null && maxTrades > 0 && trades.length > maxTrades) {
    // The entry that went one past the plan.
    const byOpen = [...trades].sort((a, b) => a.openedAtMs - b.openedAtMs);
    out.push({
      type: 'overtrading',
      severity: 'warning',
      tradeId: null,
      message: appMessage('cockpit.alert.overtrading', { account, count: trades.length, max: maxTrades }),
      dedupKey: 'overtrading',
      triggeredAtMs: byOpen[maxTrades]!.openedAtMs,
    });
  }

  // --- Entry-based rules: at most one per offending trade -------------------

  for (const t of [...trades].sort((a, b) => a.openedAtMs - b.openedAtMs)) {
    // Manual cooldown: an entry inside the explicitly-started window is always a
    // violation — checked BEFORE the prior-close guard so even the session's first
    // trade is flagged, and with no warm-up gate. Shares the cooldown_violation
    // dedup key, so the general rule below skips a trade this one already flagged.
    let firedManualCooldown = false;
    if (manualWindow && t.openedAtMs >= manualWindow.startMs && t.openedAtMs < manualWindow.endMs) {
      out.push({
        type: 'cooldown_violation',
        severity: 'warning',
        tradeId: t.id,
        message: appMessage('cockpit.alert.manualCooldown', {
          account,
          seconds: Math.round((manualWindow.endMs - t.openedAtMs) / 1000),
        }),
        dedupKey: `cooldown_violation:${t.id}`,
        triggeredAtMs: t.openedAtMs,
      });
      firedManualCooldown = true;
    }

    // Closed trades completed at/before this entry opened (the session "warm-up" so far,
    // excluding the entry itself) — drives the prior-close gap checks AND the cooldown gate.
    const priorClosed = closed.filter((c) => c.id !== t.id && c.closedAtMs <= t.openedAtMs);
    const prior = priorClosed.reduce<(TiltTrade & { closedAtMs: number }) | null>(
      (best, c) => (best === null || c.closedAtMs > best.closedAtMs ? c : best),
      null,
    );
    if (!prior) continue;
    const gapSec = (t.openedAtMs - prior.closedAtMs) / 1000;
    const afterLoss = prior.realizedPnl < 0;
    // Revenge needs a loss that actually stung: a scratch (or a nick inside the
    // instrument's tick band) leaves nothing to avenge, and flagging those trained the
    // trader to ignore the alert. Size escalation keeps the raw `afterLoss` test —
    // sizing up straight after ANY red close is worth seeing, however small.
    const afterRealLoss = afterLoss && !isScratchClose(prior, config);
    // ...but only while the loss is still hot. Once the trader has sat out the full
    // cooldown they've had time to size deliberately, so a bigger next trade is a
    // decision, not tilt. With no cooldown configured there's no such window and the
    // size rule stays unconditional (legacy behavior).
    const withinCooldown = config.cooldownSec <= 0 || gapSec < config.cooldownSec;

    let firedLossEntry = false;
    if (config.revengeEnabled && afterRealLoss && gapSec <= config.revengeWindowSec) {
      out.push({
        type: 'revenge',
        severity: 'warning',
        tradeId: t.id,
        message: appMessage('cockpit.alert.revenge', { account, seconds: Math.round(gapSec) }),
        dedupKey: `revenge:${t.id}`,
        triggeredAtMs: t.openedAtMs,
      });
      firedLossEntry = true;
    }

    if (
      config.sizeEscalationEnabled &&
      afterLoss &&
      withinCooldown &&
      prior.qty > 0 &&
      t.qty >= prior.qty * (1 + config.sizeEscalationPct / 100)
    ) {
      out.push({
        type: 'size_escalation',
        severity: 'warning',
        tradeId: t.id,
        message: appMessage('cockpit.alert.sizeEscalation', {
          account,
          pct: Math.round((t.qty / prior.qty - 1) * 100),
        }),
        dedupKey: `size_escalation:${t.id}`,
        triggeredAtMs: t.openedAtMs,
      });
    }

    // Cooldown is the general "too soon after any close" guard — skip it when the more
    // specific revenge rule already flagged this entry (avoids double-noise) or the manual
    // rule already did (same dedup key would double-persist within one batch), and hold it
    // behind the warm-up gate so scalpers aren't nagged until they've traded/lost enough.
    if (
      !firedLossEntry &&
      !firedManualCooldown &&
      config.cooldownSec > 0 &&
      gapSec < config.cooldownSec &&
      cooldownGateOpen(currentSetCount(priorClosed, config.cooldownResetBreakMin * 60_000), config)
    ) {
      out.push({
        type: 'cooldown_violation',
        severity: 'warning',
        tradeId: t.id,
        message: appMessage('cockpit.alert.cooldownViolation', { account, seconds: Math.round(gapSec) }),
        dedupKey: `cooldown_violation:${t.id}`,
        triggeredAtMs: t.openedAtMs,
      });
    }
  }

  return out;
}
