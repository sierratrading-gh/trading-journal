import { describe, expect, it } from 'vitest';
import {
  classifyDemandReason,
  isStrictlyBetterBars,
  resolutionSeconds,
  shouldAcceptBars,
} from '../src/market-data-policy';

describe('resolutionSeconds', () => {
  it('maps supported bar resolutions to seconds', () => {
    expect(resolutionSeconds('1s')).toBe(1);
    expect(resolutionSeconds('5s')).toBe(5);
    expect(resolutionSeconds('1m')).toBe(60);
  });
});

describe('shouldAcceptBars', () => {
  it('accepts any bars when row is absent or non-ready', () => {
    expect(shouldAcceptBars(null, { resolution: '1m', provisional: true })).toBe(true);
    expect(
      shouldAcceptBars({ status: 'pending', resolution: '1s', provisional: false }, { resolution: '1m', provisional: true }),
    ).toBe(true);
    expect(
      shouldAcceptBars({ status: 'failed', resolution: '1s', provisional: false }, { resolution: '1m', provisional: true }),
    ).toBe(true);
    expect(
      shouldAcceptBars({ status: 'gap', resolution: '1s', provisional: false }, { resolution: '1m', provisional: true }),
    ).toBe(true);
  });

  it('lets authoritative bars upgrade provisional bars, but never downgrades authoritative to provisional', () => {
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1m', provisional: true },
        { resolution: '1s', provisional: false },
      ),
    ).toBe(true);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1s', provisional: true },
        { resolution: '1m', provisional: false },
      ),
    ).toBe(true);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1s', provisional: false },
        { resolution: '1s', provisional: true },
      ),
    ).toBe(false);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1m', provisional: false },
        { resolution: '1s', provisional: true },
      ),
    ).toBe(false);
  });

  it('at equal finality, accepts equal or finer resolution and rejects coarser', () => {
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1m', provisional: true },
        { resolution: '1m', provisional: true },
      ),
    ).toBe(true);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1m', provisional: true },
        { resolution: '1s', provisional: true },
      ),
    ).toBe(true);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1s', provisional: true },
        { resolution: '1m', provisional: true },
      ),
    ).toBe(false);
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1s', provisional: false },
        { resolution: '1m', provisional: false },
      ),
    ).toBe(false);
  });

  it('honors force=true unconditionally', () => {
    expect(
      shouldAcceptBars(
        { status: 'ready', resolution: '1s', provisional: false },
        { resolution: '1m', provisional: true, force: true },
      ),
    ).toBe(true);
  });
});

describe('isStrictlyBetterBars', () => {
  it('requires strictly better finality or strictly finer resolution at same finality', () => {
    expect(
      isStrictlyBetterBars({ resolution: '1m', provisional: true }, { resolution: '1m', provisional: true }),
    ).toBe(false);
    expect(
      isStrictlyBetterBars({ resolution: '1m', provisional: true }, { resolution: '1s', provisional: true }),
    ).toBe(true);
    expect(
      isStrictlyBetterBars({ resolution: '1m', provisional: true }, { resolution: '1m', provisional: false }),
    ).toBe(true);
    expect(
      isStrictlyBetterBars({ resolution: '1s', provisional: false }, { resolution: '1s', provisional: false }),
    ).toBe(false);
  });
});

describe('classifyDemandReason', () => {
  it('flags missing for absent/pending, upgrade for provisional or >1s, and null for settled 1s/gap/failed', () => {
    expect(classifyDemandReason(null)).toBe('missing');
    expect(classifyDemandReason({ status: 'pending', resolution: '1s', provisional: false })).toBe('missing');
    expect(classifyDemandReason({ status: 'ready', resolution: '1s', provisional: true })).toBe('upgrade');
    expect(classifyDemandReason({ status: 'ready', resolution: '1m', provisional: false })).toBe('upgrade');
    expect(classifyDemandReason({ status: 'ready', resolution: '1s', provisional: false })).toBeNull();
    expect(classifyDemandReason({ status: 'gap', resolution: '1s', provisional: false })).toBeNull();
    expect(classifyDemandReason({ status: 'failed', resolution: '1s', provisional: false })).toBeNull();
  });
});
