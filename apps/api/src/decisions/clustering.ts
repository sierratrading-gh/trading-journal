/**
 * Pure decision clustering — groups per-account flat-to-flat trades into the logical
 * DECISIONS a copy-fleet replicates. No DB, no framework:
 * deterministic input → deterministic clusters, unit-tested with plain objects.
 *
 * The trader does NOT always copy — so clustering must not assume it. The discriminator
 * is timing: a genuine copier (SC Order Allocation, third-party master/slave) replicates
 * as a tight sub-second-to-~1s BURST across the fleet, whereas an independent trade sits
 * on its own. So members must open within `windowSec` of the decision's ANCHOR (its
 * first opening fill) — an absolute burst window, deliberately NOT a rolling chain: a
 * chain would let a slow drip of unrelated same-direction entries merge transitively.
 * The window is kept tight (default 2s, well inside copier latency yet far below the
 * pace of deliberate multi-account clicking) so coincidental same-direction entries are
 * not mistaken for copies. A repeated account also splits the burst (the same account
 * cannot take one decision twice, so a fast fleet-wide re-entry is a new decision). When
 * you trade a single account — or take genuinely independent trades — each is a singleton
 * cluster: no copying is inferred, and "decision count" stays the honest sample size.
 *
 * Residual ambiguity (deliberately taking the same instrument+direction on several
 * accounts within the window WITHOUT copying) can't be resolved by timing alone; that is
 * the job of the manual override (`overrideKey`, set by the split/merge endpoints),
 * which always beats the heuristic.
 */

export interface ClusterableTrade {
  id: string;
  accountId: string;
  /** Canonical contract (post symbol-drift normalization), e.g. "MESU6". */
  canonicalSymbol: string;
  direction: string;
  openedAtMs: number;
  /**
   * Manual override: trades sharing a value form one decision regardless of timing
   * (user merge); a unique value forces a singleton (user split). Null/absent ⇒ the
   * automatic burst window applies. Overrides always win — they exist precisely for
   * the cases timing cannot resolve.
   */
  overrideKey?: string | null;
}

export interface DecisionCluster {
  /** Deterministic identity: canonical contract | direction | anchor open time (ISO). */
  key: string;
  canonicalSymbol: string;
  direction: string;
  /** Earliest member's opening time — the cluster anchor. */
  anchorOpenedAtMs: number;
  /** Member trade ids, in (openedAt, id) order. */
  tradeIds: string[];
}

/**
 * Burst window: the maximum span from a decision's anchor (first opening fill) within
 * which a copied member can appear. Sized to real copier latency (SC Order Allocation
 * and third-party copiers replicate sub-second to ~1s) with headroom, yet kept far below
 * the pace of deliberate multi-account entry so independent trades are not merged. Easily
 * promotable to a per-user setting if a particular copier runs slower.
 */
export const DECISION_BURST_WINDOW_SEC = 2;

export function buildDecisionKey(canonicalSymbol: string, direction: string, anchorMs: number): string {
  return `dec:${canonicalSymbol}|${direction}|${new Date(anchorMs).toISOString()}`;
}

/**
 * Key for a manually-grouped decision. Derived from the override key alone — NOT from
 * the anchor — so a manual decision keeps its identity even when late members shift the
 * earliest open time, and it can never collide with an automatic `dec:` key.
 */
export function buildManualDecisionKey(overrideKey: string): string {
  return `decm:${overrideKey}`;
}

export function clusterDecisions(
  trades: ClusterableTrade[],
  windowSec: number = DECISION_BURST_WINDOW_SEC,
): DecisionCluster[] {
  const windowMs = windowSec * 1000;

  // Manual overrides first: trades sharing an override key form one cluster verbatim
  // (the user's word beats the heuristic); the rest go through the burst window.
  const manual = new Map<string, ClusterableTrade[]>();
  const auto: ClusterableTrade[] = [];
  for (const t of trades) {
    if (t.overrideKey) {
      const list = manual.get(t.overrideKey);
      if (list) list.push(t);
      else manual.set(t.overrideKey, [t]);
    } else {
      auto.push(t);
    }
  }
  const manualClusters: DecisionCluster[] = [...manual.entries()]
    .map(([overrideKey, members]) => {
      members.sort((a, b) => a.openedAtMs - b.openedAtMs || a.id.localeCompare(b.id));
      const first = members[0]!;
      return {
        key: buildManualDecisionKey(overrideKey),
        canonicalSymbol: first.canonicalSymbol,
        direction: first.direction,
        anchorOpenedAtMs: first.openedAtMs,
        tradeIds: members.map((m) => m.id),
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key)); // deterministic output order

  // Deterministic order: cluster streams are per (symbol, direction), time-ordered,
  // with id as the final tie-break so equal timestamps never reorder across runs.
  const sorted = [...auto].sort(
    (a, b) =>
      a.canonicalSymbol.localeCompare(b.canonicalSymbol) ||
      a.direction.localeCompare(b.direction) ||
      a.openedAtMs - b.openedAtMs ||
      a.id.localeCompare(b.id),
  );

  const clusters: DecisionCluster[] = [];
  let members: ClusterableTrade[] = [];
  let accounts = new Set<string>();

  const flush = (): void => {
    if (members.length === 0) return;
    const anchorMs = members[0]!.openedAtMs;
    const { canonicalSymbol, direction } = members[0]!;
    clusters.push({
      key: buildDecisionKey(canonicalSymbol, direction, anchorMs),
      canonicalSymbol,
      direction,
      anchorOpenedAtMs: anchorMs,
      tradeIds: members.map((m) => m.id),
    });
    members = [];
    accounts = new Set();
  };

  for (const t of sorted) {
    // Fit against the ANCHOR (first member), not the previous one — an absolute burst
    // window, so a slow drip of independent same-direction entries can never chain into
    // one decision. A repeated account also breaks the burst.
    const anchor = members[0];
    const fitsBurst =
      anchor !== undefined &&
      anchor.canonicalSymbol === t.canonicalSymbol &&
      anchor.direction === t.direction &&
      t.openedAtMs - anchor.openedAtMs <= windowMs &&
      !accounts.has(t.accountId);
    if (!fitsBurst) flush();
    members.push(t);
    accounts.add(t.accountId);
  }
  flush();
  return [...manualClusters, ...clusters];
}
