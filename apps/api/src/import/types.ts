import type { AssetClass, Side } from '@trading-journal/shared';

/** A normalized execution produced by the row mapper, ready for persistence. */
export interface ParsedExecution {
  externalId?: string;
  accountIdentifier: string;
  contractSymbol: string;
  symbolRoot: string;
  side: Side;
  qty: number;
  price: number;
  /** ISO-8601 UTC, normalized from the source timezone at the import boundary. */
  execTimeUtc: string;
  /** Per-account dedup key: external id when present, else a synthesized composite. */
  dedupKey: string;
  /** Optional asset class hint; non-futures symbols auto-register during import. */
  assetClass?: AssetClass;
  /** Source-order sequence — feeds the engine's deterministic tie-break. */
  seq: number;
  rawRow: Record<string, string>;
}

export interface RowError {
  /** 1-based line number in the source file (header is line 1). */
  line: number;
  field?: string;
  reason: string;
}

export interface MapResult {
  executions: ParsedExecution[];
  errors: RowError[];
  /** Required canonical fields whose mapped column was absent from the header. */
  missingColumns: Array<{ field: string; column: string }>;
}
