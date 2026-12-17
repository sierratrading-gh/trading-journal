import { describe, expect, it } from 'vitest';
import {
  clusterDecisions,
  buildDecisionKey,
  DECISION_BURST_WINDOW_SEC,
  type ClusterableTrade,
} from '../src/decisions/clustering';

const T = (
  id: string,
  accountId: string,
  openedAtMs: number,
  canonicalSymbol = 'MESU6',
  direction = 'long',
): ClusterableTrade => ({ id, accountId, canonicalSymbol, direction, openedAtMs });

const t0 = Date.UTC(2026, 6, 17, 13, 30, 0);
const WINDOW_MS = DECISION_BURST_WINDOW_SEC * 1000;

describe('clusterDecisions', () => {
  it('groups a tight copy-fleet burst (same symbol+direction, all within the window) into one decision', () => {
    const trades = [
      T('t1', 'A1', t0),
      T('t2', 'A2', t0 + 120),
      T('t3', 'A3', t0 + 480),
      T('t4', 'A4', t0 + 950), // whole burst spans <1s — well inside the 2s window
    ];
    const clusters = clusterDecisions(trades);
    expect(clusters.length).toBe(1);
    expect(clusters[0]!.tradeIds).toEqual(['t1', 't2', 't3', 't4']);
    expect(clusters[0]!.anchorOpenedAtMs).toBe(t0);
    expect(clusters[0]!.key).toBe(buildDecisionKey('MESU6', 'long', t0));
  });

  it('does not let a burst chain transitively past the window (anchored, not rolling)', () => {
    // Each consecutive gap (1.5s) is under the window, but t3 is 3s from the anchor. A
    // rolling chain would merge all three; the anchored window must cut t3 off — proving
    // an unrelated later entry cannot be dragged in via an intermediate one.
    const clusters = clusterDecisions([
      T('t1', 'A1', t0),
      T('t2', 'A2', t0 + 1500),
      T('t3', 'A3', t0 + 3000),
    ]);
    expect(clusters.map((c) => c.tradeIds)).toEqual([['t1', 't2'], ['t3']]);
  });

  it('keeps two coincidental same-direction entries separate when spaced beyond the window', () => {
    const clusters = clusterDecisions([T('t1', 'A1', t0), T('t2', 'A2', t0 + WINDOW_MS + 1)]);
    expect(clusters.length).toBe(2);
    expect(clusters.map((c) => c.tradeIds)).toEqual([['t1'], ['t2']]);
  });

  it('includes a member exactly at the window edge', () => {
    const clusters = clusterDecisions([T('t1', 'A1', t0), T('t2', 'A2', t0 + WINDOW_MS)]);
    expect(clusters.length).toBe(1);
    expect(clusters[0]!.tradeIds).toEqual(['t1', 't2']);
  });

  it('splits on symbol and on direction', () => {
    const clusters = clusterDecisions([
      T('t1', 'A1', t0, 'MESU6', 'long'),
      T('t2', 'A2', t0 + 100, 'MNQU6', 'long'),
      T('t3', 'A3', t0 + 200, 'MESU6', 'short'),
    ]);
    expect(clusters.length).toBe(3);
  });

  it('splits on a repeated account even inside the window: the same account cannot be in one decision twice', () => {
    // All four opens are within a 2s window, but A1/A2 each appear twice (a fast
    // fleet-wide re-entry), so it must resolve to two decisions, not one.
    const clusters = clusterDecisions([
      T('t1', 'A1', t0),
      T('t2', 'A2', t0 + 200),
      T('t3', 'A1', t0 + 800),
      T('t4', 'A2', t0 + 1000),
    ]);
    expect(clusters.length).toBe(2);
    expect(clusters.map((c) => c.tradeIds)).toEqual([
      ['t1', 't2'],
      ['t3', 't4'],
    ]);
  });

  it('makes singleton decisions for solo trades (no copying is inferred)', () => {
    const clusters = clusterDecisions([T('t1', 'A1', t0, 'ESU6', 'short')]);
    expect(clusters.length).toBe(1);
    expect(clusters[0]!.tradeIds).toEqual(['t1']);
  });

  it('is deterministic under input reordering (id tie-break on equal timestamps)', () => {
    const trades = [
      T('t1', 'A1', t0),
      T('t2', 'A2', t0), // same millisecond
      T('t3', 'A3', t0 + 500),
    ];
    const a = clusterDecisions(trades);
    const b = clusterDecisions([...trades].reverse());
    expect(a).toEqual(b);
    expect(a[0]!.tradeIds).toEqual(['t1', 't2', 't3']);
  });

  it('honors a custom window (e.g. a slower copier)', () => {
    const trades = [T('t1', 'A1', t0), T('t2', 'A2', t0 + 3500)];
    expect(clusterDecisions(trades)).toHaveLength(2); // default 2s → split
    expect(clusterDecisions(trades, 5)).toHaveLength(1); // 5s window → merged
  });

  it('handles the empty input', () => {
    expect(clusterDecisions([])).toEqual([]);
  });

  describe('manual overrides', () => {
    it('a shared override key merges trades regardless of timing (user merge beats the window)', () => {
      const clusters = clusterDecisions([
        { ...T('t1', 'A1', t0), overrideKey: 'grp:x' },
        { ...T('t2', 'A2', t0 + 60_000), overrideKey: 'grp:x' }, // a full minute apart
      ]);
      expect(clusters.length).toBe(1);
      expect(clusters[0]!.key).toBe('decm:grp:x');
      expect(clusters[0]!.tradeIds).toEqual(['t1', 't2']);
      expect(clusters[0]!.anchorOpenedAtMs).toBe(t0);
    });

    it('a unique override key forces a singleton even inside a burst (user split beats the window)', () => {
      const clusters = clusterDecisions([
        T('t1', 'A1', t0),
        { ...T('t2', 'A2', t0 + 300), overrideKey: 'solo:y' }, // inside the 2s burst
        T('t3', 'A3', t0 + 600),
      ]);
      expect(clusters.length).toBe(2);
      const manual = clusters.find((c) => c.key === 'decm:solo:y')!;
      expect(manual.tradeIds).toEqual(['t2']);
      const auto = clusters.find((c) => c.key.startsWith('dec:'))!;
      expect(auto.tradeIds).toEqual(['t1', 't3']);
    });

    it('manual decisions keep a stable key when late members shift the anchor', () => {
      const before = clusterDecisions([{ ...T('t2', 'A2', t0 + 500), overrideKey: 'grp:z' }]);
      const after = clusterDecisions([
        { ...T('t1', 'A1', t0), overrideKey: 'grp:z' }, // earlier member arrives later
        { ...T('t2', 'A2', t0 + 500), overrideKey: 'grp:z' },
      ]);
      expect(before[0]!.key).toBe(after[0]!.key); // identity survives the anchor shift
      expect(after[0]!.anchorOpenedAtMs).toBe(t0);
    });

    it('is deterministic with a mix of manual and automatic clusters', () => {
      const trades = [
        { ...T('t1', 'A1', t0), overrideKey: 'grp:x' },
        T('t2', 'A2', t0 + 100),
        { ...T('t3', 'A3', t0 + 200), overrideKey: 'grp:x' },
        T('t4', 'A4', t0 + 300),
      ];
      const a = clusterDecisions(trades);
      const b = clusterDecisions([...trades].reverse());
      expect(a).toEqual(b);
      expect(a.map((c) => c.tradeIds)).toEqual([['t1', 't3'], ['t2', 't4']]);
    });
  });
});
