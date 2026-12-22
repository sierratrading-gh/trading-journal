import type { CockpitTradeDto, TagDto, TradeScreenshotDto } from '@trading-journal/shared';

export interface CockpitGroupScreenshot extends TradeScreenshotDto {
  /** Owning trade id so image URLs and delete actions target the right trade for non-primary members. */
  tradeId: string;
}

export interface CockpitTradeGroup {
  /** decisionId when grouped, or the solo trade's id. */
  key: string;
  /** Trades in this decision, sorted by open time asc, then account identifier, then id. */
  members: CockpitTradeDto[];
  /** Representative trade (earliest opened member) for detail links and single-target mutations. */
  primary: CockpitTradeDto;
  /** True when 2+ trades share the same decisionId (copy-traded fleet). */
  isGroup: boolean;
  /** Number of distinct accounts represented in this group. */
  accountCount: number;
  contractSymbol: string;
  direction: CockpitTradeDto['direction'];
  /** 'open' if all members are open, 'closed' if all are closed, 'mixed' if some open and some closed. */
  status: 'open' | 'closed' | 'mixed';
  openCount: number;
  closedCount: number;
  /** Signed sum of openQty across open members. */
  openQty: number;
  /** Total contracts across all members. */
  qtyTotal: number;
  /**
   * Timestamp shown on the card:
   * - when any member is open: earliest openedAtUtc
   * - when all members are closed: latest closedAtUtc (falling back to openedAtUtc)
   */
  displayTimeUtc: string;
  /** Combined P/L across closed members (sum of netPnl ?? grossPnl). Null when no member has P/L yet. */
  combinedPnl: number | null;
  /**
   * Representative R-multiple for Hide-P/L mode:
   * - solo trade: primary.rMultiple
   * - grouped decision: size-weighted average R across closed members with rMultiple
   */
  rMultiple: number | null;
  /** True if any member has a rule violation. */
  violation: boolean;
  /** Count of members with a rule violation. */
  violationCount: number;
  /** True when all closed members are reviewed (false if any closed member is unreviewed). */
  reviewed: boolean;
  /** First non-null planning value across members. */
  planning: CockpitTradeDto['planning'];
  /** First non-null confidence value across members. */
  confidence: CockpitTradeDto['confidence'];
  /** Union of tags across all members (deduped by id, preserving first-seen order). */
  tags: TagDto[];
  /** All screenshots across all members, each carrying its owning tradeId. */
  screenshots: CockpitGroupScreenshot[];
  /** Total notes across all members. */
  noteCount: number;
}

/**
 * Group Cockpit feed trades by `decisionId`, preserving the incoming list's order
 * (each group appears at the position of its first-seen member). Solo trades (no
 * `decisionId`, or only 1 trade with that `decisionId`) stay singletons with
 * `isGroup = false`.
 */
export function groupCockpitTrades(trades: readonly CockpitTradeDto[]): CockpitTradeGroup[] {
  const byKey = new Map<string, CockpitTradeDto[]>();
  for (const tr of trades) {
    const key = tr.decisionId ?? tr.id;
    const list = byKey.get(key);
    if (list) list.push(tr);
    else byKey.set(key, [tr]);
  }

  const groups: CockpitTradeGroup[] = [];
  for (const [key, list] of byKey) {
    const members = [...list].sort(
      (a, b) =>
        a.openedAtUtc.localeCompare(b.openedAtUtc) ||
        a.accountIdentifier.localeCompare(b.accountIdentifier) ||
        a.id.localeCompare(b.id),
    );
    const primary = members[0]!;
    const isGroup = members.length > 1;
    const accountCount = new Set(members.map((m) => m.accountId)).size;

    let openCount = 0;
    let closedCount = 0;
    let openQty = 0;
    let qtyTotal = 0;
    let pnlSum = 0;
    let pnlCount = 0;
    let rWeightedSum = 0;
    let rWeightTotal = 0;
    let violationCount = 0;
    let noteCount = 0;
    let latestClosedUtc: string | null = null;

    const tagMap = new Map<string, TagDto>();
    const screenshots: CockpitGroupScreenshot[] = [];

    for (const m of members) {
      qtyTotal += m.qtyTotal;
      noteCount += m.noteCount ?? 0;
      if (m.violation) violationCount += 1;

      if (m.status === 'open') {
        openCount += 1;
        openQty += m.openQty;
      } else {
        closedCount += 1;
        const p = m.netPnl ?? m.grossPnl;
        if (p !== null) {
          pnlSum += p;
          pnlCount += 1;
        }
        if (m.rMultiple !== null) {
          const weight = m.qtyTotal > 0 ? m.qtyTotal : 1;
          rWeightedSum += m.rMultiple * weight;
          rWeightTotal += weight;
        }
        const closedAt = m.closedAtUtc ?? m.openedAtUtc;
        if (latestClosedUtc === null || closedAt.localeCompare(latestClosedUtc) > 0) {
          latestClosedUtc = closedAt;
        }
      }

      for (const tg of m.tags) {
        if (!tagMap.has(tg.id)) tagMap.set(tg.id, tg);
      }
      for (const s of m.screenshots ?? []) {
        screenshots.push({ ...s, tradeId: m.id });
      }
    }

    const status: CockpitTradeGroup['status'] =
      openCount === members.length ? 'open' : closedCount === members.length ? 'closed' : 'mixed';
    const displayTimeUtc =
      status === 'closed' ? (latestClosedUtc ?? primary.openedAtUtc) : primary.openedAtUtc;
    const combinedPnl = pnlCount > 0 ? Math.round(pnlSum * 100) / 100 : null;
    const rMultiple = !isGroup
      ? primary.rMultiple
      : rWeightTotal > 0
        ? Math.round((rWeightedSum / rWeightTotal) * 100) / 100
        : null;

    const closedMembers = members.filter((m) => m.status === 'closed');
    const reviewed = closedMembers.length > 0 ? closedMembers.every((m) => m.reviewed) : primary.reviewed;
    const planning = members.find((m) => m.planning !== null)?.planning ?? null;
    const confidence = members.find((m) => m.confidence !== null)?.confidence ?? null;

    groups.push({
      key,
      members,
      primary,
      isGroup,
      accountCount,
      contractSymbol: primary.contractSymbol,
      direction: primary.direction,
      status,
      openCount,
      closedCount,
      openQty,
      qtyTotal,
      displayTimeUtc,
      combinedPnl,
      rMultiple,
      violation: violationCount > 0,
      violationCount,
      reviewed,
      planning,
      confidence,
      tags: [...tagMap.values()],
      screenshots,
      noteCount,
    });
  }

  return groups;
}

/**
 * Combined running realized P/L for each closed decision group, computed by summing
 * each member's account-level running P/L at the time that member closed.
 */
export function buildRunningPnlByGroup(
  groups: readonly CockpitTradeGroup[],
  runningByTrade: ReadonlyMap<string, number>,
): Map<string, number> {
  const byGroup = new Map<string, number>();
  for (const g of groups) {
    if (g.status !== 'closed') continue;
    let sum = 0;
    let count = 0;
    for (const m of g.members) {
      const r = runningByTrade.get(m.id);
      if (r !== undefined) {
        sum += r;
        count += 1;
      }
    }
    if (count > 0) {
      byGroup.set(g.key, Math.round(sum * 100) / 100);
    }
  }
  return byGroup;
}
