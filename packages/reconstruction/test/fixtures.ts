import type { Bar, EngineExecution, Side } from '@trading-journal/shared';

/** Base instant for fixtures: 2026-03-16 09:31:00 ET (a Monday RTH session). */
export const BASE_MS = Date.parse('2026-03-16T13:31:00Z');

/** ISO-8601 UTC `secondsFromBase` after the fixture base instant. */
export function iso(secondsFromBase: number): string {
  return new Date(BASE_MS + secondsFromBase * 1000).toISOString();
}

let autoId = 0;

export interface ExSpec {
  id?: string;
  account?: string;
  contract?: string;
  root?: string;
  side: Side;
  qty: number;
  price: number;
  /** Seconds after the base instant. */
  at: number;
  seq?: number;
  commission?: number;
  fees?: number;
  pointValue?: number;
  tickSize?: number;
}

/** Build a canonical execution with ES defaults; only side/qty/price/at are required. */
export function ex(spec: ExSpec): EngineExecution {
  const out: EngineExecution = {
    id: spec.id ?? `auto-${(autoId += 1)}`,
    accountId: spec.account ?? 'ACC1',
    contractSymbol: spec.contract ?? 'ESM26',
    symbolRoot: spec.root ?? 'ES',
    side: spec.side,
    qty: spec.qty,
    price: spec.price,
    execTimeUtc: iso(spec.at),
    pointValue: spec.pointValue ?? 50,
    tickSize: spec.tickSize ?? 0.25,
  };
  if (spec.seq !== undefined) out.seq = spec.seq;
  if (spec.commission !== undefined) out.commission = spec.commission;
  if (spec.fees !== undefined) out.fees = spec.fees;
  return out;
}

/** Build a 1s OHLCV bar `secondsFromBase` after the base instant. */
export function bar(secondsFromBase: number, o: number, h: number, l: number, c: number, v = 100): Bar {
  return { timeUtcMs: BASE_MS + secondsFromBase * 1000, open: o, high: h, low: l, close: c, volume: v };
}
