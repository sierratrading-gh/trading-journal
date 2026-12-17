import type { TradeListItemDto } from './dto';

/**
 * Client-side grouping of an (already filtered/sorted) trades list into DECISIONS — the
 * logical trades a copy-fleet replicates. Pure presentation logic over `decisionId`:
 * the server derives membership (anchor-window burst clustering); this rolls the rows
 * up for a grouped table view. Trades without a decision yet (the brief window between
 * a recompute and its regroup) fall back to singleton groups keyed by trade id.
 *
 * Aggregation semantics for a fleet row:
 *  - anchor open = earliest member open; duration = longest member (the decision is
 *    "done" when its last copy closes); status open while ANY member is open.
 *  - qty and P/L are sums; the P/L is net only when EVERY member has commission data
 *    (mirroring the single-row net-else-gross fallback, without mixing bases).
 *  - entry/exit/points are medians — copies are near-identical, so the median is the
 *    representative value while staying robust to one bad fill.
 *  - MFE/MAE come from the first member that has them (same contract, same price path).
 *  - divergence: per-member entry delta vs the fleet median entry, signed so POSITIVE =
 *    worse (paid up on longs / sold down on shorts), and the group's max−min spread —
 *    identical to the server's decision-detail math.
 */
export interface DecisionGroupMember {
  trade: TradeListItemDto;
  /** Entry vs the fleet median, in points; positive = worse fill. Null for singletons. */
  entryDeltaPoints: number | null;
}

export interface DecisionGroup {
  /** decisionId, or the trade id for a not-yet-grouped singleton. */
  key: string;
  members: DecisionGroupMember[];
  /** True when the group has 2+ members (a real fleet decision, not a solo trade). */
  isFleet: boolean;
  /** True when any member carries a manual grouping override (user merge/split). */
  isManual: boolean;
  anchorOpenedAtUtc: string;
  accountCount: number;
  contractSymbol: string;
  direction: TradeListItemDto['direction'];
  status: TradeListItemDto['status'];
  /** Signed sum of open quantities across still-open members. */
  openQty: number;
  qtyTotal: number;
  /** Sum P/L on a single basis: net when every member has commissions, else gross. */
  pnl: number | null;
  hasCommissionData: boolean;
  medianEntry: number;
  medianExit: number | null;
  medianPnlPoints: number | null;
  entrySpreadPoints: number | null;
  maxDurationSec: number | null;
  mfePoints: number | null;
  maePoints: number | null;
  /** The decision's conviction-at-entry rating (it cascades to every copy); null when unrated. */
  confidence: TradeListItemDto['confidence'];
  currency: string;
  hasMarketData: boolean;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Group trades by decision, preserving the incoming list's order (groups appear where
 * their first row appeared, so the current server-side sort keeps meaning); members are
 * ordered by open time within the group.
 */
export function groupTradesByDecision(trades: TradeListItemDto[]): DecisionGroup[] {
  const byKey = new Map<string, TradeListItemDto[]>();
  for (const t of trades) {
    const key = t.decisionId ?? t.id;
    const list = byKey.get(key);
    if (list) list.push(t);
    else byKey.set(key, [t]); // Map preserves first-appearance order
  }

  const groups: DecisionGroup[] = [];
  for (const [key, list] of byKey) {
    const members = [...list].sort(
      (a, b) => a.openedAtUtc.localeCompare(b.openedAtUtc) || a.id.localeCompare(b.id),
    );
    const first = members[0]!;
    const entries = members.map((m) => m.avgEntry);
    const medianEntry = median(entries)!;
    const exits = members.map((m) => m.avgExit).filter((v): v is number => v !== null);
    const points = members.map((m) => m.pnlPoints).filter((v): v is number => v !== null);
    const durations = members.map((m) => m.durationSec).filter((v): v is number => v !== null);
    const allNet = members.every((m) => m.hasCommissionData);
    const pnls = members
      .map((m) => (allNet ? m.netPnl : m.grossPnl))
      .filter((v): v is number => v !== null);
    const anyOpen = members.some((m) => m.status === 'open');
    const withExcursion = members.find((m) => m.mfePoints !== null && m.maePoints !== null);
    const isFleet = members.length > 1;

    groups.push({
      key,
      isManual: members.some((m) => m.decisionManual),
      members: members.map((trade) => ({
        trade,
        entryDeltaPoints: !isFleet
          ? null
          : trade.direction === 'short'
            ? medianEntry - trade.avgEntry
            : trade.avgEntry - medianEntry,
      })),
      isFleet,
      anchorOpenedAtUtc: first.openedAtUtc,
      accountCount: new Set(members.map((m) => m.accountId)).size,
      contractSymbol: first.contractSymbol,
      direction: first.direction,
      status: anyOpen ? 'open' : 'closed',
      openQty: members.reduce((s, m) => s + m.openQty, 0),
      qtyTotal: members.reduce((s, m) => s + m.qtyTotal, 0),
      pnl: pnls.length > 0 ? pnls.reduce((s, n) => s + n, 0) : null,
      hasCommissionData: allNet,
      medianEntry,
      medianExit: median(exits),
      medianPnlPoints: median(points),
      entrySpreadPoints: entries.length > 1 ? Math.max(...entries) - Math.min(...entries) : null,
      maxDurationSec: durations.length > 0 ? Math.max(...durations) : null,
      mfePoints: withExcursion?.mfePoints ?? null,
      maePoints: withExcursion?.maePoints ?? null,
      currency: first.currency,
      hasMarketData: members.some((m) => m.hasMarketData),
      confidence: members.find((m) => m.confidence !== null)?.confidence ?? null,
    });
  }
  return groups;
}
