import { canonicalContract } from '../symbology/futures';

/**
 * Pure risk-attribution matcher (/ §7 step 2): joins a reconstructed
 * trade to its account's order-lifecycle events to recover the *initial* protective
 * stop and target, the planned risk they imply (the R denominator), stop-widening,
 * and the exit classification of the flattening fill. DB-free and deterministic so
 * it is exhaustively unit-testable — the service maps Prisma rows in and writes the
 * result back.
 *
 * Style constraint (non-negotiable): the user trades mental stops.
 * A trade with no attributable stop gets all-null risk fields — it is a normal
 * outcome, never an error or a violation, and nothing downstream may alert on it.
 *
 * Attribution ladder (first hit wins):
 *  1. manual   — user-entered stop/target on the trade (survives recompute).
 *  2. bracket  — an attached child logged at entry: a protective-type order event
 *                linked to an entry order (tag 137, when the source logs parent
 *                linkage) or client-held (`held`) within the bracket window of the
 *                open. SC+Rithmic brackets are client-held children created at
 *                entry, so this is the well-defined "initial stop" event.
 *  3. inferred — the earliest protective resting order while the position was open
 *                (opposite side, on the protective side of the entry price), provided it
 *                is not implausibly tight — see {@link INFERRED_STOP_MIN_FRACTION}.
 *
 * A trade none of these reach has no denominator here; the reference-risk estimator
 * (`risk-estimate.ts`) is the fourth rung and measures it against the symbol instead.
 */

export interface AttributionOrderEvent {
  internalOrderId: string | null;
  serviceOrderId: string | null;
  linkedServiceOrderId: string | null;
  orderType: string | null;
  side: 'buy' | 'sell' | null;
  price: number | null;
  status: string;
  contractSymbol: string;
  eventTimeUtc: Date;
  seq: number;
}

export interface AttributionTradeInput {
  direction: 'long' | 'short';
  status: 'open' | 'closed';
  openedAtUtc: Date;
  closedAtUtc: Date | null;
  avgEntry: number;
  qtyTotal: number;
  /** Realized P/L driving R: netPnl ?? grossPnl; null while open. */
  pnl: number | null;
  contractSymbol: string;
  pointValue: number;
  tickSize: number;
  /** Broker order ids (ServiceOrderID) of the entry-side fills, in time order. */
  entryOrderIds: string[];
  /** Broker order id of the final (flattening) fill; null while open / unknown. */
  exitOrderId: string | null;
  manualStopPrice: number | null;
  manualTargetPrice: number | null;
  /**
   * Plausibility floor for an INFERRED stop, in points — below this the match is not
   * believed and the trade is left without a stop (see {@link INFERRED_STOP_MIN_FRACTION}).
   * Null ⇒ no floor, the pre-existing behavior. Never applied to `bracket` (a real
   * protective child order) or `manual` (the user's own statement).
   */
  minInferredRiskPoints: number | null;
}

/**
 * How close to the entry an inferred stop may sit before it is disbelieved, as a fraction
 * of the symbol's PINNED reference risk (`Instrument.referenceRiskTicks`).
 *
 * The `inferred` rung takes the earliest protective resting order while the position was
 * open, and it cannot tell a real mental-stop proxy from a scale-out limit or a
 * near-touching working order. Its only guard was "at least half a tick", which let a
 * 1.5-tick order become the risk denominator of a 3-lot MNQ trade: $1.50 of "risk", and a
 * +32R print. On this journal's history 23 of 208 attributed trades sat under a quarter of
 * their symbol's reference risk, and those produced every |R| above ~4.
 *
 * A stop tighter than this is treated as unattributable rather than as evidence, so the
 * trade falls through to the reference-risk estimator like any other stopless trade.
 * Deliberately keyed to the PINNED reference only: the derived median is computed FROM
 * attributed trades, so using it here would filter the set that defines the filter.
 */
export const INFERRED_STOP_MIN_FRACTION = 0.25;

export type RiskSource = 'bracket' | 'inferred' | 'manual';
export type ExitType = 'stop_out' | 'target' | 'manual';

export interface RiskAttribution {
  initialStopPrice: number | null;
  initialTargetPrice: number | null;
  /** Last active protective stop order price at trade close (captures trailed stops). */
  closingStopPrice: number | null;
  initialRiskPoints: number | null;
  initialRiskUsd: number | null;
  rMultiple: number | null;
  riskSource: RiskSource | null;
  stopWidened: boolean;
  maxRiskPoints: number | null;
  exitType: ExitType | null;
}

/** How long after the open an unlinked `held` child still counts as an attached bracket. */
const BRACKET_WINDOW_MS = 5_000;
/** Pre-open slack: brackets are logged with the entry, occasionally a moment before it. */
const PRE_OPEN_SLACK_MS = 2_000;

const isStopType = (t: string | null): boolean => (t ?? '').toLowerCase().includes('stop');
const isLimitType = (t: string | null): boolean => {
  const v = (t ?? '').toLowerCase();
  return v.includes('limit') && !v.includes('stop');
};
const isMarketType = (t: string | null): boolean => (t ?? '').toLowerCase().includes('market');

/** Events ordered by time then within-file sequence — the order lines were logged in. */
function byTime(a: AttributionOrderEvent, b: AttributionOrderEvent): number {
  return a.eventTimeUtc.getTime() - b.eventTimeUtc.getTime() || a.seq - b.seq;
}

/**
 * Attribute one trade against its account's order events (any range superset is
 * fine — the matcher windows internally). Events for other contracts are ignored
 * via canonical-symbol comparison, so live/CSV symbol-format drift cannot split
 * the join.
 */
export function attributeTrade(
  trade: AttributionTradeInput,
  events: readonly AttributionOrderEvent[],
): RiskAttribution {
  const canonical = canonicalContract(trade.contractSymbol);
  const exitSide: 'buy' | 'sell' = trade.direction === 'long' ? 'sell' : 'buy';
  const openMs = trade.openedAtUtc.getTime();
  const closeMs = trade.closedAtUtc?.getTime() ?? Number.POSITIVE_INFINITY;
  const entryIds = new Set(trade.entryOrderIds.filter((id) => id.length > 0));

  // Order events on this contract that could belong to this trade's window.
  const inWindow = events
    .filter(
      (e) =>
        canonicalContract(e.contractSymbol) === canonical &&
        e.eventTimeUtc.getTime() >= openMs - PRE_OPEN_SLACK_MS &&
        e.eventTimeUtc.getTime() <= closeMs,
    )
    .sort(byTime);

  const matchedStop = findProtectiveOrder(trade, inWindow, entryIds, openMs, isStopType, exitSide);
  const target = findProtectiveOrder(trade, inWindow, entryIds, openMs, isLimitType, exitSide);

  // Disbelieve an inferred stop sitting implausibly close to the entry: it is far more
  // likely a scale-out or working order that happened to rest on the protective side than
  // the risk the trader was actually carrying. Dropping it (rather than keeping a tiny
  // denominator) lets the trade fall through to the reference-risk estimator.
  const stop =
    matchedStop &&
    matchedStop.source === 'inferred' &&
    trade.minInferredRiskPoints !== null &&
    Math.abs(trade.avgEntry - matchedStop.price) < trade.minInferredRiskPoints
      ? null
      : matchedStop;

  // Manual beats both automatic paths; a manual value on either leg makes the
  // attribution 'manual' (it is the user's statement of the plan).
  const manual = trade.manualStopPrice !== null || trade.manualTargetPrice !== null;
  const stopPrice = trade.manualStopPrice ?? stop?.price ?? null;
  const targetPrice = trade.manualTargetPrice ?? target?.price ?? null;
  const riskSource: RiskSource | null =
    stopPrice === null && targetPrice === null ? null : manual ? 'manual' : (stop?.source ?? target?.source ?? null);

  // Planned risk: |entry VWAP − initial stop| at peak size. Requires a meaningful
  // distance (≥ half a tick) — a stop at the entry price carries no risk information.
  let initialRiskPoints: number | null = null;
  let initialRiskUsd: number | null = null;
  let rMultiple: number | null = null;
  if (stopPrice !== null) {
    const points = Math.abs(trade.avgEntry - stopPrice);
    if (points >= trade.tickSize / 2) {
      initialRiskPoints = points;
      initialRiskUsd = round2(points * trade.qtyTotal * trade.pointValue);
      if (trade.status === 'closed' && trade.pnl !== null && initialRiskUsd > 0) {
        rMultiple = Math.round((trade.pnl / initialRiskUsd) * 10_000) / 10_000;
      }
    }
  }

  // Stop widening & closing stop: walk the attributed stop order's own lifecycle
  // (same order id) while the trade was open; widening = the protective distance
  // growing, and closingStopPrice = the latest price on that stop before close.
  let stopWidened = false;
  let maxRiskPoints = initialRiskPoints;
  let closingStopPrice: number | null = stopPrice;
  if (stop && trade.manualStopPrice === null) {
    let lastLoggedStop: number | null = null;
    for (const e of inWindow) {
      if (!sameOrder(e, stop.event) || e.price === null) continue;
      lastLoggedStop = e.price;
      if (initialRiskPoints !== null) {
        const risk = protectiveDistance(trade, e.price);
        if (risk !== null && (maxRiskPoints === null || risk > maxRiskPoints)) {
          maxRiskPoints = risk;
        }
      }
    }
    if (lastLoggedStop !== null) closingStopPrice = lastLoggedStop;
    stopWidened =
      initialRiskPoints !== null &&
      maxRiskPoints !== null &&
      maxRiskPoints > initialRiskPoints + trade.tickSize / 2;
  }

  return {
    initialStopPrice: stopPrice,
    initialTargetPrice: targetPrice,
    closingStopPrice,
    initialRiskPoints,
    initialRiskUsd,
    rMultiple,
    riskSource,
    stopWidened,
    maxRiskPoints,
    exitType: classifyExit(trade, inWindow),
  };
}

interface ProtectiveMatch {
  price: number;
  source: 'bracket' | 'inferred';
  event: AttributionOrderEvent;
}

/**
 * The initial protective order of one kind (stop or target-limit): bracket linkage
 * first, held-at-entry second, earliest protective resting order last. The price is
 * the order's FIRST logged price — later modifications are lifecycle, not plan.
 */
function findProtectiveOrder(
  trade: AttributionTradeInput,
  inWindow: readonly AttributionOrderEvent[],
  entryIds: ReadonlySet<string>,
  openMs: number,
  ofType: (t: string | null) => boolean,
  exitSide: 'buy' | 'sell',
): ProtectiveMatch | null {
  const candidates = inWindow.filter((e) => ofType(e.orderType) && e.side === exitSide && e.price !== null);

  // 1. Explicit parent linkage (tag 137): child events carrying an entry order's id.
  //    Broker acks carry the order's OWN id there, so self-references are excluded.
  const linked = candidates.find(
    (e) =>
      e.linkedServiceOrderId !== null &&
      e.linkedServiceOrderId !== e.serviceOrderId &&
      entryIds.has(e.linkedServiceOrderId),
  );
  if (linked) return { price: firstPriceOf(linked, inWindow, ofType), source: 'bracket', event: linked };

  // 2. Client-held child logged inside the bracket window of the open.
  const held = candidates.find(
    (e) => e.status === 'held' && Math.abs(e.eventTimeUtc.getTime() - openMs) <= BRACKET_WINDOW_MS,
  );
  if (held) return { price: firstPriceOf(held, inWindow, ofType), source: 'bracket', event: held };

  // 3. Inferred: earliest protective resting order while open. "Protective" pins the
  //    price to the correct side of the entry (stop below a long / target above it),
  //    so unrelated same-contract orders don't masquerade as the plan.
  const protective = candidates.find((e) => {
    if (e.status === 'canceled' || e.status === 'rejected') return false;
    const p = e.price!;
    const favorable = trade.direction === 'long' ? p > trade.avgEntry : p < trade.avgEntry;
    return ofType === isLimitType ? favorable : protectiveDistance(trade, p) !== null;
  });
  if (protective) return { price: firstPriceOf(protective, inWindow, ofType), source: 'inferred', event: protective };

  return null;
}

/** True when two events belong to the same order (service id first, SC internal id else). */
function sameOrder(a: AttributionOrderEvent, b: AttributionOrderEvent): boolean {
  if (a.serviceOrderId && b.serviceOrderId) return a.serviceOrderId === b.serviceOrderId;
  return a.internalOrderId !== null && a.internalOrderId === b.internalOrderId;
}

/** The earliest logged price of the matched order — its lifecycle-initial level. */
function firstPriceOf(
  match: AttributionOrderEvent,
  inWindow: readonly AttributionOrderEvent[],
  ofType: (t: string | null) => boolean,
): number {
  for (const e of inWindow) {
    if (ofType(e.orderType) && e.price !== null && sameOrder(e, match)) return e.price;
  }
  return match.price!;
}

/**
 * The stop distance a price implies, or null when the price is on the wrong
 * (non-protective) side of the entry — long stops sit below entry, short above.
 */
function protectiveDistance(trade: AttributionTradeInput, price: number): number | null {
  const d = trade.direction === 'long' ? trade.avgEntry - price : price - trade.avgEntry;
  return d > 0 ? d : null;
}

/**
 * Classify how the trade ended from the flattening fill's own order: a stop-type
 * order filled ⇒ stop-out, an opposite-side limit ⇒ target, market/unknown-typed
 * ⇒ manual flatten. Null while open or when the exit order has no logged events
 * (e.g. history that predates order-event harvesting).
 */
function classifyExit(trade: AttributionTradeInput, inWindow: readonly AttributionOrderEvent[]): ExitType | null {
  if (trade.status !== 'closed' || !trade.exitOrderId) return null;
  const ev = inWindow.find((e) => e.serviceOrderId === trade.exitOrderId && e.orderType !== null);
  if (!ev) return null;
  if (isStopType(ev.orderType)) return 'stop_out';
  if (isLimitType(ev.orderType)) return 'target';
  if (isMarketType(ev.orderType)) return 'manual';
  return 'manual';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
