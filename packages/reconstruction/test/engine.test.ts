import { describe, it, expect } from 'vitest';
import { reconstructTrades } from '../src/engine';
import { ex, iso } from './fixtures';

describe('reconstructTrades — basic round trips', () => {
  it('reconstructs a simple long trade', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 60 }),
    ]);
    expect(trades).toHaveLength(1);
    const t = trades[0]!;
    expect(t.direction).toBe('long');
    expect(t.status).toBe('closed');
    expect(t.qtyTotal).toBe(1);
    expect(t.avgEntry).toBe(5400);
    expect(t.avgExit).toBe(5405);
    expect(t.pnlPoints).toBe(5);
    expect(t.pnlTicks).toBe(20); // 5 / 0.25
    expect(t.grossPnl).toBe(250); // 5 * 50
    expect(t.netPnl).toBeNull(); // no commission data
    expect(t.hasCommissionData).toBe(false);
    expect(t.durationSec).toBe(60);
    expect(t.numEntries).toBe(1);
    expect(t.numExits).toBe(1);
    expect(t.numExecutions).toBe(2);
    expect(t.openedAtUtc).toBe(iso(0));
    expect(t.closedAtUtc).toBe(iso(60));
  });

  it('reconstructs a simple short trade (profit when price falls)', () => {
    const trades = reconstructTrades([
      ex({ side: 'sell', qty: 2, price: 5410, at: 0 }),
      ex({ side: 'buy', qty: 2, price: 5400, at: 30 }),
    ]);
    expect(trades).toHaveLength(1);
    const t = trades[0]!;
    expect(t.direction).toBe('short');
    expect(t.qtyTotal).toBe(2);
    expect(t.pnlPoints).toBe(20); // (5410 - 5400) * 2
    expect(t.grossPnl).toBe(1000);
    expect(t.avgEntry).toBe(5410);
    expect(t.avgExit).toBe(5400);
  });
});

describe('reconstructTrades — scaling', () => {
  it('averages the entry price on a scale-in', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'buy', qty: 1, price: 5402, at: 10 }),
      ex({ side: 'sell', qty: 2, price: 5410, at: 20 }),
    ]);
    const t = trades[0]!;
    expect(t.avgEntry).toBe(5401); // (5400 + 5402) / 2
    expect(t.qtyTotal).toBe(2);
    expect(t.pnlPoints).toBe(18); // (5410 - 5401) * 2
    expect(t.grossPnl).toBe(900);
    expect(t.numEntries).toBe(2);
    expect(t.numExits).toBe(1);
  });

  it('realizes P/L per scale-out against the running average', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 2, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 10 }),
      ex({ side: 'sell', qty: 1, price: 5410, at: 20 }),
    ]);
    const t = trades[0]!;
    expect(t.qtyTotal).toBe(2);
    expect(t.pnlPoints).toBe(15); // (5405-5400) + (5410-5400)
    expect(t.grossPnl).toBe(750);
    expect(t.avgExit).toBe(5407.5); // (5405 + 5410) / 2
  });
});

describe('reconstructTrades — flips and opens', () => {
  it('keeps a direction flip as one flat-to-flat trade', () => {
    // long 2 -> sell 3 (now short 1) -> buy 1 (flat)
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 2, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 3, price: 5410, at: 10 }),
      ex({ side: 'buy', qty: 1, price: 5405, at: 20 }),
    ]);
    expect(trades).toHaveLength(1);
    const t = trades[0]!;
    expect(t.flipped).toBe(true);
    expect(t.direction).toBe('long'); // initial direction out of flat
    expect(t.status).toBe('closed');
    expect(t.qtyTotal).toBe(2); // peak absolute position
    // close 2 long @5410 = +20; then short 1 @5410, cover @5405 = +5
    expect(t.pnlPoints).toBe(25);
    expect(t.grossPnl).toBe(1250);
  });

  it('emits an open trade for an unclosed position (overnight hold)', () => {
    const trades = reconstructTrades([ex({ side: 'buy', qty: 1, price: 5400, at: 0 })]);
    expect(trades).toHaveLength(1);
    const t = trades[0]!;
    expect(t.status).toBe('open');
    expect(t.closedAtUtc).toBeNull();
    expect(t.pnlPoints).toBeNull();
    expect(t.grossPnl).toBeNull();
    expect(t.avgExit).toBeNull();
    expect(t.durationSec).toBeNull();
  });
});

describe('reconstructTrades — commissions', () => {
  it('computes net P/L when commissions/fees are present', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0, commission: 2.1, fees: 0.15 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 60, commission: 2.1, fees: 0.15 }),
    ]);
    const t = trades[0]!;
    expect(t.hasCommissionData).toBe(true);
    expect(t.grossPnl).toBe(250);
    expect(t.totalCommission).toBe(4.2);
    expect(t.totalFees).toBe(0.3);
    expect(t.netPnl).toBe(245.5); // 250 - 4.2 - 0.3
  });
});

describe('reconstructTrades — multiple contracts and accounts', () => {
  it('nets concurrent positions in different contracts independently', () => {
    const trades = reconstructTrades([
      ex({ contract: 'ESM26', root: 'ES', side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ contract: 'NQM26', root: 'NQ', side: 'sell', qty: 1, price: 18000, at: 5, pointValue: 20 }),
      ex({ contract: 'ESM26', root: 'ES', side: 'sell', qty: 1, price: 5405, at: 10 }),
      ex({ contract: 'NQM26', root: 'NQ', side: 'buy', qty: 1, price: 17990, at: 15, pointValue: 20 }),
    ]);
    expect(trades).toHaveLength(2);
    const es = trades.find((t) => t.contractSymbol === 'ESM26')!;
    const nq = trades.find((t) => t.contractSymbol === 'NQM26')!;
    expect(es.pnlPoints).toBe(5);
    expect(es.grossPnl).toBe(250);
    expect(nq.direction).toBe('short');
    expect(nq.pnlPoints).toBe(10); // (18000 - 17990)
    expect(nq.grossPnl).toBe(200); // 10 * 20
  });

  it('separates two sequential round trips on the same contract', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'sell', qty: 1, price: 5405, at: 10 }),
      ex({ side: 'buy', qty: 1, price: 5406, at: 20 }),
      ex({ side: 'sell', qty: 1, price: 5402, at: 30 }),
    ]);
    expect(trades).toHaveLength(2);
    expect(trades[0]!.pnlPoints).toBe(5);
    expect(trades[1]!.pnlPoints).toBe(-4); // losing trade
    expect(trades[1]!.grossPnl).toBe(-200);
  });
});

describe('reconstructTrades — determinism & idempotency', () => {
  const execs = [
    ex({ id: 'a', side: 'buy', qty: 1, price: 5400, at: 0 }),
    ex({ id: 'b', side: 'buy', qty: 1, price: 5402, at: 10 }),
    ex({ id: 'c', side: 'sell', qty: 2, price: 5410, at: 20 }),
  ];

  it('produces identical output across runs (idempotent)', () => {
    const a = reconstructTrades(execs);
    const b = reconstructTrades(execs);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('is independent of input ordering (sorts by time, seq, id)', () => {
    const shuffled = [execs[2]!, execs[0]!, execs[1]!];
    const a = reconstructTrades(execs);
    const b = reconstructTrades(shuffled);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('breaks identical timestamps deterministically with seq', () => {
    const trades = reconstructTrades([
      ex({ id: 'x', side: 'buy', qty: 1, price: 5400, at: 0, seq: 1 }),
      ex({ id: 'y', side: 'buy', qty: 1, price: 5404, at: 0, seq: 2 }),
      ex({ id: 'z', side: 'sell', qty: 2, price: 5410, at: 0, seq: 3 }),
    ]);
    expect(trades).toHaveLength(1);
    expect(trades[0]!.avgEntry).toBe(5402);
    expect(trades[0]!.key).toBe('ACC1|ESM26|x'); // anchored on the opening execution's id
  });

  it("keeps an existing trade's key stable when earlier fills are backfilled", () => {
    // A round trip opened by execution "open1".
    const original = reconstructTrades([
      ex({ id: 'open1', side: 'buy', qty: 1, price: 5400, at: 100 }),
      ex({ id: 'close1', side: 'sell', qty: 1, price: 5405, at: 110 }),
    ]);
    expect(original).toHaveLength(1);
    const originalKey = original[0]!.key;
    expect(originalKey).toBe('ACC1|ESM26|open1');

    // Backfill an *earlier*, separate round trip in a later import. A positional
    // key would renumber and change the first trade's identity; anchoring on the
    // opening execution id keeps it stable, so its annotations survive.
    const withBackfill = reconstructTrades([
      ex({ id: 'early1', side: 'buy', qty: 1, price: 5390, at: 0 }),
      ex({ id: 'early2', side: 'sell', qty: 1, price: 5395, at: 10 }),
      ex({ id: 'open1', side: 'buy', qty: 1, price: 5400, at: 100 }),
      ex({ id: 'close1', side: 'sell', qty: 1, price: 5405, at: 110 }),
    ]);
    expect(withBackfill).toHaveLength(2);
    const stable = withBackfill.find((t) => t.key === originalKey);
    expect(stable).toBeDefined();
    expect(stable!.openedAtUtc).toBe(iso(100));
  });

  it('exposes running positions aligned with executions', () => {
    const trades = reconstructTrades([
      ex({ id: 'a', side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ id: 'b', side: 'buy', qty: 1, price: 5402, at: 10 }),
      ex({ id: 'c', side: 'sell', qty: 2, price: 5410, at: 20 }),
    ]);
    const t = trades[0]!;
    expect(t.executionIds).toEqual(['a', 'b', 'c']);
    expect(t.runningPositions).toEqual([1, 2, 0]);
  });
});

describe('reconstructTrades — position segments for MFE/MAE', () => {
  it('builds contiguous segments with running average, excluding the close', () => {
    const trades = reconstructTrades([
      ex({ side: 'buy', qty: 1, price: 5400, at: 0 }),
      ex({ side: 'buy', qty: 1, price: 5402, at: 10 }),
      ex({ side: 'sell', qty: 2, price: 5410, at: 20 }),
    ]);
    const segs = trades[0]!.positionSegments;
    expect(segs).toEqual([
      { fromUtc: iso(0), toUtc: iso(10), position: 1, avgPrice: 5400 },
      { fromUtc: iso(10), toUtc: iso(20), position: 2, avgPrice: 5401 },
    ]);
  });
});

describe('reconstructTrades — validation', () => {
  it('throws on non-positive quantity', () => {
    expect(() => reconstructTrades([ex({ side: 'buy', qty: 0, price: 5400, at: 0 })])).toThrow();
  });
});
