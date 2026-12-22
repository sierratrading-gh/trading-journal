import type { AssetClass, Side } from '@trading-journal/shared';

/**
 * A normalized execution (one fill) arriving from any execution source — the
 * provider-agnostic ingestion contract (spec: "Live positions & fills"). SierraChart's
 * log tailer is the first producer; the public `POST /api/live/fills` endpoint accepts
 * this same shape from future systems. It mirrors the importer's ParsedExecution but is
 * transport-independent: timestamps are already ISO-8601 UTC and prices already real
 * (de-scaled at the producer boundary, exactly as the CSV importer de-scales on parse).
 */
export interface NormalizedFill {
  /** Originating system, e.g. "sierrachart". Recorded on the rolling live batch. */
  source?: string;
  accountIdentifier: string;
  /** Full broker contract symbol, e.g. "MESU6.CME". */
  contractSymbol: string;
  side: Side;
  /** Always positive; direction is carried by `side`. */
  qty: number;
  /** Real price (already divided by any source scale). */
  price: number;
  /** ISO-8601 UTC, e.g. "2026-06-26T04:54:15.442Z". */
  execTimeUtc: string;
  /** Broker order id (Sierra ServiceOrderID) — dedup component. */
  orderId?: string;
  /** Per-fill execution id (Sierra FillExecutionServiceID) — dedup component. */
  fillId?: string;
  /** Legacy single-column external id (fallback dedup). */
  externalId?: string;
  /** Optional asset class hint (non-futures symbols auto-register cleanly with pointValue=1). */
  assetClass?: AssetClass;
  /**
   * Optional monotonic tie-break for fills sharing an exact timestamp (the engine sorts
   * by execTimeUtc, then seq, then id). Producers that know fill order should set it; the
   * SierraChart tailer uses the per-fill execution id, which increases with fill order.
   */
  seq?: number;
}

/**
 * Per-account dedup key, most-stable first. SHARED by the CSV importer (row-mapper)
 * and the live ingestion path so a fill ingested live and the *same* fill re-imported
 * from the end-of-day CSV collapse to one row via the `@@unique([accountId, dedupKey])`
 * constraint — no reconciliation needed:
 *  - `oid:{orderId}:{fillId}` — broker order id + per-fill execution id. Unique per
 *    fill and stable across re-exports / symbol-format drift. An order id *alone*
 *    repeats across an order's partial fills, so it is never used without a fill id
 *    (we fall through to the synthesized key instead, which is per-fill unique).
 *  - `ext:{externalId}` — a legacy single-column fill id, if explicitly mapped.
 *  - `syn:{contract}|{time}|{side}|{qty}|{price}` — synthesized fallback; unique via
 *    the timestamp's preserved microseconds.
 */
export function buildDedupKey(
  ids: { orderId?: string; fillId?: string; externalId?: string },
  p: { contractSymbol: string; execTimeUtc: string; side: Side; qty: number; price: number },
): string {
  const orderId = ids.orderId?.trim();
  const fillId = ids.fillId?.trim();
  if (orderId && fillId) return `oid:${orderId}:${fillId}`;
  const externalId = ids.externalId?.trim();
  if (externalId) return `ext:${externalId}`;
  return `syn:${p.contractSymbol}|${p.execTimeUtc}|${p.side}|${p.qty}|${p.price}`;
}
