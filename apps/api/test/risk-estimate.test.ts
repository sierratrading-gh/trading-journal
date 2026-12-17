import { describe, it, expect } from 'vitest';
import { estimateRisk, type RiskEstimateInput } from '../src/reconstruction/risk-estimate';

// MNQ: $2/point, 0.25 tick. A 44-tick reference is 11 points / $22 per contract.
const MNQ = { pointValue: 2 };
const REF_11PT = { referenceRiskPoints: 11 };

/** A closed 1-lot MNQ trade that made `pnl`. */
function trade(pnl: number | null, over: Partial<RiskEstimateInput> = {}): RiskEstimateInput {
  return { status: 'closed', pnl, qtyTotal: 1, ...MNQ, ...over };
}

describe('estimateRisk', () => {
  it('measures P/L against the symbol reference risk', () => {
    // 11 pts x 1 lot x $2 = $22 of risk; $44 profit ⇒ +2R.
    const e = estimateRisk(trade(44), REF_11PT)!;
    expect(e.initialRiskPoints).toBe(11);
    expect(e.initialRiskUsd).toBe(22);
    expect(e.rMultiple).toBe(2);
  });

  it('scales the denominator with size, leaving R per-contract', () => {
    const one = estimateRisk(trade(44), REF_11PT)!;
    const three = estimateRisk(trade(132, { qtyTotal: 3 }), REF_11PT)!;
    expect(three.initialRiskUsd).toBe(one.initialRiskUsd * 3);
    expect(three.rMultiple).toBe(one.rMultiple); // 3x the size for 3x the P/L is the same R
  });

  // The reason this estimator replaced the MAE-derived one: a denominator that moves with
  // the outcome flatters winners and flattens losers. These two pin that it cannot happen.
  it('gives the same denominator to a winner and a loser of the same size', () => {
    const winner = estimateRisk(trade(500), REF_11PT)!;
    const loser = estimateRisk(trade(-500), REF_11PT)!;
    expect(winner.initialRiskUsd).toBe(loser.initialRiskUsd);
    expect(winner.rMultiple).toBe(-loser.rMultiple!);
  });

  it('lets a large loss print a large negative R instead of pinning near -1R', () => {
    const ordinary = estimateRisk(trade(-22), REF_11PT)!;
    const blowUp = estimateRisk(trade(-220), REF_11PT)!;
    expect(ordinary.rMultiple).toBe(-1);
    expect(blowUp.rMultiple).toBe(-10);
  });

  it('refuses to estimate without a reference', () => {
    expect(estimateRisk(trade(44), { referenceRiskPoints: null })).toBeNull();
    expect(estimateRisk(trade(44), { referenceRiskPoints: 0 })).toBeNull();
  });

  it('refuses to estimate an open trade', () => {
    expect(estimateRisk(trade(null, { status: 'open' }), REF_11PT)).toBeNull();
  });

  it('refuses to estimate a sizeless trade', () => {
    expect(estimateRisk(trade(44, { qtyTotal: 0 }), REF_11PT)).toBeNull();
  });

  it('needs no market data — an excursion-less trade still gets an R', () => {
    // The whole point of dropping MAE: coverage no longer depends on bars being present.
    expect(estimateRisk(trade(44), REF_11PT)).not.toBeNull();
  });
});
