import type {
  AssetClass,
  ImportStatus,
  IngestFillMode,
  JobStatus,
  JobType,
  MarketDataStatus,
  ProviderHealthStatus,
  ProviderKind,
  Resolution,
  TradeDirection,
  TradeStatus,
  Side,
  Locale,
  TagType,
  TagValence,
  SessionGrade,
  GoalOutcome,
  DayPeriod,
  BreakdownDimension,
  RiskSource,
  ExitType,
  TradePlanning,
  TradeConfidence,
  ConfidenceFilterValue,
  AutoCheckKey,
  RuleCheckStatus,
  AiScopeType,
  CockpitAlertType,
  CockpitAlertSeverity,
  CooldownReason,
  ExecutionComponentKey,
  LeakStatus,
} from './enums';
import type { TranslatableMessage } from './messages';
import type { ImportTemplate } from './import';
import type { ChartColors } from './chart';
import type { CockpitSettings } from './cockpit';
import type {
  BracketLegInput,
  ManualTargetLeg,
  RiskSettings,
  ScaledTargetLegInput,
  TargetUnit,
} from './risk';
import type { TourSettings } from './tour';
import type {
  AiProviderId,
  AiSettingsDto,
  MarketDataRuntimeConfig,
  ProvidersSettingsDto,
  UpdateAiSettingsDto,
  UpdateMarketDataSettingsDto,
  UpdateProvidersSettingsDto,
  UpdateVoiceSettingsDto,
  VoiceRuntimeConfig,
} from './runtime-config';
import type { StatBlock, EquityPoint, HistogramBucket, GroupStat, MaeStopAnalysis, SequenceAnalysis, MonteCarloResult, ERatioAnalysis, EdgeDecayResult } from './analytics';

/**
 * API ⇄ Web read-model DTOs. All money is a plain number in the account currency;
 * all timestamps are ISO-8601 UTC strings. The frontend converts to the display
 * timezone and formats numbers/dates with `Intl` — the backend stays locale-free.
 */

export interface InstrumentDto {
  symbolRoot: string;
  databentoDataset: string;
  pointValue: number;
  tickSize: number;
  currency: string;
  /**
   * Scratch band in ticks per contract for the Cockpit revenge rule: a close landing
   * within ±this many ticks didn't hurt, so re-entering right after it isn't revenge.
   * Null ⇒ fall back to the global `cockpit.tilt.revengeScratchTicks`.
   */
  scratchTicks: number | null;
  /**
   * This symbol's reference risk per contract, in ticks — the denominator an `estimated`
   * R is measured against, for trades that had no resting stop. Null ⇒ derived from the
   * median of the trader's stop-attributed trades on this symbol. Pinning it stops the
   * denominator drifting as new bracketed trades arrive.
   */
  referenceRiskTicks: number | null;
  /** Human label (e.g. "E-mini S&P 500"); null when not set. */
  description: string | null;
}

/** Add a new tradable contract so its fills can be imported and priced. */
export interface CreateInstrumentDto {
  /** Symbol root, e.g. "ES" — the unique key trades resolve against. */
  symbolRoot: string;
  pointValue: number;
  tickSize: number;
  /** Defaults to "USD" when omitted. */
  currency?: string;
  /** Defaults to "GLBX.MDP3" (CME Globex) when omitted. */
  databentoDataset?: string;
  /** Revenge-rule scratch band in ticks; omitted/null ⇒ use the global default. */
  scratchTicks?: number | null;
  /** Reference risk per contract in ticks (the estimated-R denominator); omitted/null ⇒ derive it. */
  referenceRiskTicks?: number | null;
  description?: string | null;
}

/** Edit an existing contract's specs. `symbolRoot` is immutable (it's the identity). */
export interface UpdateInstrumentDto {
  pointValue?: number;
  tickSize?: number;
  currency?: string;
  databentoDataset?: string;
  /** Revenge-rule scratch band in ticks; explicit null clears it (back to the global default). */
  scratchTicks?: number | null;
  /** Reference risk per contract in ticks; explicit null clears it (back to the derived median). */
  referenceRiskTicks?: number | null;
  description?: string | null;
}

export interface AccountDto {
  id: string;
  identifier: string;
  sourceLabel: string | null;
  createdAt: string;
  tradeCount: number;
  executionCount: number;
  /** Commission profile attached to this account; null ⇒ unconfigured (gross-only P/L). */
  commissionProfileId: string | null;
  commissionProfileName: string | null;
  /** Symbol roots this account has actually traded — to flag symbols missing a rate. */
  tradedSymbolRoots: string[];
  /** Cockpit: self-imposed daily realized-loss stop (positive magnitude); null ⇒ use the global default. */
  dailyMaxLossUsd: number | null;
  /** Cockpit: max unrealized loss on one open position before the SC enforcer flattens (null ⇒ global default). */
  maxOpenPositionRiskUsd: number | null;
  /** Cockpit: hard cap on position size (whole contracts) before the SC enforcer flattens (null ⇒ global default). */
  maxContracts: number | null;
  /** Cockpit: whether this account's tilt/stop alerts are silenced (unmuted ⇒ alerts on). */
  cockpitAlertsMuted: boolean;
}

/** Update one account's Cockpit config (omitted fields are left unchanged). */
export interface UpdateAccountCockpitDto {
  /** Daily realized-loss stop (positive magnitude); null clears the override (falls back to the global default). */
  dailyMaxLossUsd?: number | null;
  /** Max open-position unrealized loss (positive magnitude); null clears the override. */
  maxOpenPositionRiskUsd?: number | null;
  /** Hard position-size cap (whole contracts ≥ 1); null clears the override (falls back to the global default). */
  maxContracts?: number | null;
  cockpitAlertsMuted?: boolean;
}

// --- SierraChart enforcement (the ACSIL enforcer study's config feed) --------

/** One account's enforcement parameters, resolved (override ?? global default). */
export interface EnforcementAccountDto {
  /** The trade-account identifier EXACTLY as SierraChart knows it (import/live identifiers match). */
  identifier: string;
  /** Effective daily realized-loss stop (positive magnitude); null ⇒ none. */
  dailyMaxLossUsd: number | null;
  /** Effective max unrealized loss on one open position (positive magnitude); null ⇒ none. */
  maxOpenPositionRiskUsd: number | null;
  /** Effective hard position-size cap (whole contracts); the study flattens the account if the position exceeds it. null ⇒ none. */
  maxContracts: number | null;
  /** Realized session loss already hit the daily stop — the study should flatten + keep flat. */
  lockedOut: boolean;
  /** Muted accounts are EXEMPT from enforcement (the study must skip them). */
  muted: boolean;
}

/** Which clock a running cooldown came from — see {@link EnforcementConfigDto.cooldownSource}. */
export type CooldownSource = 'manual' | 'auto';

/**
 * The config the SierraChart enforcer study polls (~1/min). The study caches it and
 * enforces locally between polls: per-position risk from live SC unrealized P/L,
 * lockout flatten from `lockedOut`, and the global trading lock from `lockTrading`
 * (a cooldown running or any unmuted account locked out). `enabled: false` ⇒
 * the study idles — nothing is flattened or locked.
 */
export interface EnforcementConfigDto {
  /** Master switch (Settings → Cockpit → enforcement). */
  enabled: boolean;
  /** Suggested poll interval for the study. */
  pollSeconds: number;
  /** Server time when this config was generated (staleness guard for the study). */
  generatedAtUtc: string;
  /**
   * End of the cooldown currently on the clock, or null when none is running.
   *
   * This is the field the study locks on, and it covers BOTH cooldowns the Cockpit
   * shows: the manually-started timer and the automatic post-close window
   * (`cooldownSec` after the last close, behind the `cooldownMinTrades` warm-up
   * gate). Precedence matches the Cockpit card — a running manual timer replaced
   * whatever was on the clock, so it wins while it lasts.
   *
   * The automatic window used to be computed in the browser only, which meant the
   * study never saw it and never locked for it.
   */
  cooldownEndsAtUtc: string | null;
  /** Which clock {@link cooldownEndsAtUtc} came from; null when no cooldown is running. */
  cooldownSource: CooldownSource | null;
  /**
   * WHY that cooldown is running, so the study can show the cause next to the
   * countdown instead of an unexplained lock. Null when no cooldown is running.
   */
  cooldownReason: CooldownReason | null;
  /**
   * The manual cooldown window, when one is currently running. Retained for the
   * cooldown's start time and chosen duration; use {@link cooldownEndsAtUtc} to
   * decide whether a cooldown is in effect.
   */
  manualCooldown: ManualCooldownDto | null;
  /** True ⇒ the study should hold SierraChart's global Trading Locked ON right now. */
  lockTrading: boolean;
  /** Per-account resolved parameters (muted accounts included, flagged, for visibility). */
  accounts: EnforcementAccountDto[];
}

// --- Commission profiles (per-account, per-symbol rates) --------------------

/**
 * One per-symbol commission rate within a profile. Both components are quoted
 * **per contract, per side** (so a 1-lot round trip is charged twice), matching
 * how futures commissions are billed and how the engine sums them per fill.
 */
export interface CommissionRateDto {
  symbolRoot: string;
  /** Broker commission, account currency, per contract per side. */
  commission: number;
  /** Exchange + clearing + NFA fees, account currency, per contract per side. */
  fee: number;
}

/** A reusable rate table accounts attach to (set once, share across accounts). */
export interface CommissionProfileDto {
  id: string;
  name: string;
  /** Auto-attached to newly imported accounts. At most one profile is default. */
  isDefault: boolean;
  /** Per-symbol rates (a symbol with no row stays gross-only for that account). */
  rates: CommissionRateDto[];
  /** Number of accounts currently attached to this profile. */
  accountCount: number;
}

export interface CreateCommissionProfileDto {
  name: string;
}

export interface UpdateCommissionProfileDto {
  name?: string;
  isDefault?: boolean;
}

/** Replace a profile's full set of per-symbol rates. */
export interface SetCommissionRatesDto {
  rates: CommissionRateDto[];
}

/** Assign (or clear, with null) the commission profile on one account. */
export interface AssignCommissionProfileDto {
  profileId: string | null;
}

/** One row in the trades list. */
export interface ManualTradeLegDto {
  side: Side;
  qty: number;
  price: number;
  execTimeUtc: string;
}

export interface CreateManualTradeDto {
  accountIdentifier: string;
  contractSymbol: string;
  assetClass?: AssetClass;
  legs: ManualTradeLegDto[];
  notes?: string;
}

export interface CreateManualTradeResultDto {
  inserted: number;
  tradeId: string | null;
}

export interface TradeListItemDto {
  id: string;
  accountId: string;
  accountIdentifier: string;
  contractSymbol: string;
  symbolRoot: string;
  direction: TradeDirection;
  status: TradeStatus;
  openedAtUtc: string;
  closedAtUtc: string | null;
  qtyTotal: number;
  /** Signed current net position while the trade is open/live (e.g. +1, -3); 0 when closed. */
  openQty: number;
  avgEntry: number;
  avgExit: number | null;
  /** Net P/L if commission data present, else null (caller falls back to gross). */
  netPnl: number | null;
  grossPnl: number | null;
  hasCommissionData: boolean;
  pnlPoints: number | null;
  pnlTicks: number | null;
  durationSec: number | null;
  currency: string;
  mfePoints: number | null;
  maePoints: number | null;
  postExitMfePoints?: number | null;
  postExitMaePoints?: number | null;
  postExitMfeUsd?: number | null;
  postExitStoppedOut?: boolean | null;
  /** True when a chart can be drawn (market data ready for the trade's window). */
  hasMarketData: boolean;
  /** Tags applied to this trade (strategy + emotion). */
  tags?: TagDto[];
  /** Instrument tick size & point value (powers client-side bulk bracket preview). */
  tickSize?: number;
  pointValue?: number;
  initialStopPrice?: number | null;
  initialTargetPrice?: number | null;
  /** Derived decision (copy-fleet logical trade) this trade belongs to, once regrouped. */
  decisionId: string | null;
  /** True when the user manually overrode this trade's decision grouping (merge/split). */
  decisionManual: boolean;
  // R-multiple layer — all null when no stop is attributable, which is
  // a normal outcome (mental-stop style), never an error state.
  rMultiple: number | null;
  riskSource: RiskSource | null;
  exitType: ExitType | null;
  stopWidened: boolean;
  /**
   * Planned (thought through pre-entry) vs unplanned (impulsive). Null ⇒ the trader
   * hasn't judged it — the default, and never treated as a fault.
   */
  planning: TradePlanning | null;
  /** Conviction at entry, self-rated 1–5 (5 = most confident). Null ⇒ not rated (never a fault). */
  confidence: TradeConfidence | null;
}

/**
 * A DECISION — the logical trade a copy-fleet replicates across accounts (each member
 * is one account's flat-to-flat trade; solo trades are singleton decisions). Aggregates
 * are computed on read from the members; decision count is the honest sample size.
 */
export interface DecisionListItemDto {
  id: string;
  key: string;
  canonicalSymbol: string;
  direction: TradeDirection;
  /** Earliest member's opening time (the cluster anchor). */
  anchorOpenedAtUtc: string;
  /** Latest member close; null while any member is still open. */
  closedAtUtc: string | null;
  /** 'open' while any member is open. */
  status: TradeStatus;
  memberCount: number;
  accountCount: number;
  /** Sum of member peak sizes across the fleet. */
  qtyTotal: number;
  /** Sums across members; net is null when no member has commission data. */
  netPnl: number | null;
  grossPnl: number | null;
  /** Fleet execution dispersion: max − min member average entry, in points. */
  entrySpreadPoints: number | null;
  /** Max − min member net P/L (gross when net is unavailable), per-member dispersion. */
  pnlSpreadUsd: number | null;
  /** True when this decision's membership is a manual override, not the burst heuristic. */
  manual: boolean;
}

export interface DecisionMemberDto {
  tradeId: string;
  accountId: string;
  accountIdentifier: string;
  contractSymbol: string;
  status: TradeStatus;
  openedAtUtc: string;
  closedAtUtc: string | null;
  qtyTotal: number;
  openQty: number;
  avgEntry: number;
  avgExit: number | null;
  netPnl: number | null;
  grossPnl: number | null;
  /**
   * Entry slippage vs the cluster's median entry, in points, signed so POSITIVE = worse
   * (paid up on longs, sold down on shorts). The copy-dispersion signal per account.
   */
  entryDeltaPoints: number | null;
}

export interface DecisionDetailDto extends DecisionListItemDto {
  members: DecisionMemberDto[];
}

export interface ExecutionDto {
  id: string;
  execTimeUtc: string;
  side: Side;
  qty: number;
  price: number;
  /** Signed running position immediately after this execution. */
  runningPosition: number;
  commission: number | null;
  fees: number | null;
}

/** Full statistics panel for the trade-detail view. */
export interface TradeStatsDto {
  direction: TradeDirection;
  status: TradeStatus;
  qtyTotal: number;
  /** Signed current net position while the trade is open/live (e.g. +1, -3); 0 when closed. */
  openQty: number;
  numExecutions: number;
  numEntries: number;
  numExits: number;
  flipped: boolean;
  avgEntry: number;
  avgExit: number | null;
  grossPnl: number | null;
  netPnl: number | null;
  hasCommissionData: boolean;
  totalCommission: number;
  totalFees: number;
  pnlPoints: number | null;
  pnlTicks: number | null;
  durationSec: number | null;
  // Excursion analytics — null when market data is unavailable.
  mfePoints: number | null;
  maePoints: number | null;
  mfeUsd: number | null;
  maeUsd: number | null;
  mfeEfficiency: number | null;
  // --- Exit quality — null when market data is unavailable.
  /** Profit left on the table: MFE − realized (>= 0), points and currency. */
  giveBackPoints: number | null;
  giveBackUsd: number | null;
  /** Adverse heat sat through per unit of opportunity: MAE / MFE; null when MFE ≈ 0. */
  heatRatio: number | null;
  /** Risk-constrained best-exit P/L (trailing width = max(MAE, initial risk)); the
   *  reachable ideal. Null when no market data or no cap to trail by. Gross basis. */
  bestExitPoints: number | null;
  bestExitUsd: number | null;
  // --- R-multiple layer. Effective values (manual override beats
  // auto-attribution); all null when no stop is attributable — a normal outcome.
  initialStopPrice: number | null;
  initialTargetPrice: number | null;
  /** |avgEntry − initialStop| in points, and its dollar value at peak size. */
  initialRiskPoints: number | null;
  initialRiskUsd: number | null;
  /** (netPnl ?? grossPnl) / initialRiskUsd; closed trades with attributed risk only. */
  rMultiple: number | null;
  riskSource: RiskSource | null;
  /** True when the stop was moved further from entry while the trade was open. */
  stopWidened: boolean;
  /** Worst stop distance observed over the stop's lifecycle, in points. */
  maxRiskPoints: number | null;
  exitType: ExitType | null;
  /** The user-entered legs of the override, for the editor (null = automatic). */
  manualStopPrice: number | null;
  manualTargetPrice: number | null;
  /** Optional scaled take-profit legs persisted from Bulk Edit / manual bracket entry. */
  manualTargetLegs?: ManualTargetLeg[] | null;
  /** Last active protective stop order price at trade close (captures trailed stops). */
  closingStopPrice?: number | null;
  // --- Post-exit continuation MFE/MAE (from final exit qty until stop hit or session cutoff).
  postExitMfePoints?: number | null;
  postExitMaePoints?: number | null;
  postExitMfeUsd?: number | null;
  postExitMaeUsd?: number | null;
  postExitMfeAtUtc?: string | null;
  postExitCutoffUtc?: string | null;
  postExitStopPrice?: number | null;
  postExitStoppedOut?: boolean | null;
  postExitStoppedAtUtc?: string | null;
  currency: string;
  pointValue: number;
  tickSize: number;
}

/** Body of PATCH /trades/:id/risk — set/clear the manual stop/target override. */
export interface SetTradeRiskDto {
  /** Price, or null to clear the leg. Omitted legs are left unchanged. */
  stopPrice?: number | null;
  targetPrice?: number | null;
  targetLegs?: ManualTargetLeg[] | null;
}

export type BulkRiskOverwriteMode = 'missing_only' | 'overwrite_non_manual' | 'overwrite_all';

/** Body of PATCH /trades/bulk-risk — apply fixed/scaled bracket SL/TP across trades. */
export interface BulkSetTradeRiskDto {
  tradeIds: string[];
  stopAction: 'leave' | 'set' | 'clear';
  stop?: BracketLegInput;
  targetAction: 'leave' | 'set_fixed' | 'set_scaled' | 'clear';
  target?: { value: number; unit: TargetUnit };
  targetLegs?: ScaledTargetLegInput[];
  overwriteMode?: BulkRiskOverwriteMode;
  /** Per-trade manual outlier price overrides applied after formula calculation. */
  overrides?: Record<string, { stopPrice?: number | null; targetPrice?: number | null }>;
}

export interface BulkSetTradeRiskResultDto {
  updatedCount: number;
  skippedCount: number;
}

/** Body of PATCH /trades/bulk-tags — bulk assign/replace Strategy tag across selected trades. */
export interface BulkTradeTagsDto {
  tradeIds: string[];
  /** Strategy tag id to assign (replaces any existing strategy tag when replaceStrategy is true). */
  strategyTagId: string;
  replaceStrategy?: boolean;
}

/** Compact closed-trade summary returned by GET /trades/missing-setup for the live banner. */
export interface MissingSetupTradeDto {
  id: string;
  accountId: string;
  accountIdentifier: string;
  contractSymbol: string;
  direction: TradeDirection;
  closedAtUtc: string;
  netPnl: number | null;
  grossPnl: number | null;
  currency: string;
}

export interface BarDto {
  /** UTC epoch seconds (Lightweight Charts' native time unit for intraday). */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Marker overlaid on the chart for one execution (entry/exit). */
export interface ChartMarkerDto {
  time: number; // UTC epoch seconds
  side: Side;
  /** Whether this execution increased (entry) or reduced (exit) the position. */
  kind: 'entry' | 'exit';
  qty: number;
  price: number;
}

export interface MarketDataWindowDto {
  status: MarketDataStatus | 'missing';
  contractSymbol: string;
  resolution: string;
  bars: BarDto[];
  /** The trade's [open, close] window in epoch seconds, for default zoom. */
  tradeWindow: { from: number; to: number | null };
  /** The full fetched session window, for zoom-out. */
  sessionWindow: { from: number; to: number } | null;
}

export interface TradeDetailDto {
  id: string;
  accountId: string;
  accountIdentifier: string;
  contractSymbol: string;
  symbolRoot: string;
  stats: TradeStatsDto;
  executions: ExecutionDto[];
  markers: ChartMarkerDto[];
  marketData: MarketDataWindowDto;
  /** Strategy + emotion tags applied to this trade. */
  tags: TagDto[];
  /** Timestamped journal notes on this trade (newest first). */
  notes: TradeNoteDto[];
  /** User-uploaded chart screenshots attached to this trade. */
  screenshots: TradeScreenshotDto[];
  /**
   * The playbook (setup) this trade is assigned to, with its rules and this trade's
   * per-rule follow/break checks. Null ⇒ untagged (a normal, un-penalized
   * state). `suggestedPlaybook` is the setup matching the trade's own `.twconfig`
   * order-event note, offered as a one-click assign when the trade is untagged.
   */
  playbook: TradePlaybookDto | null;
  suggestedPlaybook: PlaybookDto | null;
  /** True when this trade is its session day's nominated best trade (SMB ritual). */
  bestOfDay: boolean;
  /**
   * Planned (thought through pre-entry) vs unplanned (impulsive). Null ⇒ the trader
   * hasn't judged it — the default, and never treated as a fault.
   */
  planning: TradePlanning | null;
  /** Conviction at entry, self-rated 1–5 (5 = most confident). Null ⇒ not rated (never a fault). */
  confidence: TradeConfidence | null;

  /**
   * Annotations from the OTHER members of this trade's decision (copy-fleet
   * read-through: annotate any one copy, see it from every member). Null when the
   * trade is a singleton decision or not yet grouped.
   */
  decisionAnnotations: DecisionAnnotationsDto | null;
}

/** A note authored on a sibling copy of the same decision (read-only here). */
export interface DecisionSiblingNoteDto {
  id: string;
  tradeId: string;
  accountIdentifier: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** A screenshot attached to a sibling copy of the same decision (read-only here). */
export interface DecisionSiblingScreenshotDto {
  id: string;
  tradeId: string;
  accountIdentifier: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
  createdAt: string;
}

/** Sibling-member annotations surfaced on every copy of a decision. */
export interface DecisionAnnotationsDto {
  decisionId: string;
  /** Total members of the decision, including this trade. */
  memberCount: number;
  notes: DecisionSiblingNoteDto[];
  /** Union of sibling tags NOT already applied to this trade. */
  tags: TagDto[];
  screenshots: DecisionSiblingScreenshotDto[];
  /**
   * A playbook assigned to a sibling copy but not to this trade. Copy-fleet
   * read-through: assign the setup on one copy, apply it here in one click. Null when this
   * trade already carries a playbook or no sibling has one.
   */
  playbook: PlaybookDto | null;
}

// --- Tags (strategy / emotion) + trade annotations --------------------------

/** A user-defined tag in one of the two sets, for labelling trades. */
export interface TagDto {
  id: string;
  type: TagType;
  name: string;
  color: string | null;
  /** Positive/negative split for `emotion` tags; null on other sets and on unclassified emotions. */
  valence: TagValence | null;
  sortOrder: number;
}

export interface CreateTagDto {
  type: TagType;
  name: string;
  color?: string | null;
  valence?: TagValence | null;
}

export interface UpdateTagDto {
  name?: string;
  color?: string | null;
  valence?: TagValence | null;
  sortOrder?: number;
}

/** Replace the full set of tags applied to a trade. */
export interface SetTradeTagsDto {
  tagIds: string[];
}

// --- Playbooks (setups + rules) ------------------------------

/** One rule in a playbook's checklist. `autoCheckKey` set ⇒ auto-verified, not hand-checked. */
export interface PlaybookRuleDto {
  id: string;
  label: string;
  sortOrder: number;
  autoCheckKey: AutoCheckKey | null;
}

/** A user-defined trading setup with its ordered rule checklist. */
export interface PlaybookDto {
  id: string;
  name: string;
  color: string | null;
  description: string | null;
  sortOrder: number;
  archived: boolean;
  rules: PlaybookRuleDto[];
  /** How many trades are assigned to this playbook — populated only in the Settings manager list. */
  tradeCount?: number;
}

/** One trade's follow/break evaluation of a single rule. */
export interface TradeRuleCheckDto {
  ruleId: string;
  status: RuleCheckStatus;
  /** True when derived from computed signals (read-only in the UI) rather than hand-entered. */
  auto: boolean;
}

/** The playbook a trade is assigned to, plus its rules and this trade's per-rule checks. */
export interface TradePlaybookDto {
  playbook: PlaybookDto;
  checks: TradeRuleCheckDto[];
}

export interface CreatePlaybookDto {
  name: string;
  color?: string | null;
  description?: string | null;
}

export interface UpdatePlaybookDto {
  name?: string;
  color?: string | null;
  description?: string | null;
  sortOrder?: number;
  archived?: boolean;
}

export interface CreatePlaybookRuleDto {
  label: string;
  autoCheckKey?: AutoCheckKey | null;
}

export interface UpdatePlaybookRuleDto {
  label?: string;
  autoCheckKey?: AutoCheckKey | null;
  sortOrder?: number;
}

/**
 * Assign (or clear) a trade's playbook and set its per-rule checks. `playbookId` null
 * clears the assignment. `checks` are the manual follow/break entries; rules with an
 * `autoCheckKey` are derived server-side and need not be sent (any sent are ignored).
 */
export interface SetTradePlaybookDto {
  playbookId: string | null;
  checks: { ruleId: string; status: RuleCheckStatus }[];
}

/** A distinct `.twconfig` label mined from order-event notes, offered as a setup name. */
export interface TwconfigSuggestionDto {
  /** The raw note, e.g. "SimpleBracket.twconfig". */
  note: string;
  /** How many trades' order events carry it (popularity, for ordering suggestions). */
  count: number;
}

/** Replace the emotion tags logged for one period of a calendar day. */
export interface SetDayEmotionsDto {
  tagIds: string[];
}

// --- Mental readiness gate (configurable go/no-go pre-market self-check) -----

/**
 * One go/no-go self-check question — the "Mental readiness gate". A single global
 * list managed in Settings and ticked per day on the Calendar Day view (sleep,
 * emotional state, distractions, recovery from yesterday). Ordered by sortOrder.
 */
export interface ReadinessCheckDto {
  id: string;
  label: string;
  sortOrder: number;
}

export interface CreateReadinessCheckDto {
  label: string;
}

export interface UpdateReadinessCheckDto {
  label?: string;
  sortOrder?: number;
}

/** Replace the set of readiness checks marked done for a calendar day. */
export interface SetDayReadinessDto {
  checkIds: string[];
}

/** One timestamped journal note on a trade. */
export interface TradeNoteDto {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** Metadata for one uploaded chart screenshot (image bytes fetched via a client URL helper). */
export interface TradeScreenshotDto {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  caption: string | null;
  createdAt: string;
}

/** Add or edit a screenshot caption. */
export interface UpdateScreenshotDto {
  caption: string | null;
}

/** Create a journal note on a trade. */
export interface CreateNoteDto {
  body: string;
}

/** Edit a journal note's body. */
export interface UpdateNoteDto {
  body: string;
}

export interface ImportBatchDto {
  id: string;
  label: string;
  source: string;
  originalFilename: string;
  importedAt: string;
  rowCount: number;
  status: ImportStatus;
  notes: string | null;
  /** Whether the original uploaded file is archived and downloadable. */
  hasArchive: boolean;
  /** Size of the original uploaded file in bytes, or null. */
  fileSizeBytes: number | null;
  job: JobSummaryDto | null;
  /** Structured, translatable result (e.g. dedup counts) — rendered client-side. */
  resultMessage: TranslatableMessage | null;
  accountIds: string[];
}

/** One sample execution as the server's mapper resolves it, for the confirm-screen preview. */
export interface MappedPreviewRow {
  account: string;
  contractSymbol: string;
  symbolRoot: string;
  side: Side;
  qty: number;
  price: number;
  execTimeUtc: string;
}

/**
 * Result of parsing a dropped file's header + first rows without committing it:
 * the detected headers, a suggested template, and how the first rows map under
 * the applied template — so the UI can show a live, accurate preview and let the
 * user confirm/adjust the mapping and source timezone before importing.
 */
export interface ImportPreviewDto {
  headers: string[];
  /** Total data rows in the previewed sample (a slice of the file, not the whole upload). */
  rowCountEstimate: number;
  /** Auto-suggested mapping + options (delimiter, price scale, timezone). */
  suggestedTemplate: ImportTemplate;
  /** The template actually used to produce `mappedPreview` (the user's override, or the suggestion). */
  appliedTemplate: ImportTemplate;
  mappedPreview: MappedPreviewRow[];
  /** Count of sample rows that failed to map (bad side/qty/price/time). */
  errorCount: number;
  /** Required canonical fields whose mapped column is absent from the header. */
  missingColumns: Array<{ field: string; column: string }>;
  /** Canonical format id when a known broker/statement format was auto-detected. */
  detectedFormat?: string | null;
  /** Human-readable label for the auto-detected format. */
  detectedFormatLabel?: string | null;
  /** Non-fatal warnings surfaced by the parser (e.g., skipped rows, trade-level reconstruction). */
  warnings?: string[];
  /** Number of non-fill/summary/unreadable rows skipped by the format parser. */
  skippedRows?: number;
  /** True when trade-level rows were reconstructed into synthetic entry/exit fills. */
  reconstructedFromTrades?: boolean;
}

/** One account found in a dropped file, for the import account-selection step. */
export interface ImportAccountOption {
  identifier: string;
  /** Number of fill rows belonging to this account across the whole file. */
  fillCount: number;
  /** Distinct raw contract symbols traded under this account, for context. */
  symbols: string[];
}

/**
 * Distinct accounts discovered by scanning the *whole* dropped file. The preview
 * only sees a slice (PREVIEW_BYTES), so account selection needs this separate
 * full-file scan to list every account with no truncation.
 */
export interface ImportAccountsDto {
  accounts: ImportAccountOption[];
}

export interface JobSummaryDto {
  id: string;
  type: JobType;
  status: JobStatus;
  /** 0–100. */
  progress: number;
  /** Structured error (translatable) if failed. */
  error: TranslatableMessage | null;
  createdAt: string;
  updatedAt: string;
}

/** One row of the Settings market-data registry table (a fetched/attempted Parquet file). */
export interface MarketDataFileDto {
  id: string;
  contractSymbol: string;
  tradingDate: string;
  resolution: string;
  provider: string;
  dataset: string;
  status: MarketDataStatus;
  rowCount: number | null;
  /** Size of the Parquet file on disk in bytes, or null if not present (pending/failed/missing). */
  sizeBytes: number | null;
  /** True when bars are mid-session or from a fallback feed awaiting authoritative 1s upgrade. */
  provisional: boolean;
  error: string | null;
  fetchedAt: string | null;
  createdAt: string;
}

/** A (canonical contract, session-day) whose trades currently have no ready chart bars. */
export interface UncoveredContractDayDto {
  contractSymbol: string;
  tradingDate: string;
  /** How many trades open on this contract-day lack chart data. */
  trades: number;
}

/**
 * Coverage summary for the Settings → Data status & missing-data banner: how many
 * trades currently have no ready chart bars for their session, how many contract-days
 * are pending or provisional, and the distinct contract-days a re-sync would queue.
 */
export interface MarketDataCoverageDto {
  uncoveredTrades: number;
  pendingDays: number;
  provisionalDays: number;
  contractDays: UncoveredContractDayDto[];
}

/** A page of market-data files (server-side pagination — the registry can grow large). */
export interface MarketDataFilesPage {
  items: MarketDataFileDto[];
  /** Total rows across all pages (for the page count). */
  total: number;
  /** 1-based page index actually returned (clamped server-side). */
  page: number;
  pageSize: number;
}

/** Columns the market-data files table can be sorted on (all DB-backed). */
export type MarketDataFileSort =
  | 'contractSymbol'
  | 'tradingDate'
  | 'status'
  | 'rowCount'
  | 'fetchedAt'
  | 'createdAt';

/** One raw symbol and the canonical contract it maps to (Settings → Symbols panel). */
export interface SymbolAliasDto {
  rawSymbol: string;
  canonicalSymbol: string;
  /** Whether the raw symbol auto-decoded; false → flagged for manual review. */
  decoded: boolean;
  /** Executions stored under this raw symbol. */
  fillCount: number;
}

/** Raw symbols grouped by the canonical contract they collapse to (the download-once unit). */
export interface SymbolGroupDto {
  canonicalSymbol: string;
  aliases: SymbolAliasDto[];
  totalFills: number;
}

export interface SymbolGroupsDto {
  groups: SymbolGroupDto[];
}

/** Body to override the canonical contract a raw symbol maps to. */
export interface UpdateSymbolAliasDto {
  canonicalSymbol: string;
}

// --- External Data Providers & Ingestion Contracts --------------------------

/** Live presence/health record for an external market-data or trade-activity provider. */
export interface ConnectedProviderDto {
  /** Stable provider instance identifier (e.g. "databento-delayed", "yahoo", "csv-watcher"). */
  id: string;
  kind: ProviderKind;
  /** Human-readable provider name surfaced in Settings → Data. */
  name: string;
  /** Bar resolutions offered by a market-data provider (empty for trade-activity providers). */
  resolutions: string[];
  /** True when a market-data provider can serve the current still-open session. */
  sameDay: boolean;
  status: ProviderHealthStatus;
  statusDetail: string | null;
  lastSeenAt: string;
  /** True when last heartbeat arrived within the liveness TTL window. */
  online: boolean;
  /** Deterministic config hash for built-in providers so polling/socket daemons detect DB config changes. */
  configVersion?: string;
}

/** Decoded CME contract components attached to market-data requests for provider convenience. */
export interface DecodedContractDto {
  root: string;
  monthCode: string;
  month: number;
  year: number;
}

/**
 * One open market-data demand item returned by `GET /api/ingest/market-data/requests`.
 * Core computes the canonical symbol and exact DST-safe UTC session window once so
 * providers only need to translate the symbol for their upstream feed and fetch `[windowStartUtc, windowEndUtc]`.
 */
export interface MarketDataRequestDto {
  id: string;
  contractSymbol: string;
  symbolRoot: string;
  decoded: DecodedContractDto | null;
  tradingDate: string;
  windowStartUtc: string;
  windowEndUtc: string;
  isToday: boolean;
  /** 'missing' = no bars yet (`pending`); 'upgrade' = has provisional or coarse (>1s) bars awaiting final 1s upgrade. */
  reason: 'missing' | 'upgrade';
  currentResolution: string | null;
  currentProvisional: boolean;
}

/** One OHLCV bar submitted to `POST /api/ingest/bars`. `ts` is bar open in UTC epoch SECONDS. */
export interface IngestBarItemDto {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Payload for `POST /api/ingest/bars` — fulfills or updates one `(contractSymbol, tradingDate)`. */
export interface IngestBarsRequestDto {
  contractSymbol: string;
  tradingDate: string;
  provider: string;
  dataset?: string;
  resolution?: Resolution;
  /** True when bars are mid-session or from a fallback feed awaiting authoritative 1s upgrade. */
  provisional?: boolean;
  /** Status outcome: 'ready' (with non-empty `bars`), 'gap' (holiday/empty session), or 'failed'. */
  status?: 'ready' | 'gap' | 'failed';
  error?: string | null;
  /** Force overwrite regardless of existing finality/resolution. */
  force?: boolean;
  bars?: IngestBarItemDto[];
}

export interface IngestBarsResultDto {
  accepted: boolean;
  contractSymbol: string;
  tradingDate: string;
  status: MarketDataStatus;
  rowCount: number;
  resolution: string;
  provisional: boolean;
  reason?: string;
}

/** App settings surfaced in the Settings page. */
export interface SettingsDto {
  theme: 'light' | 'dark';
  locale: Locale;
  displayTimezone: string;
  /** Default chart bar interval (a CHART_INTERVALS key, e.g. '1s', '5m'). */
  chartInterval: string;
  /** User-configurable chart colours, per theme (candles + execution markers). */
  chartColors: ChartColors;
  /** True when `INGEST_API_KEY` is configured with a strong secret (enables external data providers). */
  ingestConfigured: boolean;
  /** Whether an AI provider key is configured (so the UI can hide AI affordances). */
  aiConfigured: boolean;
  /** Whether local voice-note transcription is enabled (so the UI can hide the mic). */
  voiceTranscriptionEnabled: boolean;
  /** Whether local text-to-speech is enabled (so the UI can hide the "Listen" button). */
  ttsEnabled: boolean;
  /** Cockpit (live session) config: session boundary, cooldown, midday check, tilt rules. */
  cockpit: CockpitSettings;
  /** R-estimation config: the MAE-derived fallback denominator for stopless trades. */
  risk: RiskSettings;
  /**
   * When true, real-time trade-activity ingestion is paused (`POST /api/ingest/fills`
   * in `live` mode no-ops). Lets the user safely purge + manually re-import without
   * live providers re-adding data, then resume. Defaults to false.
   */
  liveIngestPaused: boolean;
  /** DB-managed AI provider, models, screenshot cap, and masked API key states. */
  ai: AiSettingsDto;
  /** DB-managed local voice transcription (STT) & text-to-speech (TTS) settings. */
  voice: VoiceRuntimeConfig;
  /** DB-managed market-data timing settings. */
  marketData: MarketDataRuntimeConfig;
  /** DB-managed built-in external provider toggles, configs, and masked secrets. */
  providers: ProvidersSettingsDto;
  /** Whether the user has completed or dismissed the first-run onboarding wizard. */
  onboardingCompleted: boolean;
  /** True on a fresh install with no trades/accounts yet and onboarding not completed. */
  needsOnboarding: boolean;
  /** First-time-use product tour state (seen tracks + auto-start opt-out). */
  tour: TourSettings;
}

// --- Request bodies ---------------------------------------------------------

export interface TradesQuery {
  /** Legacy single-account filter; honored only when `accountIds` is absent. */
  accountId?: string;
  /** Multi-account filter (calendar + multi-select). Takes precedence over `accountId`. */
  accountIds?: string[];
  symbolRoot?: string;
  contractSymbol?: string;
  /**
   * Confidence filter: keep trades rated any of these levels, plus unrated trades when
   * `'unrated'` is included. Absent ⇒ no filter. Kept sorted (5…1, then 'unrated') by
   * the web so the React Query key is stable regardless of selection order.
   */
  confidence?: ConfidenceFilterValue[];
  /** Filter to trades carrying any of these strategy tag IDs. */
  strategyTagIds?: string[];
  /** When true, filter to closed trades that have zero strategy tags. */
  missingStrategyTag?: boolean;
  /**
   * Which timestamp `from`/`to` filter on. 'opened' (default) keeps the legacy
   * inclusive open-time range; 'closed' filters realized (closed) trades on
   * `closedAtUtc` with a half-open [from, to) window — used by the calendar.
   */
  dateField?: 'opened' | 'closed';
  /** ISO instant; inclusive for 'opened', half-open upper bound for 'closed'. */
  from?: string;
  to?: string;
  sortBy?: keyof TradeListItemDto;
  sortDir?: 'asc' | 'desc';
}

// --- Calendar (per-day realized P/L) ----------------------------------------

/**
 * One day's realized-P/L summary for a month-grid cell. `netPnl` is the headline
 * day P/L: each trade's net-when-available P/L (`netPnl ?? grossPnl`), summed.
 */
export interface CalendarDayCellDto {
  date: string; // YYYY-MM-DD in the display timezone
  netPnl: number;
  grossPnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
  /** Sum of the winning trades' realized P/L (≥ 0) — with lossSum, lets the UI derive profit factor over any day span. */
  profitSum: number;
  /** Sum of the losing trades' |realized P/L| (≥ 0). */
  lossSum: number;
  /** Total contracts traded that day (sum of qtyTotal). */
  volume: number;
  /** Live/open positions opened on this day and not yet closed (real-time fills). */
  openTradeCount: number;
  /**
   * The day in R, SIZE-WEIGHTED: Σ(rMultiple × qty) over the closed trades that have a
   * risk denominator; null when none do. Reads as "units of one contract's standard risk
   * won or lost", so it moves with the day's dollars — a plain sum of per-trade R does
   * not, because per-trade R divides size out. Lets the grid stay readable under "Hide P/L".
   */
  netR: number | null;
  /** Closed trades that carried an R-multiple (the coverage behind {@link CalendarDayCellDto.netR}). */
  ratedTrades: number;
  /**
   * How many of `ratedTrades` had their denominator MODELLED rather than measured
   * (`riskSource === 'estimated'`). Non-zero ⇒ the day's R leans partly on a
   * counterfactual, and the grid marks it so.
   */
  estimatedTrades: number;
}

/** A month's grid of per-day realized P/L for the selected accounts. */
export interface CalendarMonthDto {
  month: string; // YYYY-MM
  timeZone: string;
  /** Inclusive first/last dates of the rendered grid (incl. adjacent-month days). */
  gridStart: string;
  gridEnd: string;
  /** Only days with at least one closed trade in the selected accounts. */
  days: CalendarDayCellDto[];
  totalNetPnl: number;
  totalTrades: number;
  /** Month R total (size-weighted, like {@link CalendarDayCellDto.netR}); null when none. */
  totalR: number | null;
  /** How many of the in-month rated trades had a MODELLED risk denominator. */
  totalEstimatedTrades: number;
  /** Currency of the day's trades (single-currency assumption); null if none. */
  currency: string | null;
}

/** One point on the intraday cumulative realized-P/L curve (trade close). */
export interface CalendarPnlPointDto {
  time: number; // UTC epoch seconds
  cumulativePnl: number;
}

/** Aggregate stats for a single calendar day across the selected accounts. */
export interface CalendarDayStatsDto {
  netPnl: number;
  grossPnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
  /** Fraction of closed trades that were profitable (0..1). */
  winRate: number;
  /** Sum of winning trades' P/L. */
  grossProfit: number;
  /** Sum of losing trades' P/L, as a positive number. */
  grossLoss: number;
  /** grossProfit / grossLoss; null when there were no losing trades. */
  profitFactor: number | null;
  largestWin: number;
  /** Most negative trade P/L (<= 0). */
  largestLoss: number;
  /** Highest single-trade P/L across all closed trades (may be negative on an all-red day); null when no trades. */
  maxTradePnl: number | null;
  /** Lowest single-trade P/L across all closed trades (may be positive on an all-green day); null when no trades. */
  minTradePnl: number | null;
  /** Trailing consecutive wins (> 0) or losses (< 0) in close order; 0 when no trades or last trade was a scratch. */
  currentStreak: number;
  avgWin: number;
  /** Mean losing-trade P/L (<= 0). */
  avgLoss: number;
  /** Mean P/L per trade. */
  expectancy: number;
  /**
   * The day in R, SIZE-WEIGHTED: Σ(rMultiple × qty), null when no trade has a risk
   * denominator. The screen-share-safe stand-in for `netPnl` under "Hide P/L" — weighted
   * by size so it tracks the sign and shape of the dollars it replaces.
   */
  netR: number | null;
  /** Closed trades that carried an R-multiple (the coverage behind {@link CalendarDayStatsDto.netR}). */
  ratedTrades: number;
  /** How many of `ratedTrades` had a MODELLED denominator (`riskSource === 'estimated'`). */
  estimatedTrades: number;
  /** Peak of the cumulative realized-P/L curve (>= 0). */
  maxRunUp: number;
  /** Largest peak-to-trough drawdown of the cumulative curve (>= 0). */
  maxRunDown: number;
  /**
   * Excursion extremes over the day's closed trades, in account currency on the gross
   * basis (like {@link TradeStatsDto.mfeUsd}/{@link TradeStatsDto.maeUsd}). Both are
   * positive magnitudes: the single best unrealized profit any one trade reached, and the
   * single worst unrealized loss any one trade sat through — peaks of individual trades,
   * not of the cumulative curve. Null when no trade carried excursion data; it needs
   * market data, so `excursionTrades` says how many of `tradeCount` they were drawn from.
   */
  maxMfeUsd: number | null;
  /** Mean peak unrealized profit across closed trades with excursion data (gross, account currency); null when none. */
  avgMfeUsd: number | null;
  maxMaeUsd: number | null;
  /** Trades that carried excursion data (the coverage behind the two extremes). */
  excursionTrades: number;
  /** Post-exit continuation MFE extremes/mean across closed trades with post-exit data. */
  maxPostExitMfeUsd?: number | null;
  avgPostExitMfeUsd?: number | null;
  postExitTrades?: number;
  totalVolume: number;
  totalCommission: number;
  totalFees: number;
  currency: string | null;
}

/** A contract traded on the day, with its chart bars + execution markers. */
export interface CalendarContractWindowDto {
  contractSymbol: string;
  symbolRoot: string;
  /** Instrument tick size (e.g. ES = 0.25), for tick-snapped chart price scale. */
  tickSize: number;
  tradeCount: number;
  markers: ChartMarkerDto[];
  market: MarketDataWindowDto;
}

/** Full payload for the calendar day-detail view. */
export interface CalendarDayDto {
  date: string; // YYYY-MM-DD
  timeZone: string;
  /** Server-computed half-open day bounds (ISO). The trades table reuses these verbatim. */
  fromUtc: string;
  toUtc: string;
  stats: CalendarDayStatsDto;
  pnlCurve: CalendarPnlPointDto[];
  /** One per contract traded that day, sorted by trade count desc. */
  contracts: CalendarContractWindowDto[];
  /**
   * The accounts that traded that day, worst realized P/L first — the same mini-cards the
   * Cockpit's account rail shows, so the day's per-account P/L peak (trailing-drawdown
   * high-water mark) is readable after the session as well as during it.
   */
  accounts: AccountDayStateDto[];
  /** Emotion tags logged for the day, per period (empty arrays when none). */
  emotions: Record<DayPeriod, TagDto[]>;
  /** Timestamped journal notes logged for the day (newest first), independent of trades. */
  notes: DayNoteDto[];
  /** Ids of the readiness-gate checks marked done for the day (the check list itself is fetched separately). */
  readiness: string[];
  /** The day plan (set in the Cockpit pre-flight), if any — surfaces the daily intention here. */
  plan: DayPlanDto | null;
}

/**
 * One timestamped journal note on a calendar day. Day notes are keyed by the
 * display-tz calendar day (like emotions), shared across accounts — a personal
 * journal entry not tied to any single trade. Same shape as {@link TradeNoteDto}.
 */
export interface DayNoteDto {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

// --- Missed-trade quick log ----------------------------------

/** A trade the trader skipped, with an optional scored hesitation cost. */
export interface MissedTradeDto {
  id: string;
  tradingDate: string; // YYYY-MM-DD (display-tz calendar day)
  symbolRoot: string;
  direction: TradeDirection;
  /** When the setup triggered (ISO-8601 UTC); null ⇒ not scorable. */
  occurredAtUtc: string | null;
  reason: string | null;
  /** Best move the skipped trade would have offered over the window; null until scored. */
  hesitationPoints: number | null;
  hesitationUsd: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface CreateMissedTradeDto {
  tradingDate: string;
  symbolRoot: string;
  direction: TradeDirection;
  occurredAtUtc?: string | null;
  reason?: string | null;
}

export interface UpdateMissedTradeDto {
  symbolRoot?: string;
  direction?: TradeDirection;
  occurredAtUtc?: string | null;
  reason?: string | null;
}

/**
 * Result of transcribing one recorded voice note (audio in → text out). The audio
 * itself is never stored — only this transcript, which the user reviews/edits and
 * then saves as a normal trade or day note.
 */
export interface TranscriptionResultDto {
  /** The transcribed text (already trimmed; may be empty for silence). */
  text: string;
  /** Detected/used language code (e.g. 'en', 'es'), or null if unknown. */
  language: string | null;
  /** Length of the recording in seconds, as decoded by the model. */
  durationSeconds: number;
}

// --- Cockpit (live trading session) -----------------------------------------

/**
 * The trader's intent for one session day, set in the Cockpit pre-flight gate. Keyed by
 * the display-tz session day (shared across accounts, like {@link DayNoteDto}). All
 * fields optional — a plan can be as light as a bias or as full as levels + a cap.
 */
export interface DayPlanDto {
  tradingDate: string; // YYYY-MM-DD (display-tz session day)
  bias: string | null; // "long" | "short" | "neutral" | free text
  /** Self-imposed trade cap; feeds the overtrading alert. */
  maxTrades: number | null;
  focusNotes: string | null;
  /** The one skill / emotion / improvement to work on today — the day's "north star". */
  intention: string | null;
  /** Pre-flight premortem — the trader's prediction of how today could go wrong. */
  premortem: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Partial create/update of the day plan for a session day. Only the fields present
 * are written; an explicit `null` (or blank string) clears that field, while an
 * omitted field is left untouched — so each surface (pre-flight, intention banner,
 * day-view card) can edit just its slice without clobbering the rest of the plan.
 */
export interface UpsertDayPlanDto {
  bias?: string | null;
  maxTrades?: number | null;
  focusNotes?: string | null;
  intention?: string | null;
  premortem?: string | null;
}

/**
 * The trader's end-of-day wrap-up for one session day — {@link DayPlanDto}'s closing
 * mirror, written in the Cockpit "Close session" wizard. Keyed by the display-tz
 * session day (shared across accounts). `closedAt` set ⇒ the session was deliberately
 * closed; null ⇒ a draft review in progress.
 */
export interface SessionReviewDto {
  tradingDate: string; // YYYY-MM-DD (display-tz session day)
  /** The trader's free-text final note on the session. */
  reflection: string | null;
  /** Guided prompt: what went well today. */
  wentWell: string | null;
  /** Guided prompt: what to do better next time. */
  toImprove: string | null;
  /** Guided prompt: did I stick to my plan? where did I deviate? */
  followedPlan: string | null;
  /** Self-grade on discipline/execution (A best … F worst). */
  grade: SessionGrade | null;
  /**
   * Did the day's focus (the pre-flight intention) land? The trader's own read, graded
   * as the FIRST close-wizard question — this is what closes the carry-forward loop.
   * Null ⇒ not graded (or no focus was set that day).
   */
  goalMet: GoalOutcome | null;
  /** The "why" behind {@link goalMet} — a short free-text reflection on the focus. */
  goalNote: string | null;
  /** Did the trader avoid the failure they predicted in the premortem? (met = avoided it). */
  premortemHit: GoalOutcome | null;
  /** The one lesson/intention to carry into the next session (suggested in tomorrow's pre-flight). */
  carryForward: string | null;
  /** The session's single best-executed trade (SMB ritual). Null ⇒ none chosen. */
  bestTradeId: string | null;
  /**
   * The best trade's mirror: the session's worst trade — the one to learn from. Null ⇒
   * none chosen (or the trade was since deleted, which clears the link but keeps the note).
   */
  worstTradeId: string | null;
  /** What happened on {@link worstTradeId}, in the trader's own words — replayed in the next pre-flight. */
  worstTradeNote: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Partial create/update of the session review. Same semantics as
 * {@link UpsertDayPlanDto}: only present fields are written; explicit `null` (or
 * blank string) clears a field; omitted fields are left untouched — so each wizard
 * step can save just its slice.
 */
export interface UpsertSessionReviewDto {
  reflection?: string | null;
  wentWell?: string | null;
  toImprove?: string | null;
  followedPlan?: string | null;
  grade?: SessionGrade | null;
  goalMet?: GoalOutcome | null;
  goalNote?: string | null;
  premortemHit?: GoalOutcome | null;
  carryForward?: string | null;
  /** The session's best trade. A trade id sets it; explicit null clears it. */
  bestTradeId?: string | null;
  /** The session's worst trade. A trade id sets it; explicit null clears it. */
  worstTradeId?: string | null;
  /** The lesson written about the worst trade; blank or explicit null clears it. */
  worstTradeNote?: string | null;
}

/**
 * The manually-started Cockpit cooldown timer ("no trading until this runs out").
 * At most one exists; starting a new one replaces it, stopping removes it. Trades
 * opened inside the window are flagged as cooldown violations by the tilt engine.
 */
export interface ManualCooldownDto {
  startedAtUtc: string;
  endsAtUtc: string;
  /** The chosen duration in seconds (echoed so the restart control keeps the last length). */
  seconds: number;
  /**
   * Why this timer was started, attributed automatically at start time: the loudest
   * unacknowledged tilt alert of the session, or `manual_break` when there was none.
   * Never `post_close` — that reason belongs to the automatic window, not a manual timer.
   */
  reason: CooldownReason;
}

/** One trade in the live Cockpit feed — a closed trade from the session or a live open position. */
export interface CockpitTradeDto {
  id: string;
  accountId: string;
  accountIdentifier: string;
  decisionId: string | null;
  contractSymbol: string;
  symbolRoot: string;
  direction: TradeDirection;
  status: TradeStatus;
  openedAtUtc: string;
  closedAtUtc: string | null;
  qtyTotal: number;
  /** Signed current net position while open (0 once closed). */
  openQty: number;
  netPnl: number | null;
  grossPnl: number | null;
  /** R-multiple (net-based), or null when the trade has no risk denominator — powers hide-P/L mode. */
  rMultiple: number | null;
  /** Where that risk came from; `estimated` ⇒ modelled from the symbol's reference risk. */
  riskSource: RiskSource | null;
  // Excursion analytics, echoed into the feed so the close wizard can rank the
  // day's trades on execution quality, not just P/L. All null when the trade has no market
  // data — a normal, un-penalized state (see rankTradeQuality).
  /** Peak favourable excursion in currency (>= 0). */
  mfeUsd: number | null;
  /** Peak adverse excursion in currency, stored POSITIVE (>= 0) — display negates it. */
  maeUsd: number | null;
  /** Fraction of the favourable move actually captured, 0..1. */
  mfeEfficiency: number | null;
  /** Post-exit continuation MFE/MAE in currency; null when unavailable. */
  postExitMfeUsd?: number | null;
  postExitMaeUsd?: number | null;
  postExitStoppedOut?: boolean | null;
  hasCommissionData: boolean;
  currency: string;
  /** True once the trader has marked this trade reviewed in the Cockpit. */
  reviewed: boolean;
  /**
   * Planned (thought through pre-entry) vs unplanned (impulsive). Null ⇒ the trader
   * hasn't judged it — the default, and never treated as a fault.
   */
  planning: TradePlanning | null;
  /** Conviction at entry, self-rated 1–5 (5 = most confident). Null ⇒ not rated (never a fault). */
  confidence: TradeConfidence | null;

  /** True when this entry was opened AFTER the account crossed its daily stop (a rule violation). */
  violation: boolean;
  /** Strategy + emotion tags applied to the trade (for the review row). */
  tags: TagDto[];
  /** Chart screenshots attached to the trade — thumbnails shown inline in the feed row. */
  screenshots: TradeScreenshotDto[];
  /** Count of journal notes on the trade (a feed-row indicator; the notes log lives on the detail view). */
  noteCount: number;
}

/**
 * One account's P/L state for a single trading day — the mini-card shared by the Cockpit's
 * account rail (live session) and the Calendar day view (after the fact).
 */
export interface AccountDayStateDto {
  accountId: string;
  identifier: string;
  /** Realized P/L (net-when-available) for trades closed in the day/session window. */
  realizedPnl: number;
  /**
   * Highest the account's P/L stood at any point that day *with the open position counted* —
   * each trade lifted to its peak-while-open, stacked on what was banked before it. Floored
   * at 0 (the day starts flat). This is the high-water mark an intraday trailing drawdown
   * trails, so it is the number a prop-firm trailing rule measures from.
   */
  maxOpenPnl: number;
  /**
   * How many of {@link AccountDayStateDto.closedTrades} carried the market data `maxOpenPnl`
   * needs. Below the trade count the peak is a floor (data-less trades could only contribute
   * their realized P/L), and the card says so rather than implying certainty.
   */
  excursionTrades: number;
  /** Trades closed on the account in the window — the coverage denominator. */
  closedTrades: number;
  /** Effective daily loss stop: the per-account override, else the global default; null ⇒ none. */
  dailyMaxLossUsd: number | null;
  /** True when realized loss has hit the stop — the account is locked out for the session. */
  lockedOut: boolean;
}

/** Per-account live state for the session header: {@link AccountDayStateDto} + live-only flags. */
export interface CockpitAccountStateDto extends AccountDayStateDto {
  /** Whether this account's alerts are muted. */
  muted: boolean;
  /** Count of currently-open (live) positions on this account. */
  openPositions: number;
}

/**
 * A compact read-only view of one trade, for surfaces that only need to identify and
 * price it (the pre-flight's "worst trade last session" recap). Deliberately thinner
 * than {@link CockpitTradeDto} — no tags, screenshots, or live-position fields.
 */
export interface WorstTradeSummaryDto {
  id: string;
  contractSymbol: string;
  symbolRoot: string;
  direction: TradeDirection;
  closedAtUtc: string | null;
  netPnl: number | null;
  grossPnl: number | null;
  /** R-multiple (net-based), or null when the trade carried no attributed risk — powers hide-P/L mode. */
  rMultiple: number | null;
  currency: string;
}

/**
 * The worst trade of the most recent CLOSED session, replayed at the top of the next
 * session's pre-flight — the deliberate counterweight to the best-trade ritual: read
 * yesterday's mistake back before the first entry of today (carry-forward
 * loop). Assembled from that day's review; null when no earlier session named one.
 */
export interface PreviousWorstTradeDto {
  /** The session day that named it (YYYY-MM-DD) — always earlier than the current session. */
  tradingDate: string;
  /** What the trader wrote at the close. Null ⇒ they picked a trade but left the note blank. */
  note: string | null;
  /** The trade itself; null when it has since been deleted (the note still stands). */
  trade: WorstTradeSummaryDto | null;
  /** The trade's own journal notes (newest first) — the in-the-moment record, if any. */
  tradeNotes: TradeNoteDto[];
}

/**
 * The full live-session payload for the Cockpit page: the session window, the
 * pre-flight journal (plan, readiness, emotions), the trade feed, running stats,
 * and per-account risk state. Re-fetched on each `trade.*` SSE event.
 */
export interface CockpitSessionDto {
  tradingDate: string; // YYYY-MM-DD (session start date, display tz)
  timeZone: string;
  fromUtc: string;
  toUtc: string;
  /** Session-reset hour in effect (0 ⇒ calendar day). */
  resetHour: number;
  plan: DayPlanDto | null;
  /** The configured readiness checklist (the list itself), ordered. */
  readinessChecks: ReadinessCheckDto[];
  /** Ids of the readiness checks ticked for this session. */
  readinessDone: string[];
  /** Emotion tags logged for the session, per period. */
  emotions: Record<DayPeriod, TagDto[]>;
  /** Timestamped journal notes logged for the session day (newest first), independent of trades. */
  notes: DayNoteDto[];
  /** Trades closed in the window + any currently-open positions, newest activity first. */
  trades: CockpitTradeDto[];
  /** Running session stats over the closed trades (reuses the calendar-day stat block). */
  stats: CalendarDayStatsDto;
  /** Accounts with activity this session, with their risk state. */
  accounts: CockpitAccountStateDto[];
  /** Tilt-engine alerts raised this session, newest first (drives the banner + history). */
  alerts: CockpitAlertDto[];
  /** Echoed Cockpit settings the page needs (cooldown timer, midday nudge). */
  cooldownSec: number;
  /** Warm-up gate for the cooldown clock: show only after this many closed trades (0 ⇒ no gate). */
  cooldownMinTrades: number;
  /** Minutes of trading inactivity that resets the warm-up trade count (0 ⇒ never reset). */
  cooldownResetBreakMin: number;
  middayCheckTime: string;
  /** Currency of the session's trades (single-currency assumption); null when none. */
  currency: string | null;
  /** The manually-started cooldown timer, if one is currently running (never an expired one). */
  manualCooldown: ManualCooldownDto | null;
  /** The end-of-day wrap-up (draft or closed), if the trader has started one. */
  review: SessionReviewDto | null;
  /** Session-label tags applied to this session day (close-session wizard). */
  sessionTags: TagDto[];
  /** carryForward of the most recent closed review before this session — surfaced in pre-flight. */
  previousCarryForward: string | null;
  /**
   * The worst trade named by the most recent closed session before this one, with the
   * lesson written about it — replayed as a pre-flight step so the day opens on a
   * reminder of what not to repeat. Null when no earlier session named one.
   */
  previousWorstTrade: PreviousWorstTradeDto | null;
  /**
   * The focus set in this session's WEEKLY review, if any — surfaced in
   * pre-flight as a "use as intention" hint alongside {@link previousCarryForward}, so the
   * week's one focus pre-populates each day. Null when no weekly focus is set.
   */
  weeklyFocus: string | null;
  /** The trader's active if-then implementation intentions, rehearsed in pre-flight. */
  ifThens: IfThenPlanDto[];
  /**
   * A historically-frequent tilt pattern the trader AVOIDED today despite the conditions
   * for it (exception journaling) — the close wizard asks what they did
   * instead. The alert type of the avoided pattern, or null when there's nothing to ask
   * (no frequent pattern was notably dodged, or it was already answered today).
   */
  exceptionPrompt: CockpitAlertType | null;
  /**
   * Machine-scored process for the session — the objective
   * process-vs-outcome counterpart to the self-grade. Null when there isn't enough
   * activity to score (no closed trades, or no component applies). Computed on read.
   */
  executionScore: ExecutionScoreDto | null;
}

/** One scored dimension of the execution score. Only APPLICABLE components appear. */
export interface ExecutionScoreComponentDto {
  key: ExecutionComponentKey;
  /** 0–100 for this dimension (rounded). */
  score: number;
  /** Relative weight in the overall mean (transparency; higher = counts more). */
  weight: number;
}

/**
 * Auto-computed execution score for a session — process quality from data already in
 * the DB, split from P/L outcome. `score` is the weighted mean (0–100) of the
 * {@link components} that applied; `grade` is its A–F letter. Missing stops are a
 * style, so `stopRespected` is scored ONLY over trades that had a stop and is simply
 * absent otherwise — never a demerit (style-neutral rule).
 */
export interface ExecutionScoreDto {
  score: number; // 0–100 weighted mean of the applicable components
  grade: SessionGrade; // A (best) … F, derived from score
  components: ExecutionScoreComponentDto[]; // applicable only, canonical order
}

/** Headline metrics for one week — the figures the weekly review deltas against last week. */
export interface WeeklyMetricsDto {
  netPnl: number;
  tradeCount: number;
  /** wins / (wins + losses), a 0–1 fraction; 0 when nothing was decided. */
  winRate: number;
  profitFactor: number | null;
  expectancy: number;
  /** Mean daily process score across the week's trading days; null when none scored. */
  avgExecutionScore: number | null;
}

/** A strategy-tag setup's week performance — the best/worst rows of the weekly review. */
export interface WeeklySetupDto {
  label: string; // the tag name
  netPnl: number;
  expectancy: number;
  tradeCount: number;
}

/**
 * The weekly review ritual payload. Everything except the stored,
 * editable fields (`focus`, `focusGrade`, `notes`, `closedAt`) is COMPUTED on read:
 * this-week-vs-last-week deltas, the daily goal-grade tally, best/worst setup, and the
 * average process score. `priorFocus` is last week's stored focus — what `focusGrade`
 * grades — closing the weekly loop the way the daily goal grade closes the daily one.
 */
export interface WeeklyReviewDto {
  weekStart: string; // "YYYY-MM-DD" — the week-start (Sunday) date, display tz
  fromUtc: string; // week window start (inclusive), for reference / AI scoping
  toUtc: string; // week window end (exclusive)
  currency: string | null;
  thisWeek: WeeklyMetricsDto;
  lastWeek: WeeklyMetricsDto;
  /** Distinct session days with ≥1 closed trade this week. */
  tradingDays: number;
  /** How the week's daily focus grades landed (from each day's SessionReview.goalMet). */
  goalTally: { met: number; partial: number; missed: number };
  bestSetup: WeeklySetupDto | null;
  worstSetup: WeeklySetupDto | null;
  /** Last week's stored focus — the thing `focusGrade` grades. Null when none was set. */
  priorFocus: string | null;
  // --- stored, editable ---
  /** This week's one focus — pre-populates each day's Cockpit intention. */
  focus: string | null;
  /** How the PRIOR week's focus turned out (grades {@link priorFocus}). */
  focusGrade: GoalOutcome | null;
  notes: string | null;
  closedAt: string | null;
}

/**
 * Partial create/update of the weekly review. Same semantics as the session-review
 * upsert: only present fields are written; explicit `null`/blank clears; omitted is
 * left untouched.
 */
export interface UpsertWeeklyReviewDto {
  focus?: string | null;
  focusGrade?: GoalOutcome | null;
  notes?: string | null;
}

/**
 * A first-class recurring mistake (leak register). The lifecycle fields are
 * stored; `costUsd` / `occurrences` / `lastOccurrenceAt` are COMPUTED on read over the
 * requested window from the tilt alerts of this leak's `type` — the summed realized P/L of
 * the distinct trades those alerts flagged ("cooldown violations: −$4,120 this quarter").
 * A `type` of null is a manual leak the trader tracks by hand (no auto cost / lifecycle).
 */
export interface LeakDto {
  id: string;
  type: CockpitAlertType | null;
  title: string;
  status: LeakStatus;
  correction: string | null;
  cleanWeeksRequired: number;
  verifiedFixedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Summed realized net P/L of the distinct offending trades in the window (a cost ⇒ negative). */
  costUsd: number;
  /** Count of alerts of this type in the window (0 for a manual leak). */
  occurrences: number;
  lastOccurrenceAt: string | null;
  currency: string | null;
}

/** A recurring tilt pattern not yet tracked as a leak — offered for one-click adoption. */
export interface LeakSuggestionDto {
  type: CockpitAlertType;
  occurrences: number;
  costUsd: number;
  currency: string | null;
}

export interface CreateLeakDto {
  title: string;
  /** The tilt category to track; omit/null for a manual leak. */
  type?: CockpitAlertType | null;
}

/** Partial update — only present fields are written (title/type/status/correction/threshold). */
export interface UpdateLeakDto {
  title?: string;
  type?: CockpitAlertType | null;
  status?: LeakStatus;
  correction?: string | null;
  cleanWeeksRequired?: number;
}

/**
 * One alert raised by the tilt engine during a live session. `message` is a
 * TranslatableMessage rendered in the user's locale (the rule supplies the data —
 * counts, dollar amounts, seconds). `accountId` null ⇒ cross-account.
 */
export interface CockpitAlertDto {
  id: string;
  tradingDate: string; // YYYY-MM-DD (display-tz session day)
  accountId: string | null;
  accountIdentifier: string | null;
  type: CockpitAlertType;
  severity: CockpitAlertSeverity;
  message: TranslatableMessage;
  tradeId: string | null;
  /** Decision id of the trade that triggered this alert (null for state-based / ungrouped alerts). */
  decisionId: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  /**
   * The trader's own pre-committed response for this alert's trigger (if-then), resolved from the active {@link IfThenPlanDto}s — shown beneath the alert so
   * the intervention fires in their own words. Null when no if-then covers this type.
   */
  ifThenResponse: string | null;
}

/** Batch-acknowledge multiple cockpit alerts in one request (e.g. a grouped decision banner). */
export interface AcknowledgeAlertsBatchDto {
  ids: string[];
}

/**
 * A standing implementation intention: when a tilt alert of `trigger`
 * fires, the Cockpit surfaces this `response`. Persistent config, managed in Settings and
 * rehearsed in pre-flight.
 */
export interface IfThenPlanDto {
  id: string;
  trigger: CockpitAlertType;
  response: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateIfThenPlanDto {
  trigger: CockpitAlertType;
  response: string;
}

/** Partial update — only present fields are written (trigger/response/active). */
export interface UpdateIfThenPlanDto {
  trigger?: CockpitAlertType;
  response?: string;
  active?: boolean;
}

/**
 * A solution-focused exception note: what the trader did instead on a day a
 * historically-frequent tilt pattern didn't fire. Accumulates into the pre-flight
 * best-practices checklist.
 */
export interface ExceptionNoteDto {
  id: string;
  tradingDate: string;
  patternType: CockpitAlertType;
  prompt: string;
  answer: string;
  createdAt: string;
}

export interface SaveExceptionDto {
  tradingDate: string; // the session day the exception belongs to
  patternType: CockpitAlertType;
  /** The exact question shown (stored so the checklist reads back cleanly). */
  prompt: string;
  answer: string;
}

// --- Analytics / reports ----------------------------------------------------

/**
 * Filters every analytics query shares. Reports aggregate CLOSED trades only, over
 * a half-open [from, to) window on close time, across the selected accounts (empty
 * ⇒ all). `net` toggles net-when-available vs gross-only P/L.
 */
export interface AnalyticsQuery {
  accountIds?: string[];
  symbolRoot?: string;
  contractSymbol?: string;
  from?: string;
  to?: string;
  net?: boolean;
  /**
   * The statistical unit. 'trade' (default) counts per-account trade rows;
   * 'decision' merges copy-fleet members into one observation each, so win rate,
   * expectancy, streaks etc. use the honest sample size (a decision mirrored across
   * N accounts is one decision, not N trades). The account breakdown always stays
   * per-trade — it is inherently a per-account question.
   */
  unit?: 'trade' | 'decision';
  /**
   * P/L denomination for the report's money figures. 'currency' (default) is account
   * dollars; 'points' and 'ticks' divide each trade's figures by its point value (and
   * tick size) so performance reads in instrument-native units that don't scale with
   * position value — normalizing across account sizes. Single-instrument assumption,
   * like the currency handling (summing points across instruments is journal convention).
   */
  denom?: 'currency' | 'points' | 'ticks';
  /** Combinable page-wide report filters (multi-select; '__untagged__' matches null/empty). */
  playbookIds?: string[];
  strategyTagIds?: string[];
  emotionTagIds?: string[];
  directions?: TradeDirection[];
  sessions?: ('premarket' | 'rth' | 'overnight')[];
  hours?: number[];
  daysOfWeek?: number[];
  plannings?: (TradePlanning | '__untagged__')[];
  confidences?: ConfidenceFilterValue[];
  exitTypes?: (ExitType | '__untagged__')[];
  dayTypes?: string[];
  econDays?: string[];
  durationBuckets?: string[];
}

/** Overview scorecard + equity/drawdown curve + P/L distribution for the filter. */
export interface AnalyticsSummaryDto {
  stats: StatBlock;
  equity: EquityPoint[];
  histogram: HistogramBucket[];
  /**
   * R-multiple distribution over trades with attributed risk (bucket `netPnl` is
   * the summed R). Empty when nothing in the filter carries risk — quietly partial.
   */
  rHistogram: HistogramBucket[];
  /**
   * Sweeney MAE / stop analysis (§4.2): winners' vs losers' per-contract adverse heat
   * and a data-derived stop distance. Null when neither outcome side has enough trades
   * with market data — quietly partial, like the R distribution.
   */
  maeStop: MaeStopAnalysis | null;
  /**
   * Sequence-rule what-if (§4.4): dollar impact of stopping rules replayed over the
   * period's trading days, plus expectancy by within-day trade ordinal. Null below the
   * minimum sample — quietly partial, like the other cheap-analytics blocks.
   */
  sequence: SequenceAnalysis | null;
  /**
   * Decision-level Monte Carlo (§4.5): resampled outcome / drawdown / streak bands and
   * whether the worst actually experienced is within normal variance. Always computed on
   * decision units (denominator rule); null below the minimum decision count.
   */
  monteCarlo: MonteCarloResult | null;
  /**
   * Per-setup E-ratio curves (§4.8): ATR-normalized entry edge (favorable ÷ adverse
   * excursion) over holding time, per playbook + an untagged bucket. Empty array when
   * no setup+horizon clears the minimum sample with market data — quietly partial.
   */
  eRatio: ERatioAnalysis;
  /**
   * CUSUM / rolling-expectancy edge-decay panel (§4.8): cumulative deviation from the opening
   * baseline + trailing expectancy over decisions in close order, with change points attributed
   * to a faded edge vs a day-type regime shift. Always decision-level; null below the min sample.
   */
  edgeDecay: EdgeDecayResult | null;
  /** Currency of the trades (single-currency assumption); null when there are none. */
  currency: string | null;
}

/** One report breakdown: the dimension and its per-group stat blocks (unsorted). */
export interface AnalyticsBreakdownDto {
  dimension: BreakdownDimension;
  /** Present when a 2-level nested breakdown was requested. */
  secondaryDimension?: BreakdownDimension | null;
  groups: GroupStat[];
  currency: string | null;
}

// --- AI analysis ------------------------------------------------------------

/** One headed group of bullet points in an AI analysis (the structured "card"). */
export interface AiAnalysisSectionDto {
  heading: string;
  points: string[];
}

/**
 * A persisted AI analysis of a scope (one trade, a day, an account, or a report
 * window). `summary` is prose; `sections` is the skimmable card; `topPriority` is
 * the single most important thing to change. The model writes these in the user's
 * locale — only the UI chrome is translated.
 */
export interface AiAnalysisDto {
  id: string;
  scopeType: AiScopeType;
  scopeKey: string;
  provider: string;
  model: string;
  /** Markdown body (current format). Older rows fall back to summary/sections/topPriority. */
  content: string | null;
  summary: string | null;
  sections: AiAnalysisSectionDto[];
  topPriority: string | null;
  /** Usage + estimated cost of the run (null on older rows or when unknown). */
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  createdAt: string; // ISO-8601 UTC
}

/**
 * AI-proposed tags/setup for one trade (auto-tagging demoted to propose+confirm).
 * The model may only choose from the trader's EXISTING taxonomy — suggestions map back to real
 * tag/playbook rows here; the UI shows them as one-click chips and NOTHING is applied until the
 * trader accepts. Empty arrays / null mean "nothing confidently suggested".
 */
export interface AiTagSuggestionDto {
  strategyTags: TagDto[];
  emotionTags: TagDto[];
  playbook: { id: string; name: string; color: string | null } | null;
  /** One short sentence on why, in the user's locale (or null). */
  rationale: string | null;
}

/**
 * One server-sent event from a streaming AI endpoint (analysis or chat). `delta`
 * appends text; `done` finalizes with the persisted id + usage; `error` carries a
 * translatable code. Transport shape (not stored), shared by API + web.
 */
export type AiStreamEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      id: string;
      model: string;
      tokensIn: number | null;
      tokensOut: number | null;
      costUsd: number | null;
    }
  | { type: 'error'; code: string; data?: Record<string, unknown> };

/** One message in a persisted AI chat. */
export interface AiMessageDto {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  createdAt: string;
}

/** A persisted AI chat conversation for a scope (or "global"). */
export interface AiConversationDto {
  id: string;
  scopeType: AiScopeType;
  scopeKey: string;
  provider: string;
  model: string;
  createdAt: string;
  messages: AiMessageDto[];
}

/**
 * Send a chat message. Omit `conversationId` to start a new thread; `scopeKey` +
 * filter fields ground scoped chats (ignored for the global scope, which uses tools).
 */
export interface AiChatRequest {
  scopeType: AiScopeType;
  scopeKey?: string;
  conversationId?: string;
  message: string;
  model?: string;
  accountIds?: string[];
  symbolRoot?: string;
  from?: string;
  to?: string;
  net?: boolean;
}

/**
 * Request to run (or return the latest cached) AI analysis for a scope. `scopeKey`
 * identifies a trade (trade id) or day (YYYY-MM-DD); account/report scopes derive
 * their key from the analytics filter. `force` bypasses the cache and re-runs.
 */
export interface AiAnalyzeRequest {
  scopeType: AiScopeType;
  scopeKey?: string;
  accountIds?: string[];
  symbolRoot?: string;
  from?: string;
  to?: string;
  net?: boolean;
  force?: boolean;
  /** Optional model override; must be one of the provider's available models. */
  model?: string;
}

/** One selectable model for the active provider. */
export interface AiModelOption {
  id: string;
  label: string;
  /** Whether this model accepts chart screenshots (image input). */
  vision: boolean;
}

/** The active AI provider's selectable models, default, and per-provider catalog for Settings → AI. */
export interface AiModelsDto {
  provider: string;
  defaultModel: string;
  models: AiModelOption[];
  catalog?: Record<AiProviderId, { defaultModel: string; models: AiModelOption[] }>;
}

export interface UpdateSettingsDto {
  theme?: 'light' | 'dark';
  locale?: Locale;
  displayTimezone?: string;
  chartInterval?: string;
  chartColors?: ChartColors;
  /** Pause/resume real-time trade-activity ingestion. */
  liveIngestPaused?: boolean;
  /** Full Cockpit config (like chartColors); re-merged + clamped over the current values server-side. */
  cockpit?: CockpitSettings;
  /** Full R-estimation config; re-merged + clamped over the current values server-side. */
  risk?: RiskSettings;
  /** Partial AI config + optional API key updates (string to set, null/"" to clear). */
  ai?: UpdateAiSettingsDto;
  /** Partial voice STT/TTS runtime config. */
  voice?: UpdateVoiceSettingsDto;
  /** Partial market-data runtime config. */
  marketData?: UpdateMarketDataSettingsDto;
  /** Partial built-in provider toggles, configs, and optional secrets. */
  providers?: UpdateProvidersSettingsDto;
  /** Mark the first-run onboarding wizard completed or reset it to re-run. */
  onboardingCompleted?: boolean;
  /** Partial first-time-use product tour update (seen tracks or opt-out flag). */
  tour?: Partial<TourSettings>;
}

export type { IngestFillMode };

export interface MarketDataFilesQuery {
  /** 1-based page index. Defaults to 1; clamped server-side. */
  page?: number;
  /** Rows per page. Defaults to 25; clamped to [1, 100] server-side. */
  pageSize?: number;
  sortBy?: MarketDataFileSort;
  sortDir?: 'asc' | 'desc';
}

// --- Trade reconciliation -------------------------------------------------
// A trade hangs "open" when its net position never returns to flat. The usual
// cause is symbol-format drift: the same contract arrives spelled two ways
// (e.g. `MESM6.CME` vs `MESM26_FUT_CME`), so the open and its close net under
// different contract-symbol strings and never cancel. Reconciliation either
// re-keys the drifted executions onto the open trade's symbol (so they net on
// recompute) or, as a fallback, injects one synthetic closing fill.

/**
 * A group of executions found on the same account that decode to the SAME
 * canonical contract as the stuck-open trade but are stored under a DIFFERENT
 * raw `contractSymbol` — the signature of symbol drift. Re-keying these onto the
 * trade's symbol lets the engine net them against the open position.
 */
export interface ReconcileCandidateDto {
  /** The raw (drifted) contract symbol these executions are stored under. */
  contractSymbol: string;
  /** Canonical form — identical to the open trade's canonical (proves it's the same contract). */
  canonicalSymbol: string;
  executionIds: string[];
  numExecutions: number;
  /** Signed net quantity these executions contribute (buy +, sell −). */
  netSignedQty: number;
  firstExecUtc: string;
  lastExecUtc: string;
  /** True when the net opposes the open position (i.e. merging reduces it toward flat). */
  offsetsPosition: boolean;
  /** True when these executions currently belong to a trade carrying notes/screenshots/tags. */
  fromTradeHasAnnotations: boolean;
}

export interface ReconcileDiagnosisDto {
  trade: {
    id: string;
    key: string;
    accountId: string;
    accountIdentifier: string;
    contractSymbol: string;
    canonicalSymbol: string;
    symbolRoot: string;
    direction: TradeDirection;
    /** Signed current net position (e.g. +2 long, −3 short). */
    openQty: number;
    openedAtUtc: string;
    numExecutions: number;
    avgEntry: number;
  };
  /** Drift candidates: same canonical contract, different raw symbol, same account. */
  candidates: ReconcileCandidateDto[];
  /** Net position if every offsetting candidate were merged (0 = would fully flatten). */
  projectedOpenQty: number;
}

/** Re-key the listed executions onto the open trade's contract symbol, then recompute. */
export interface ReconcileRekeyRequest {
  action: 'rekey';
  executionIds: string[];
}

/** Inject one synthetic offsetting fill at the given price/time, then recompute. */
export interface ReconcileManualCloseRequest {
  action: 'manualClose';
  /** Real exit price for the offsetting fill. */
  exitPrice: number;
  /** ISO-8601 UTC; defaults to now server-side when omitted. */
  exitTimeUtc?: string;
}

export type ReconcileRequest = ReconcileRekeyRequest | ReconcileManualCloseRequest;

/**
 * Read-only blast-radius preview for purging an account's records on or after a
 * cutoff. Trades are derived, so the purge deletes the underlying executions and
 * recomputes — this counts what that will remove before the user confirms.
 */
export interface ReconcilePurgePreviewDto {
  accountId: string;
  /** Cutoff instant (UTC ISO); deletes executions with execTimeUtc >= this. */
  fromUtc: string;
  executionsToDelete: number;
  /** Trades opened on/after the cutoff — removed entirely. */
  tradesToDelete: number;
  /** Trades opened before the cutoff but with a fill on/after it — truncated (may reopen). */
  tradesStraddling: number;
  earliestDeletedUtc: string | null;
  latestDeletedUtc: string | null;
}

/** Permanently delete an account's executions on/after the cutoff, then recompute. */
export interface ReconcilePurgeRequest {
  accountId: string;
  fromUtc: string;
}

/** One economic-calendar event, serialized for the client. */
export interface EconEventDto {
  id: string;
  /** Event instant, ISO-8601 UTC. */
  realDateUtc: string;
  /** ET calendar day "YYYY-MM-DD" the event is attributed to (join key to trades). */
  tradingDate: string;
  country: string; // CA / CN / EU / GB / JP / US
  importance: 'high' | 'medium';
  typeId: number;
  title: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  revision: string | null;
}

/** One session's day-type classification. */
export interface DayTypeDto {
  tradingDate: string;
  contract: string;
  open: number;
  high: number;
  low: number;
  close: number;
  priorClose: number | null;
  rangePoints: number;
  netMovePoints: number;
  trueRange: number;
  closeLocation: number;
  efficiencyRatio: number;
  structure: 'trend' | 'range' | 'chop';
  volRegime: 'low' | 'normal' | 'high' | null;
  atrPercentile: number | null;
  gapPoints: number | null;
  gapAtr: number | null;
  gapClass: 'gapUp' | 'gapDown' | 'flat' | null;
  econHigh: number;
  econMed: number;
  econFlags: string[];
}

/** Result / health of the last (or a just-run) FinancialJuice calendar sync. */
export interface EconCalendarSyncStatusDto {
  /** ISO timestamp of the last sync attempt, or null if never run. */
  lastSyncedAt: string | null;
  /** Whether that attempt stored fresh data. */
  ok: boolean;
  /** Events kept after the last successful sync. */
  eventCount: number;
  /** Human-readable failure reason when `ok` is false. */
  reason: string | null;
}
