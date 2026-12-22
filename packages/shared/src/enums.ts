/**
 * Enumerations shared across the platform. Each is a string-literal union plus a
 * runtime `const` array (for validation / iteration). Stored values are stable —
 * never renumber or rename without a migration.
 */

export const SIDES = ['buy', 'sell'] as const;
export type Side = (typeof SIDES)[number];

export const TRADE_DIRECTIONS = ['long', 'short'] as const;
export type TradeDirection = (typeof TRADE_DIRECTIONS)[number];

export const TRADE_STATUSES = ['open', 'closed'] as const;
export type TradeStatus = (typeof TRADE_STATUSES)[number];

/** Lifecycle of an import batch (the user-visible import record). */
export const IMPORT_STATUSES = ['pending', 'processing', 'ready', 'failed'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** Background job lifecycle. */
export const JOB_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TYPES = ['import', 'market_data_fetch', 'reconstruct'] as const;
export type JobType = (typeof JOB_TYPES)[number];

/** Per-file market-data registry status. */
export const MARKET_DATA_STATUSES = ['pending', 'ready', 'failed', 'gap'] as const;
export type MarketDataStatus = (typeof MARKET_DATA_STATUSES)[number];

/** Market-data session scope. RTH = cash session (09:30–16:00 ET) + buffer. */
export const SESSION_TYPES = ['rth', 'full'] as const;
export type SessionType = (typeof SESSION_TYPES)[number];

/** Bar resolutions the platform understands (finest first). */
export const RESOLUTIONS = ['1s', '5s', '1m'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/**
 * Mode for execution ingestion via `/api/ingest/fills`:
 *  - `live`     — forward-only guard enabled (drops fills older than the account's high-water mark).
 *  - `backfill` — historical sync / catch-up allowed (deduped by `(accountId, dedupKey)`).
 */
export const INGEST_FILL_MODES = ['live', 'backfill'] as const;
export type IngestFillMode = (typeof INGEST_FILL_MODES)[number];

/** External data-provider plane advertised on `/api/ingest/providers/heartbeat`. */
export const PROVIDER_KINDS = ['market-data', 'trade-activity'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Self-reported operational health of a connected external data provider. */
export const PROVIDER_HEALTH_STATUSES = ['healthy', 'degraded', 'error'] as const;
export type ProviderHealthStatus = (typeof PROVIDER_HEALTH_STATUSES)[number];

/** Asset class of a traded instrument. Futures default keeps existing CME multipliers strict. */
export const ASSET_CLASSES = ['futures', 'equity', 'option', 'crypto', 'forex'] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

/** Import source kind for statement/file imports. */
export const IMPORT_SOURCES = [
  'sierra_csv',
  'ninjatrader_csv',
  'tradovate_csv',
  'topstepx_csv',
  'tradingview_paper_csv',
  'tradingview_strategy_csv',
  'ibkr_activity_csv',
  'ibkr_flex_csv',
  'ibkr_flex_xml',
  'thinkorswim_csv',
  'mt4_html',
  'mt5_deals',
  'webull_csv',
  'dastrader_csv',
  'xtb_xlsx',
  'hyperliquid_csv',
  'tradezella_csv',
  'tradervue_csv',
  'generic_csv',
] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

/** Supported UI locales. English ships; Spanish is wired and translation-ready. */
export const LOCALES = ['en', 'es'] as const;
export type Locale = (typeof LOCALES)[number];

/** Default UI locale when the user hasn't set one (the settings fallback, not an env var). */
export const DEFAULT_LOCALE: Locale = 'en';

/**
 * Tag sets managed in Settings. `strategy` + `emotion` label flat-to-flat trades;
 * `session` labels a whole session day in the Cockpit close-session wizard.
 * Stored values are stable — never rename without a migration.
 */
export const TAG_TYPES = ['strategy', 'emotion', 'session'] as const;
export type TagType = (typeof TAG_TYPES)[number];

/**
 * Emotional valence of an `emotion` tag. Every emotion picker in the UI renders
 * positives first, then a divider, then negatives (unclassified emotions last).
 * Null on tags of the other sets. Stored verbatim — never rename without a migration.
 */
export const TAG_VALENCES = ['positive', 'negative'] as const;
export type TagValence = (typeof TAG_VALENCES)[number];

/**
 * Self-grade a trader can give a session on discipline/execution in the Cockpit
 * close-session wizard (US letter scale — no E). Stored verbatim on
 * `SessionReview.grade`; ordered best → worst so the UI can render in order.
 */
export const SESSION_GRADES = ['A', 'B', 'C', 'D', 'F'] as const;
export type SessionGrade = (typeof SESSION_GRADES)[number];

/**
 * How a set goal / focus turned out — the trader's own read at review time, on a
 * three-point scale. Grades the day's intention in the close-session wizard (and the
 * prior week's focus in the weekly review), closing the carry-forward loop. Stored
 * verbatim on `SessionReview.goalMet` / `WeeklyReview.focusGrade`; never rename
 * without a migration.
 */
export const GOAL_OUTCOMES = ['met', 'partial', 'missed'] as const;
export type GoalOutcome = (typeof GOAL_OUTCOMES)[number];

/**
 * Periods of a trading day the user can log emotions against (Calendar Day view).
 * Stored values are stable — never rename without a migration.
 */
export const DAY_PERIODS = ['premarket', 'midday', 'endofday'] as const;
export type DayPeriod = (typeof DAY_PERIODS)[number];

/**
 * Where a trade's initial stop/target attribution came from (R-multiple layer): an attached bracket child, an inferred protective resting order,
 * a user-entered value, or — when no stop rested at all — an `estimated` implicit
 * stop derived from the trade's own MAE (see `estimateRisk`). Null on the trade
 * means "no attributable risk" — a normal outcome for mental-stop trading, never
 * a violation.
 *
 * `estimated` is the only source that is NOT evidence of a real stop: it is a
 * modelled counterfactual and must stay visually and statistically distinguishable
 * from the three attributed sources everywhere it surfaces.
 */
export const RISK_SOURCES = ['bracket', 'inferred', 'manual', 'estimated'] as const;
export type RiskSource = (typeof RISK_SOURCES)[number];

/** The attributed (evidence-backed) risk sources — everything except `estimated`. */
export const ATTRIBUTED_RISK_SOURCES = ['bracket', 'inferred', 'manual'] as const;

/**
 * How a trade's flattening fill came about, classified from its order's type:
 * a stop-type order filled (stop-out), an opposite-side limit (target), or a
 * market/manual flatten. Null = unclassifiable (no order events for the exit).
 */
export const EXIT_TYPES = ['stop_out', 'target', 'manual'] as const;
export type ExitType = (typeof EXIT_TYPES)[number];

/**
 * A playbook rule that can be auto-verified from signals the journal already computes
 * — the trader never re-enters what the data can prove. A rule with no
 * key is hand-checked. Values mirror the Prisma `AutoCheckKey` enum verbatim.
 */
export const AUTO_CHECK_KEYS = [
  'stop_respected',
  'no_revenge',
  'cooldown_respected',
  'no_size_escalation',
  'no_violation',
  'within_session',
] as const;
export type AutoCheckKey = (typeof AUTO_CHECK_KEYS)[number];

/**
 * A trade's evaluation of one playbook rule. `na` = the rule did not apply
 * to this trade — excluded from the followed-vs-broken analytic, never a demerit. Mirrors
 * the Prisma `RuleCheckStatus` enum verbatim.
 */
export const RULE_CHECK_STATUSES = ['followed', 'broken', 'na'] as const;
export type RuleCheckStatus = (typeof RULE_CHECK_STATUSES)[number];

/**
 * Was the entry thought through beforehand, or impulsive? A purely subjective per-trade
 * toggle mirroring the Prisma `TradePlanning` enum; the unset state is `null`, not a
 * member here — most trades stay unset and that is never treated as a fault.
 */
export const TRADE_PLANNINGS = ['planned', 'unplanned'] as const;
export type TradePlanning = (typeof TRADE_PLANNINGS)[number];

/**
 * Conviction at entry, self-rated 1 (least) … 5 (most confident). Like planning, the
 * unset state is `null` (not rated) — the normal default, never treated as low conviction.
 */
export const CONFIDENCE_LEVELS = [1, 2, 3, 4, 5] as const;
export type TradeConfidence = (typeof CONFIDENCE_LEVELS)[number];

/** Trades-list filter token for trades with no confidence rating. */
export const CONFIDENCE_UNRATED = 'unrated' as const;
export type ConfidenceFilterValue = TradeConfidence | typeof CONFIDENCE_UNRATED;

/**
 * Dimensions a report breakdown can group closed trades by. `session`
 * is derived from the local hour; `strategyTag`/`emotionTag` are list-valued (a
 * multi-tagged trade lands in several groups, so group sums need not equal the total).
 */
export const BREAKDOWN_DIMENSIONS = [
  'dayOfWeek',
  'hourOfDay',
  'session',
  'symbol',
  'direction',
  'durationBucket',
  'account',
  'strategyTag',
  'emotionTag',
  'playbook',
  'planning',
  'confidence',
  'exitType',
  'dayType',
  'econDay',
  'month',
  'week',
] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

/**
 * What an AI analysis is scoped to. Stored verbatim on `AiAnalysis.scopeType` —
 * never rename without a migration.
 */
export const AI_SCOPE_TYPES = ['trade', 'day', 'account', 'report', 'global', 'week', 'preflight'] as const;
export type AiScopeType = (typeof AI_SCOPE_TYPES)[number];

/**
 * What a Cockpit (live session) alert flags — one per deterministic tilt-engine rule.
 * Stored verbatim on `CockpitAlert.type`; never rename without a migration.
 */
export const COCKPIT_ALERT_TYPES = [
  'revenge',
  'cooldown_violation',
  'size_escalation',
  'consecutive_losses',
  'approaching_stop',
  'daily_stop',
  'overtrading',
] as const;
export type CockpitAlertType = (typeof COCKPIT_ALERT_TYPES)[number];

/** How loud a Cockpit alert is: FYI, a nudge, or a stop/lockout-grade event. */
export const COCKPIT_ALERT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type CockpitAlertSeverity = (typeof COCKPIT_ALERT_SEVERITIES)[number];

/**
 * WHY a cooldown is running — surfaced in the Cockpit card and on the SierraChart
 * enforcer's status block, so "trading is locked" always comes with its cause.
 *
 * - `post_close` — the automatic window that follows every close. Derived, never stored.
 * - a {@link CockpitAlertType} — a manual timer started while that tilt alert was live
 *   and unacknowledged; the loudest one is attributed at start time and stored on the
 *   cooldown row.
 * - `manual_break` — a manual timer with no live alert to blame. A deliberate break.
 *
 * Codes are stable identifiers, not display text: the web localizes them, and the
 * SierraChart study maps them to short English labels.
 */
export const COOLDOWN_REASONS = ['post_close', 'manual_break', ...COCKPIT_ALERT_TYPES] as const;
export type CooldownReason = (typeof COOLDOWN_REASONS)[number];

/**
 * A leak's lifecycle stage (leak register). Stored verbatim on
 * `Leak.status`; never rename without a migration. open → correcting (a fix defined) →
 * fixed (verified) → reopened (recurred after being fixed).
 */
export const LEAK_STATUSES = ['open', 'correcting', 'fixed', 'reopened'] as const;
export type LeakStatus = (typeof LEAK_STATUSES)[number];

/**
 * The dimensions the auto-computed execution score can measure. Each is
 * scored only when it APPLIES (a directional bias set, a trade cap set, the tilt rule
 * enabled, a stop present, …) — an inapplicable dimension is omitted, never a demerit.
 * Order here is the canonical display order.
 */
export const EXECUTION_COMPONENT_KEYS = [
  'biasAdherence',
  'maxTrades',
  'cooldownRespect',
  'revengeFree',
  'sizeDiscipline',
  'stopRespected',
  'noViolations',
] as const;
export type ExecutionComponentKey = (typeof EXECUTION_COMPONENT_KEYS)[number];

export function isSide(v: unknown): v is Side {
  return typeof v === 'string' && (SIDES as readonly string[]).includes(v);
}

export function isLocale(v: unknown): v is Locale {
  return typeof v === 'string' && (LOCALES as readonly string[]).includes(v);
}
