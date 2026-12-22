import type { Side, TradeDirection, TradeStatus } from './enums';

/**
 * Contract specification needed to turn price differences into money. Sourced
 * from the `instrument` table (seeded). `pointValue` is $ per 1.0 price move per
 * contract (ES = 50); `tickSize` is the minimum price increment (ES = 0.25).
 */
export interface InstrumentSpec {
  symbolRoot: string; // "ES"
  pointValue: number; // 50
  tickSize: number; // 0.25
  currency: string; // "USD"
}

/**
 * The canonical, engine-ready execution (one fill). The reconstruction engine
 * consumes arrays of these — it is intentionally self-contained (carries its own
 * instrument spec) so it has no database or lookup dependency.
 *
 * Timestamps are ISO-8601 UTC strings ending in `Z`. The execution is normalized
 * to UTC at the import boundary — the engine never sees local time.
 */
export interface EngineExecution {
  /** Stable identity of the execution row — links into `trade_execution`. */
  id: string;
  accountId: string;
  /** Full contract symbol, e.g. "ESM26" — the netting key (with account). */
  contractSymbol: string;
  /** Root used to resolve the instrument spec, e.g. "ES". */
  symbolRoot: string;
  side: Side;
  /** Always positive; direction is carried by `side`. */
  qty: number;
  price: number;
  /** ISO-8601 UTC, e.g. "2026-03-16T13:31:05.250Z". */
  execTimeUtc: string;
  commission?: number;
  fees?: number;
  /**
   * Deterministic tie-break for executions sharing an exact timestamp. The
   * importer assigns a monotonic sequence in source order; the engine sorts by
   * (execTimeUtc, seq, id) so reconstruction is fully deterministic.
   */
  seq?: number;
  pointValue: number;
  tickSize: number;
}

/**
 * One interval of constant position during a trade, used to mark the position to
 * market against bars for MFE/MAE. `position` is signed (long > 0,
 * short < 0); `avgPrice` is the running average entry of the open position during
 * the interval. The final closing execution (position → 0) produces no segment.
 */
export interface PositionSegment {
  fromUtc: string;
  /** End of the interval (next execution time), or null for an open trade's tail. */
  toUtc: string | null;
  position: number;
  avgPrice: number;
}

/**
 * A reconstructed flat-to-flat trade. Derived, never ingested — rebuilt whenever
 * an account's executions change. P/L is realized via average-cost accounting so
 * it is correct even across scale-ins/outs and direction flips.
 */
export interface ReconstructedTrade {
  /**
   * Deterministic identity for upsert: `${accountId}|${contractSymbol}|${openExecutionId}`
   * where openExecutionId is the id of the execution (fill) that opened the trade.
   * Anchoring on the opening fill's stable id — rather than a positional index —
   * keeps a trade's identity unchanged when later imports backfill earlier fills,
   * so user annotations linked to the trade survive routine re-imports. The key
   * only changes (and the trade is replaced) when the opening fill itself changes.
   */
  key: string;
  accountId: string;
  contractSymbol: string;
  symbolRoot: string;
  /** Direction out of flat (the side that opened the position). */
  direction: TradeDirection;
  status: TradeStatus;
  openedAtUtc: string;
  /** Execution time that returned the position to flat; null while open. */
  closedAtUtc: string | null;
  /** Peak absolute position reached during the trade — the intuitive "size". */
  qtyTotal: number;
  /** Volume-weighted average price of entries (initial-direction side). */
  avgEntry: number;
  /** Volume-weighted average price of exits; null while open. */
  avgExit: number | null;
  /**
   * Realized P/L in *point-contracts* (Σ priceDiff × closedQty), via average-cost.
   * This convention keeps `grossPnl === pnlPoints × pointValue` exact and makes
   * MFE/MAE efficiency unit-consistent. For a 1-lot trade it equals the price move.
   * Null while open.
   */
  pnlPoints: number | null;
  /** Realized P/L in ticks (`pnlPoints / tickSize`); null while open. */
  pnlTicks: number | null;
  /** Realized gross P/L in account currency (`pnlPoints * pointValue`); null while open. */
  grossPnl: number | null;
  /** Gross minus commissions+fees. Null while open OR when no commission data present. */
  netPnl: number | null;
  /** Whether any execution carried commission/fees — drives gross-only display. */
  hasCommissionData: boolean;
  totalCommission: number;
  totalFees: number;
  durationSec: number | null;
  numExecutions: number;
  numEntries: number;
  numExits: number;
  /** True if the position crossed through zero mid-trade (a flip). Rare for RTH. */
  flipped: boolean;
  /** Executions composing this trade, in time order — powers the detail view. */
  executionIds: string[];
  /** Signed running position immediately after each execution, aligned with `executionIds`. */
  runningPositions: number[];
  /** Intervals of constant position, for MFE/MAE marking against bars. */
  positionSegments: PositionSegment[];
}

/** A single OHLCV bar. Timestamp is the bar's open time, UTC epoch ms. */
export interface Bar {
  /** Bar open time as UTC epoch milliseconds. */
  timeUtcMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Maximum favorable / adverse excursion over a trade's hold. "Favorable"
 * and "adverse" are relative to the position's direction; values are reported as
 * positive magnitudes in points and account currency.
 */
export interface ExcursionResult {
  mfePoints: number;
  maePoints: number;
  mfeUsd: number;
  maeUsd: number;
  /**
   * Captured vs available favorable move: realized pnlPoints / mfePoints, clamped
   * to [0, 1]. Null when there was no favorable excursion (mfePoints ≈ 0) or the
   * trade is open. A measure of how much of the best move was captured.
   */
  mfeEfficiency: number | null;
  /**
   * Risk-constrained "best achievable exit" P/L, in point-contracts
   * and account currency — the reachable ideal, unlike the raw MFE top which requires
   * exiting at the exact high. Modelled as a trailing exit: the exit floats up with the
   * position's peak favorable mark and triggers when price retraces from that peak by
   * more than `cap = max(actual MAE, initial planned risk)`. If the hold never retraces
   * that far, the exit rides to the final peak (= MFE). Compare against realized P/L for
   * "give-back vs the disciplined ideal". Null when there was no market data OR no cap to
   * trail by (no MAE and no attributed risk), and floored at 0 (a purely adverse trade
   * would be exited immediately). Gross basis, like mfeUsd.
   */
  bestExitPoints: number | null;
  bestExitUsd: number | null;
  /** Number of bars marked — 0 means market data was unavailable for the window. */
  barsConsidered: number;
}

/**
 * Post-exit excursion measured from the final closing exit price, scaled by the
 * contracts held at final exit (`lastExitQty`), stopping early if price hits the
 * effective protective stop before the session cutoff.
 */
export interface PostExitExcursionResult {
  postExitMfePoints: number | null;
  postExitMaePoints: number | null;
  postExitMfeUsd: number | null;
  postExitMaeUsd: number | null;
  /** UTC epoch ms of the bar that achieved `postExitMfePoints` (> 0); null if 0 or no bars. */
  postExitMfeAtUtcMs: number | null;
  /** True if price reached `stopPrice` before the session cutoff. */
  postExitStoppedOut: boolean | null;
  /** UTC epoch ms when `stopPrice` was hit; null if not stopped out. */
  postExitStoppedAtUtcMs: number | null;
  /** Number of post-exit bars scanned before stop-out or cutoff. */
  barsConsidered: number;
}
