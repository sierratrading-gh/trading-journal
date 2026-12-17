import type { ReconcileCandidateDto } from '@trading-journal/shared';
import { canonicalContract } from '../symbology/futures';

/** One same-account execution considered as a possible drifted leg of an open trade. */
export interface DriftExecutionInput {
  id: string;
  contractSymbol: string;
  side: 'buy' | 'sell';
  qty: number;
  /** ISO-8601 UTC. */
  execTimeUtc: string;
  /** True when this execution currently belongs to a trade carrying notes/screenshots/tags. */
  fromTradeHasAnnotations: boolean;
}

export interface DriftResult {
  candidates: ReconcileCandidateDto[];
  /** Net position if every offsetting candidate were merged (0 = would fully flatten). */
  projectedOpenQty: number;
}

/**
 * Group same-account executions that decode to the open trade's canonical contract
 * but are stored under a *different raw* `contractSymbol` — the signature of symbol
 * drift (e.g. `MESM6.CME` vs `MESM26_FUT_CME`). Pure: the caller supplies the account's
 * executions. The reconstruction engine nets purely on the raw contract-symbol string,
 * so re-keying these onto the trade's symbol lets them cancel the open position.
 *
 * `referenceYear` (the trade's open year) disambiguates single-digit CME years so
 * same-era variants canonicalize identically.
 */
export function findDriftCandidates(
  trade: { contractSymbol: string; openQty: number; referenceYear: number },
  executions: DriftExecutionInput[],
): DriftResult {
  const canonical = canonicalContract(trade.contractSymbol, trade.referenceYear);

  const groups = new Map<string, DriftExecutionInput[]>();
  for (const e of executions) {
    if (e.contractSymbol === trade.contractSymbol) continue;
    if (canonicalContract(e.contractSymbol, trade.referenceYear) !== canonical) continue;
    const g = groups.get(e.contractSymbol);
    if (g) g.push(e);
    else groups.set(e.contractSymbol, [e]);
  }

  const openSign = Math.sign(trade.openQty); // +1 long, -1 short, 0 flat
  const candidates: ReconcileCandidateDto[] = [];
  let projectedOpenQty = trade.openQty;

  for (const [contractSymbol, execs] of groups) {
    const netSignedQty = execs.reduce((s, e) => s + (e.side === 'buy' ? e.qty : -e.qty), 0);
    const times = execs.map((e) => e.execTimeUtc).sort();
    // Merging reduces the open position only when the group's net opposes it.
    const offsetsPosition = openSign !== 0 && Math.sign(netSignedQty) === -openSign;
    if (offsetsPosition) projectedOpenQty += netSignedQty;
    candidates.push({
      contractSymbol,
      canonicalSymbol: canonical,
      executionIds: execs.map((e) => e.id),
      numExecutions: execs.length,
      netSignedQty,
      firstExecUtc: times[0]!,
      lastExecUtc: times[times.length - 1]!,
      offsetsPosition,
      fromTradeHasAnnotations: execs.some((e) => e.fromTradeHasAnnotations),
    });
  }

  // The likely missing close first: offsetting groups on top, then most recent.
  candidates.sort(
    (a, b) =>
      Number(b.offsetsPosition) - Number(a.offsetsPosition) ||
      b.lastExecUtc.localeCompare(a.lastExecUtc),
  );

  return { candidates, projectedOpenQty };
}
