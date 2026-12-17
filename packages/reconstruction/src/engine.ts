import type {
  EngineExecution,
  ReconstructedTrade,
  PositionSegment,
  TradeDirection,
} from '@trading-journal/shared';
import { PRECISION, round } from './money';

/**
 * Trade reconstruction engine — the algorithmic core of the platform.
 *
 * Turns raw executions (fills) into flat-to-flat trades using average-cost
 * position accounting. Properties guaranteed:
 *  - Deterministic & idempotent: re-running over the same executions yields
 *    byte-identical trades (stable keys, stable ordering).
 *  - Per-account, time-ordered: executions are netted per (account, contract)
 *    over the union of the account's executions in execution-time order, so
 *    scale-ins/outs net correctly regardless of import batch.
 *  - Recompute-on-change: callers re-run this whenever an account changes.
 *
 * A trade is a maximal flat-to-flat round trip: the position leaves flat, may
 * scale in/out and even flip direction (cross through zero in one fill), and the
 * trade ends only when the position returns exactly to flat. This matches the
 * scope's definition ("flat → open … → flat again … and may flip direction").
 */

interface NormalizedExecution extends EngineExecution {
  epochMs: number;
  signedQty: number;
}

interface PositionMark {
  timeUtc: string;
  position: number;
  avgPrice: number;
}

interface OpenTradeState {
  accountId: string;
  contractSymbol: string;
  symbolRoot: string;
  pointValue: number;
  tickSize: number;
  /** Stable identity anchor: the id of the execution that opened this trade. */
  openExecutionId: string;
  direction: TradeDirection;
  openedAtUtc: string;
  // Running position accounting (reused for MFE/MAE segments):
  position: number;
  avgPrice: number;
  realizedPnlPoints: number; // point-contracts (Σ priceDiff × closedQty)
  peakAbsPosition: number;
  // By-side aggregates (relative to the trade's initial direction):
  entryQty: number;
  entryNotional: number;
  exitQty: number;
  exitNotional: number;
  numEntries: number;
  numExits: number;
  // Commissions:
  totalCommission: number;
  totalFees: number;
  hasCommissionData: boolean;
  // Links / marks:
  executionIds: string[];
  runningPositions: number[];
  marks: PositionMark[];
  flipped: boolean;
  lastExecTimeUtc: string;
}

/** Realized P/L in point-contracts when closing `qtyClosed` of a position. */
function realizedPoints(prevPosition: number, avgPrice: number, fillPrice: number, qtyClosed: number): number {
  // Long: profit when fill > avg. Short: profit when fill < avg.
  const direction = prevPosition > 0 ? 1 : -1;
  return direction * (fillPrice - avgPrice) * qtyClosed;
}

function startTrade(exec: NormalizedExecution, openExecutionId: string): OpenTradeState {
  const direction: TradeDirection = exec.signedQty > 0 ? 'long' : 'short';
  return {
    accountId: exec.accountId,
    contractSymbol: exec.contractSymbol,
    symbolRoot: exec.symbolRoot,
    pointValue: exec.pointValue,
    tickSize: exec.tickSize,
    openExecutionId,
    direction,
    openedAtUtc: exec.execTimeUtc,
    position: 0,
    avgPrice: 0,
    realizedPnlPoints: 0,
    peakAbsPosition: 0,
    entryQty: 0,
    entryNotional: 0,
    exitQty: 0,
    exitNotional: 0,
    numEntries: 0,
    numExits: 0,
    totalCommission: 0,
    totalFees: 0,
    hasCommissionData: false,
    executionIds: [],
    runningPositions: [],
    marks: [],
    flipped: false,
    lastExecTimeUtc: exec.execTimeUtc,
  };
}

/** Apply one execution to an open trade's running state. */
function applyExecution(state: OpenTradeState, exec: NormalizedExecution): void {
  const q = exec.signedQty;
  const p = exec.price;
  const prevPos = state.position;

  if (prevPos === 0) {
    // Opening leg.
    state.position = q;
    state.avgPrice = p;
  } else if (Math.sign(prevPos) === Math.sign(q)) {
    // Scale-in: weighted-average the entry price.
    const newPos = prevPos + q;
    state.avgPrice =
      (state.avgPrice * Math.abs(prevPos) + p * Math.abs(q)) / Math.abs(newPos);
    state.position = newPos;
  } else {
    // Opposite sign: reduce, fully close, or flip.
    const absPrev = Math.abs(prevPos);
    const absQ = Math.abs(q);
    if (absQ <= absPrev) {
      // Reduce / close: realize P/L on the closed quantity; avg unchanged.
      state.realizedPnlPoints += realizedPoints(prevPos, state.avgPrice, p, absQ);
      state.position = prevPos + q;
      if (state.position === 0) state.avgPrice = 0;
    } else {
      // Flip: close the entire prior position, then open the remainder at p.
      state.realizedPnlPoints += realizedPoints(prevPos, state.avgPrice, p, absPrev);
      const remainder = absQ - absPrev;
      state.position = Math.sign(q) * remainder;
      state.avgPrice = p;
      state.flipped = true;
    }
  }

  // Classify by side relative to the trade's initial direction (entry vs exit).
  const isEntrySide =
    (state.direction === 'long' && exec.side === 'buy') ||
    (state.direction === 'short' && exec.side === 'sell');
  if (isEntrySide) {
    state.entryQty += exec.qty;
    state.entryNotional += exec.qty * p;
    state.numEntries += 1;
  } else {
    state.exitQty += exec.qty;
    state.exitNotional += exec.qty * p;
    state.numExits += 1;
  }

  if (exec.commission !== undefined || exec.fees !== undefined) {
    state.hasCommissionData = true;
    state.totalCommission += exec.commission ?? 0;
    state.totalFees += exec.fees ?? 0;
  }

  state.peakAbsPosition = Math.max(state.peakAbsPosition, Math.abs(state.position));
  state.executionIds.push(exec.id);
  state.runningPositions.push(state.position);
  state.marks.push({ timeUtc: exec.execTimeUtc, position: state.position, avgPrice: state.avgPrice });
  state.lastExecTimeUtc = exec.execTimeUtc;
}

/** Build MFE/MAE position segments from the per-execution marks. */
function buildSegments(marks: PositionMark[]): PositionSegment[] {
  const segments: PositionSegment[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i]!;
    if (mark.position === 0) continue; // closing leg — no holding afterwards
    const next = marks[i + 1];
    segments.push({
      fromUtc: mark.timeUtc,
      toUtc: next ? next.timeUtc : null,
      position: mark.position,
      avgPrice: round(mark.avgPrice, PRECISION.price),
    });
  }
  return segments;
}

function finalizeTrade(state: OpenTradeState): ReconstructedTrade {
  const isClosed = state.position === 0;
  const tickSize = state.tickSize || 1;

  const avgEntry = state.entryQty > 0 ? state.entryNotional / state.entryQty : 0;
  const avgExit = state.exitQty > 0 ? state.exitNotional / state.exitQty : null;

  const pnlPoints = isClosed ? state.realizedPnlPoints : null;
  const grossPnl = pnlPoints === null ? null : pnlPoints * state.pointValue;
  const netPnl =
    pnlPoints === null || !state.hasCommissionData
      ? null
      : grossPnl! - state.totalCommission - state.totalFees;

  const openedMs = Date.parse(state.openedAtUtc);
  const closedMs = isClosed ? Date.parse(state.lastExecTimeUtc) : null;
  const durationSec = closedMs === null ? null : Math.round((closedMs - openedMs) / 1000);

  return {
    key: `${state.accountId}|${state.contractSymbol}|${state.openExecutionId}`,
    accountId: state.accountId,
    contractSymbol: state.contractSymbol,
    symbolRoot: state.symbolRoot,
    direction: state.direction,
    status: isClosed ? 'closed' : 'open',
    openedAtUtc: state.openedAtUtc,
    closedAtUtc: isClosed ? state.lastExecTimeUtc : null,
    qtyTotal: state.peakAbsPosition,
    avgEntry: round(avgEntry, PRECISION.price),
    avgExit: avgExit === null ? null : round(avgExit, PRECISION.price),
    pnlPoints: pnlPoints === null ? null : round(pnlPoints, PRECISION.points),
    pnlTicks: pnlPoints === null ? null : round(pnlPoints / tickSize, PRECISION.ticks),
    grossPnl: grossPnl === null ? null : round(grossPnl, PRECISION.currency),
    netPnl: netPnl === null ? null : round(netPnl, PRECISION.currency),
    hasCommissionData: state.hasCommissionData,
    totalCommission: round(state.totalCommission, PRECISION.currency),
    totalFees: round(state.totalFees, PRECISION.currency),
    durationSec,
    numExecutions: state.executionIds.length,
    numEntries: state.numEntries,
    numExits: state.numExits,
    flipped: state.flipped,
    executionIds: [...state.executionIds],
    runningPositions: [...state.runningPositions],
    positionSegments: buildSegments(state.marks),
  };
}

function normalize(executions: readonly EngineExecution[]): NormalizedExecution[] {
  return executions.map((e) => {
    if (!(e.qty > 0)) {
      throw new Error(
        `reconstruction: execution ${e.id} has non-positive qty (${e.qty}); direction is carried by side`,
      );
    }
    const epochMs = Date.parse(e.execTimeUtc);
    if (Number.isNaN(epochMs)) {
      throw new Error(`reconstruction: execution ${e.id} has unparseable execTimeUtc "${e.execTimeUtc}"`);
    }
    return { ...e, epochMs, signedQty: e.side === 'buy' ? e.qty : -e.qty };
  });
}

/** Deterministic ordering: time, then importer sequence, then id (total order). */
function compareExecutions(a: NormalizedExecution, b: NormalizedExecution): number {
  if (a.epochMs !== b.epochMs) return a.epochMs - b.epochMs;
  const sa = a.seq ?? 0;
  const sb = b.seq ?? 0;
  if (sa !== sb) return sa - sb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Reconstruct all flat-to-flat trades from a set of executions. Executions may
 * span multiple accounts and contracts; netting is per (account, contract), and
 * concurrent positions in different contracts are tracked independently.
 *
 * Returns trades in a deterministic order (account, contract, opening sequence).
 */
export function reconstructTrades(executions: readonly EngineExecution[]): ReconstructedTrade[] {
  const normalized = normalize(executions);

  // Group by account; within an account, process the union of executions in time
  // order, routing each to its contract's running position.
  const byAccount = new Map<string, NormalizedExecution[]>();
  for (const exec of normalized) {
    const list = byAccount.get(exec.accountId);
    if (list) list.push(exec);
    else byAccount.set(exec.accountId, [exec]);
  }

  const trades: ReconstructedTrade[] = [];

  for (const accountExecs of byAccount.values()) {
    accountExecs.sort(compareExecutions);
    const openByContract = new Map<string, OpenTradeState>();

    accountExecs.forEach((exec) => {
      let state = openByContract.get(exec.contractSymbol);
      if (!state) {
        state = startTrade(exec, exec.id);
        openByContract.set(exec.contractSymbol, state);
      }
      applyExecution(state, exec);
      if (state.position === 0) {
        trades.push(finalizeTrade(state));
        openByContract.delete(exec.contractSymbol);
      }
    });

    // Any positions still open at the end (e.g. overnight holds) become open trades.
    for (const state of openByContract.values()) {
      trades.push(finalizeTrade(state));
    }
  }

  trades.sort((a, b) => {
    if (a.accountId !== b.accountId) return a.accountId < b.accountId ? -1 : 1;
    if (a.contractSymbol !== b.contractSymbol) return a.contractSymbol < b.contractSymbol ? -1 : 1;
    const ta = Date.parse(a.openedAtUtc);
    const tb = Date.parse(b.openedAtUtc);
    if (ta !== tb) return ta - tb;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return trades;
}
