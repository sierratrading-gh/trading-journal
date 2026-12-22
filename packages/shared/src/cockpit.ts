/**
 * Cockpit (live trading session) configuration — the single source of truth shared by
 * the API settings store, the Settings → Cockpit panel, and the live session page +
 * server-side tilt engine. Like {@link ./chart.ChartColors} it ships code-level defaults
 * and a sanitizing merge, so a stored override (possibly partial / older / untrusted)
 * always resolves to a full, valid object.
 */

/** Deterministic tilt-engine rules, each independently toggleable with its threshold. */
export interface CockpitTiltSettings {
  /** Flag a new entry placed within `revengeWindowSec` of a losing close (same account). */
  revengeEnabled: boolean;
  revengeWindowSec: number;
  /**
   * Fallback scratch band, in TICKS per contract, for instruments without their own
   * `scratchTicks` override: a close whose price result lands within ±this many ticks
   * is a scratch, not a loss, so re-entering right after it is not revenge. 0 ⇒ no
   * band (any negative close counts, the pre-scratch behavior).
   *
   * Ticks rather than money because "did I actually get hurt?" is a price question:
   * the same $40 is a routine scratch on a 5-lot ES and a real loss on a 1-lot MES.
   */
  revengeScratchTicks: number;
  /**
   * Additional money floor for the same rule: a realized loss smaller than this
   * magnitude (account currency) never counts as the loss behind a revenge entry,
   * whatever the tick band says. 0 ⇒ off — the tick band alone decides.
   */
  revengeMinLossUsd: number;
  /**
   * Flag sizing up by ≥ `sizeEscalationPct` vs the prior trade following a loss (50 ⇒ 1.5×).
   * Only within `cooldownSec` of that loss closing — once the trader has sat out the full
   * cooldown, sizing up reads as a decision rather than tilt. No cooldown set ⇒ always flag.
   */
  sizeEscalationEnabled: boolean;
  sizeEscalationPct: number;
  /** Flag `maxConsecutiveLosses` losing trades in a row. */
  consecutiveLossesEnabled: boolean;
  maxConsecutiveLosses: number;
  /** Warn when realized loss reaches `approachingStopPct`% of the account's daily stop. */
  dailyStopEnabled: boolean;
  approachingStopPct: number;
  /** Flag exceeding the day plan's `maxTrades`. */
  overtradingEnabled: boolean;
}

export interface CockpitSettings {
  /**
   * Display-tz hour [0..23] at which a new session day begins. 0 ⇒ the calendar day
   * (matches the rest of the journal's `tradingDate`). Set to the Globex open (18 ⇒
   * 6pm ET) to group an overnight session under one day. Daily-stop P/L resets here.
   */
  sessionResetHour: number;
  /** Local "HH:MM" (display tz) for the midday emotional check-in nudge. */
  middayCheckTime: string;
  /** Seconds of post-trade cooldown after each close (one global duration). */
  cooldownSec: number;
  /**
   * Warm-up gate for the cooldown clock + "traded during cooldown" alert: show them only
   * once the session has at least this many closed trades. 0 ⇒ no gate (cooldown always on).
   * Lets scalpers skip the cooldown until they've warmed up.
   */
  cooldownMinTrades: number;
  /**
   * Minutes of trading inactivity (close → next open) that resets the {@link cooldownMinTrades}
   * warm-up count — so each fresh "set" of trades after a break must warm up again, instead of
   * the count growing all session. 0 ⇒ never reset (count every closed trade in the session).
   */
  cooldownResetBreakMin: number;
  /**
   * Default daily realized-loss stop (account currency, a positive magnitude) for
   * accounts without a per-account override; null ⇒ no default stop.
   */
  defaultDailyMaxLossUsd: number | null;
  /**
   * Default max unrealized loss allowed on one OPEN position (account currency, a
   * positive magnitude) before the SierraChart enforcer study flattens that account;
   * null ⇒ no default cap. Per-account override via Account.maxOpenPositionRiskUsd.
   * Enforced by the ACSIL study (only SierraChart sees live unrealized P/L).
   */
  defaultMaxOpenPositionRiskUsd: number | null;
  /**
   * Default hard position-size cap (whole contracts) for accounts without a
   * per-account override; null ⇒ no default cap. A fixed limit the user sets (not
   * a computed prop-rule value). Per-account override via Account.maxContracts. The
   * SierraChart enforcer study flattens an account whose open position exceeds it.
   */
  defaultMaxContracts: number | null;
  /**
   * Master switch for SierraChart-side enforcement (the ACSIL enforcer study).
   * When false the enforcement config reports disabled and the study idles —
   * nothing is ever flattened or locked. Default OFF: arming is a deliberate act.
   */
  enforcementEnabled: boolean;
  /** Run a brief AI check-in automatically on critical alerts (rate-limited). */
  aiCheckinsEnabled: boolean;
  /**
   * Play a soft chime (plus a toast) when a live entry still has no confidence rating
   * 10s after its fill. On by default; the rating itself stays optional.
   */
  confidenceReminderEnabled: boolean;
  /**
   * Opt-in mandatory setup enforcement: when enabled, closing a live trade without a
   * Strategy tag triggers a persistent sticky banner with a 1-click Strategy tag picker
   * and repeating chime until tagged, and untagged closed trades are flagged on /trades.
   */
  requireStrategyTag: boolean;
  tilt: CockpitTiltSettings;
}

/** Safe fallback when unset — sensible discipline defaults; daily stop is opt-in (null). */
export const DEFAULT_COCKPIT_SETTINGS: CockpitSettings = {
  sessionResetHour: 0,
  middayCheckTime: '12:00',
  cooldownSec: 120,
  cooldownMinTrades: 0,
  cooldownResetBreakMin: 0,
  defaultDailyMaxLossUsd: null,
  defaultMaxOpenPositionRiskUsd: null,
  defaultMaxContracts: null,
  enforcementEnabled: false,
  aiCheckinsEnabled: false,
  confidenceReminderEnabled: true,
  requireStrategyTag: false,
  tilt: {
    revengeEnabled: true,
    revengeWindowSec: 120,
    // 2 ticks ≈ the ES scratch band; instruments that need a wider one (NQ, GC) carry
    // their own Instrument.scratchTicks override.
    revengeScratchTicks: 2,
    revengeMinLossUsd: 0,
    sizeEscalationEnabled: true,
    sizeEscalationPct: 50,
    consecutiveLossesEnabled: true,
    maxConsecutiveLosses: 3,
    dailyStopEnabled: true,
    approachingStopPct: 80,
    overtradingEnabled: true,
  },
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A finite number clamped to [min, max]; non-numbers fall back to `base`. */
function clampNum(v: unknown, min: number, max: number, base: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return base;
  return Math.min(max, Math.max(min, v));
}

const boolOr = (v: unknown, base: boolean): boolean => (typeof v === 'boolean' ? v : base);

/** Validate a 24h "HH:MM" string; otherwise fall back to `base`. */
function timeOr(v: unknown, base: string): string {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : base;
}

/** A non-negative loss magnitude (account currency), or null to clear; else `base`. */
function lossOr(v: unknown, base: number | null): number | null {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return base;
  return v;
}

/** A whole-contract count ≥ 1, or null to clear; else `base`. Non-integers round down. */
function contractsOr(v: unknown, base: number | null): number | null {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return base;
  const n = Math.floor(v);
  return n >= 1 ? n : base;
}

function mergeTilt(base: CockpitTiltSettings, o: Record<string, unknown> | undefined): CockpitTiltSettings {
  if (!o) return { ...base };
  return {
    revengeEnabled: boolOr(o.revengeEnabled, base.revengeEnabled),
    revengeWindowSec: Math.round(clampNum(o.revengeWindowSec, 5, 3600, base.revengeWindowSec)),
    revengeScratchTicks: clampNum(o.revengeScratchTicks, 0, 1000, base.revengeScratchTicks),
    revengeMinLossUsd: clampNum(o.revengeMinLossUsd, 0, 1_000_000, base.revengeMinLossUsd),
    sizeEscalationEnabled: boolOr(o.sizeEscalationEnabled, base.sizeEscalationEnabled),
    sizeEscalationPct: clampNum(o.sizeEscalationPct, 0, 1000, base.sizeEscalationPct),
    consecutiveLossesEnabled: boolOr(o.consecutiveLossesEnabled, base.consecutiveLossesEnabled),
    maxConsecutiveLosses: Math.round(clampNum(o.maxConsecutiveLosses, 2, 50, base.maxConsecutiveLosses)),
    dailyStopEnabled: boolOr(o.dailyStopEnabled, base.dailyStopEnabled),
    approachingStopPct: clampNum(o.approachingStopPct, 1, 100, base.approachingStopPct),
    overtradingEnabled: boolOr(o.overtradingEnabled, base.overtradingEnabled),
  };
}

/**
 * Merge a stored/partial override over `base` (default {@link DEFAULT_COCKPIT_SETTINGS}),
 * keeping only known keys with in-range values. Always returns a full, valid object — so
 * the API `get`, the Settings panel, and the tilt engine never see a missing field.
 */
export function mergeCockpitSettings(base: CockpitSettings, override: unknown): CockpitSettings {
  const o = isObj(override) ? override : undefined;
  if (!o) return { ...base, tilt: { ...base.tilt } };
  return {
    sessionResetHour: Math.round(clampNum(o.sessionResetHour, 0, 23, base.sessionResetHour)),
    middayCheckTime: timeOr(o.middayCheckTime, base.middayCheckTime),
    cooldownSec: Math.round(clampNum(o.cooldownSec, 0, 3600, base.cooldownSec)),
    cooldownMinTrades: Math.round(clampNum(o.cooldownMinTrades, 0, 1000, base.cooldownMinTrades)),
    cooldownResetBreakMin: Math.round(clampNum(o.cooldownResetBreakMin, 0, 1440, base.cooldownResetBreakMin)),
    defaultDailyMaxLossUsd: lossOr(o.defaultDailyMaxLossUsd, base.defaultDailyMaxLossUsd),
    defaultMaxOpenPositionRiskUsd: lossOr(o.defaultMaxOpenPositionRiskUsd, base.defaultMaxOpenPositionRiskUsd),
    defaultMaxContracts: contractsOr(o.defaultMaxContracts, base.defaultMaxContracts),
    enforcementEnabled: boolOr(o.enforcementEnabled, base.enforcementEnabled),
    aiCheckinsEnabled: boolOr(o.aiCheckinsEnabled, base.aiCheckinsEnabled),
    confidenceReminderEnabled: boolOr(o.confidenceReminderEnabled, base.confidenceReminderEnabled),
    requireStrategyTag: boolOr(o.requireStrategyTag, base.requireStrategyTag),
    tilt: mergeTilt(base.tilt, isObj(o.tilt) ? o.tilt : undefined),
  };
}
