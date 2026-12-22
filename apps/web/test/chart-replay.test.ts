import { describe, expect, it } from 'vitest';
import type { BarDto, ChartMarkerDto } from '@trading-journal/shared';
import {
  computeReplayBounds,
  findBarIndexAtOrBefore,
  findPrevNextMarkerTs,
  sliceBarsUpToTs,
  sliceMarkersUpToTs,
} from '../src/components/chartReplay';

const makeBars = (count: number, startTs = 1_700_000_000, step = 60): BarDto[] =>
  Array.from({ length: count }, (_, i) => ({
    time: startTs + i * step,
    open: 5500 + i,
    high: 5502 + i,
    low: 5499 + i,
    close: 5501 + i,
    volume: 100,
  }));

describe('chartReplay utilities', () => {
  it('computes trade-scoped replay bounds with context padding and full session bounds without focus', () => {
    const bars = makeBars(100, 1000, 10);
    const full = computeReplayBounds(bars);
    expect(full).toEqual({ startIndex: 0, endIndex: 99 });

    const trade = computeReplayBounds(bars, { from: 1300, to: 1500 }, 10);
    expect(trade).toEqual({ startIndex: 20, endIndex: 60 });
  });

  it('finds bar index at or before target timestamp via binary search', () => {
    const bars = makeBars(10, 1000, 60);
    expect(findBarIndexAtOrBefore(bars, 900)).toBe(0);
    expect(findBarIndexAtOrBefore(bars, 1060)).toBe(1);
    expect(findBarIndexAtOrBefore(bars, 1095)).toBe(1);
    expect(findBarIndexAtOrBefore(bars, 9999)).toBe(9);
  });

  it('slices bars and markers strictly up to cutoffTs without leaking future fills', () => {
    const bars = makeBars(5, 1000, 60);
    const markers: ChartMarkerDto[] = [
      { time: 1060, price: 5501, side: 'buy', qty: 1, kind: 'entry' },
      { time: 1180, price: 5504, side: 'sell', qty: 1, kind: 'exit' },
    ];
    expect(sliceBarsUpToTs(bars, 1120)).toHaveLength(3);
    expect(sliceMarkersUpToTs(markers, 1120)).toHaveLength(1);
    expect(sliceMarkersUpToTs(markers, 1180)).toHaveLength(2);
  });

  it('finds previous and next marker timestamps for session fill jumping', () => {
    const markers: ChartMarkerDto[] = [
      { time: 1000, price: 5500, side: 'buy', qty: 1, kind: 'entry' },
      { time: 1200, price: 5505, side: 'sell', qty: 1, kind: 'exit' },
      { time: 1500, price: 5510, side: 'buy', qty: 2, kind: 'entry' },
    ];
    expect(findPrevNextMarkerTs(markers, 1200)).toEqual({ prevTs: 1000, nextTs: 1500 });
    expect(findPrevNextMarkerTs(markers, 1000)).toEqual({ prevTs: null, nextTs: 1200 });
    expect(findPrevNextMarkerTs(markers, 1500)).toEqual({ prevTs: 1200, nextTs: null });
  });
});
