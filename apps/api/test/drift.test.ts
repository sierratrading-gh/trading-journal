import { describe, expect, it } from 'vitest';
import { findDriftCandidates, type DriftExecutionInput } from '../src/reconcile/drift';

const exec = (over: Partial<DriftExecutionInput> & Pick<DriftExecutionInput, 'id' | 'contractSymbol' | 'side' | 'qty'>): DriftExecutionInput => ({
  execTimeUtc: '2026-06-26T15:00:00.000Z',
  fromTradeHasAnnotations: false,
  ...over,
});

describe('findDriftCandidates', () => {
  it('matches a different raw spelling of the same canonical contract and projects to flat', () => {
    // Open trade: long 2 of MESM26 (stored raw as MESM26_FUT_CME). The closing sells
    // arrived under the single-digit-year spelling MESM6.CME → never netted.
    const { candidates, projectedOpenQty } = findDriftCandidates(
      { contractSymbol: 'MESM26_FUT_CME', openQty: 2, referenceYear: 2026 },
      [
        exec({ id: 'a', contractSymbol: 'MESM6.CME', side: 'sell', qty: 1, execTimeUtc: '2026-06-26T15:10:00.000Z' }),
        exec({ id: 'b', contractSymbol: 'MESM6.CME', side: 'sell', qty: 1, execTimeUtc: '2026-06-26T15:20:00.000Z' }),
      ],
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      contractSymbol: 'MESM6.CME',
      canonicalSymbol: 'MESM26',
      netSignedQty: -2,
      numExecutions: 2,
      offsetsPosition: true,
      firstExecUtc: '2026-06-26T15:10:00.000Z',
      lastExecUtc: '2026-06-26T15:20:00.000Z',
    });
    expect(candidates[0]!.executionIds).toEqual(['a', 'b']);
    expect(projectedOpenQty).toBe(0); // 2 long + (-2) = flat
  });

  it('ignores the trade\'s own symbol and unrelated contracts', () => {
    const { candidates, projectedOpenQty } = findDriftCandidates(
      { contractSymbol: 'MESM26', openQty: 1, referenceYear: 2026 },
      [
        exec({ id: 'same', contractSymbol: 'MESM26', side: 'sell', qty: 1 }), // own symbol
        exec({ id: 'other-root', contractSymbol: 'MNQM26', side: 'sell', qty: 1 }), // different contract
        exec({ id: 'other-month', contractSymbol: 'MESU26', side: 'sell', qty: 1 }), // different expiry
      ],
    );
    expect(candidates).toHaveLength(0);
    expect(projectedOpenQty).toBe(1);
  });

  it('flags same-direction groups as non-offsetting and excludes them from the projection', () => {
    // A separate add in the drifted spelling that does NOT reduce the long position.
    const { candidates, projectedOpenQty } = findDriftCandidates(
      { contractSymbol: 'ESM26', openQty: 3, referenceYear: 2026 },
      [exec({ id: 'x', contractSymbol: 'ESM6', side: 'buy', qty: 2 })],
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.offsetsPosition).toBe(false);
    expect(projectedOpenQty).toBe(3); // non-offsetting groups don't move the projection
  });

  it('surfaces the annotation warning when a drifted leg belongs to an annotated trade', () => {
    const { candidates } = findDriftCandidates(
      { contractSymbol: 'NQZ25', openQty: -1, referenceYear: 2025 },
      [exec({ id: 'p', contractSymbol: 'NQZ5', side: 'buy', qty: 1, fromTradeHasAnnotations: true })],
    );
    expect(candidates[0]!.offsetsPosition).toBe(true); // buy offsets a short
    expect(candidates[0]!.fromTradeHasAnnotations).toBe(true);
  });
});
