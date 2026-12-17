import { createHash } from 'node:crypto';
import type { Side } from '@trading-journal/shared';

/**
 * Coarse lifecycle stage of an order event, derived from the OrderActionSource line
 * (reliable across sessions), never from the numeric status enum (tag 112, undocumented —
 * stored raw as `statusCode` instead).
 */
export type OrderEventStatus =
  | 'submitted' //     chart-side "User order entry" line, before broker ack
  | 'accepted' //      "(New)" — broker acknowledged the order
  | 'modified' //      "(Order update)"
  | 'replaced' //      "(Cancel/Replace complete)"
  | 'canceled' //      "(Canceled)"
  | 'partial_fill' //  "(Partial fill)"
  | 'filled' //        "(Filled)"
  | 'held' //          client-held attached order (bracket child awaiting parent fill)
  | 'rejected'
  | 'other';

/**
 * A normalized order-lifecycle event from an execution source — the order-plane sibling
 * of `NormalizedFill`. SierraChart's Trade Activity Log logs a line for *every* order
 * update (entered / modified / canceled / status change), including attached stop/target
 * children; the tailer forwards them so the journal can attribute an initial stop to each
 * trade (R-multiples), detect stop widening, and classify exits (stop-out vs target vs
 * manual). Events are an append-only log: multiple events per order are expected.
 */
export interface NormalizedOrderEvent {
  /** Originating system, e.g. "sierrachart". */
  source?: string;
  accountIdentifier: string;
  /** Full broker contract symbol, e.g. "MESU6.CME". */
  contractSymbol: string;
  /** SierraChart InternalOrderID (numeric, per-instance). */
  internalOrderId?: string;
  /** Broker order id (Sierra ServiceOrderID) — joins to `Execution.externalId`/`orderId`. */
  serviceOrderId?: string;
  /** SC client order id, formatted "InternalOrderID.suffix". */
  clientOrderId?: string;
  /**
   * Companion order id logged on some lines (tag 137). On broker-ack lines it repeats the
   * order's own ServiceOrderID; on attached-order (bracket child) lines it is expected to
   * carry the parent linkage — pending calibration against a real bracket session (the
   * repo fixture has none). Stored verbatim either way.
   */
  linkedServiceOrderId?: string;
  /** Per-fill execution id when the line is a fill status — joins to `Execution.dedupKey`. */
  fillExecutionId?: string;
  /** "Market" | "Limit" | "Stop" | "Stop Limit" | ... as logged. */
  orderType?: string;
  side?: Side;
  /** Order quantity (always positive). */
  qty?: number;
  /** Cumulative filled quantity on fill-status lines. */
  filledQty?: number;
  /** Order price (limit/stop level), de-scaled to real price. Absent on market orders. */
  price?: number;
  /** Secondary price (stop-limit), de-scaled. Absent when the source logs DBL_MAX (unset). */
  price2?: number;
  /** Fill price on fill-status lines, de-scaled. */
  fillPrice?: number;
  /** Raw SC order-status enum (tag 112) — undocumented, kept for calibration/debugging. */
  statusCode?: number;
  status: OrderEventStatus;
  /** Raw OrderActionSource line, e.g. "Rithmic Direct - DTC (New)". */
  action: string;
  /** Trade Window config tag (e.g. "SimpleBracket.twconfig") — a free setup label. */
  note?: string;
  /** Service position quantity at the time of the line (signed). */
  positionQty?: number;
  /** ISO-8601 UTC event time (tag 102). */
  eventTimeUtc: string;
  /** ISO-8601 UTC transaction time (tag 160), when present. */
  transTimeUtc?: string;
  /** Stable within-file record index — orders events sharing a timestamp. */
  seq?: number;
  /**
   * Unrecognized TLV tags, hex-encoded (`{ "111": "0a0b..." }`) — the calibration surface
   * for fields we cannot name yet (e.g. the ParentInternalOrderID tag, absent from the
   * fixture used to reverse-engineer the format). Values are capped, not exhaustive dumps.
   */
  rawTags?: Record<string, string>;
}

/**
 * Per-account dedup key for an order event. Order events carry no per-event broker id, so
 * the key is a content hash over every extracted field (both timestamps carry microsecond
 * precision, so genuine duplicates in the source produce distinct keys while re-reads of
 * the same file collapse). Prefixed with the order id for human-scannable uniqueness:
 * `oev:{internalOrderId|serviceOrderId}:{sha1}`.
 */
export function buildOrderEventDedupKey(e: NormalizedOrderEvent): string {
  const parts = [
    e.accountIdentifier,
    e.contractSymbol,
    e.action,
    e.eventTimeUtc,
    e.transTimeUtc ?? '',
    e.internalOrderId ?? '',
    e.serviceOrderId ?? '',
    e.orderType ?? '',
    e.side ?? '',
    e.qty ?? '',
    e.filledQty ?? '',
    e.price ?? '',
    e.price2 ?? '',
    e.fillPrice ?? '',
    e.statusCode ?? '',
    e.fillExecutionId ?? '',
    e.linkedServiceOrderId ?? '',
    e.positionQty ?? '',
    e.note ?? '',
  ].join('|');
  const hash = createHash('sha1').update(parts, 'utf8').digest('hex');
  return `oev:${e.internalOrderId || e.serviceOrderId || '?'}:${hash}`;
}
