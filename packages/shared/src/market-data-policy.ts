/**
 * Pure market-data precedence & demand-routing policy, shared by Core (which gates
 * incoming bar submissions and publishes pending/upgradeable requests) and external
 * providers / tests (which decide whether their resolution + finality can satisfy or
 * improve an open request). Zero I/O, zero provider names hardcoded.
 */
import { chartIntervalSeconds } from './bars';
import type { MarketDataStatus } from './enums';

export interface StoredMarketDataMeta {
  status: MarketDataStatus;
  resolution: string;
  provisional: boolean;
}

export interface CandidateMarketDataMeta {
  resolution: string;
  provisional: boolean;
  /** Manual re-fetch override: accept unconditionally. */
  force?: boolean;
}

/** Width of a bar resolution in seconds ('1s' -> 1, '5s' -> 5, '1m' -> 60). */
export function resolutionSeconds(resolution: string): number {
  return chartIntervalSeconds(resolution);
}

/**
 * Whether Core should accept an incoming bar payload over what is currently on disk
 * for `(contractSymbol, tradingDate)`:
 *  - `force` (a user-initiated re-fetch) always wins;
 *  - any non-`ready` row (`pending`, `failed`, `gap`, or absent) accepts any bars;
 *  - authoritative (`provisional: false`) always beats `provisional: true`, and
 *    `provisional: true` never overwrites an authoritative file;
 *  - at equal finality, finer-or-equal resolution wins (`1s` <= `5s` <= `1m`), so
 *    same-day extensions at the same resolution succeed while coarser bars never
 *    clobber finer ones.
 */
export function shouldAcceptBars(
  existing: StoredMarketDataMeta | null,
  incoming: CandidateMarketDataMeta,
): boolean {
  if (incoming.force) return true;
  if (!existing || existing.status !== 'ready') return true;
  if (existing.provisional && !incoming.provisional) return true;
  if (!existing.provisional && incoming.provisional) return false;
  return resolutionSeconds(incoming.resolution) <= resolutionSeconds(existing.resolution);
}

/**
 * Whether `candidate` is STRICTLY higher quality than `existing` (either upgrades
 * `provisional -> final`, or keeps finality while strictly improving resolution, e.g.
 * `1m -> 1s`). Used to prevent a provisional/coarse provider from endlessly claiming
 * an `'upgrade'` request it cannot actually improve.
 */
export function isStrictlyBetterBars(
  existing: Pick<StoredMarketDataMeta, 'resolution' | 'provisional'>,
  candidate: Pick<CandidateMarketDataMeta, 'resolution' | 'provisional'>,
): boolean {
  if (existing.provisional && !candidate.provisional) return true;
  if (!existing.provisional && candidate.provisional) return false;
  return resolutionSeconds(candidate.resolution) < resolutionSeconds(existing.resolution);
}

/**
 * Classify whether a registry row should appear in the demand queue:
 *  - `'missing'` — row is absent or `pending` (no bars yet, or explicitly queued for re-fetch).
 *  - `'upgrade'` — row has `ready` bars, but they are either `provisional` or coarser
 *                  than `1s`, so an authoritative `1s` provider can still upgrade it.
 *  - `null`      — settled (`ready` + `provisional === false` + `1s`), or terminal `gap`/`failed`
 *                  until the user or a scheduled refresh re-queues it as `pending`.
 */
export function classifyDemandReason(
  existing: StoredMarketDataMeta | null,
): 'missing' | 'upgrade' | null {
  if (!existing || existing.status === 'pending') return 'missing';
  if (existing.status === 'ready' && (existing.provisional || resolutionSeconds(existing.resolution) > 1)) {
    return 'upgrade';
  }
  return null;
}
