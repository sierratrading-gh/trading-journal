import { describe, expect, it } from 'vitest';
import {
  attributeTrade,
  type AttributionOrderEvent,
  type AttributionTradeInput,
} from '../src/reconstruction/risk-attribution';

const t0 = Date.UTC(2026, 6, 17, 13, 30, 0);

/** A closed 2-lot MES long: entry 5000, exit order "900", P/L $50 (5 pts × $5 × 2). */
const baseTrade = (over: Partial<AttributionTradeInput> = {}): AttributionTradeInput => ({
  direction: 'long',
  status: 'closed',
  openedAtUtc: new Date(t0),
  closedAtUtc: new Date(t0 + 10 * 60_000),
  avgEntry: 5000,
  qtyTotal: 2,
  pnl: 50,
  contractSymbol: 'MESU6.CME',
  pointValue: 5,
  tickSize: 0.25,
  entryOrderIds: ['100'],
  exitOrderId: '900',
  manualStopPrice: null,
  manualTargetPrice: null,
  minInferredRiskPoints: null,
  ...over,
});

let seq = 0;
const ev = (over: Partial<AttributionOrderEvent>): AttributionOrderEvent => ({
  internalOrderId: null,
  serviceOrderId: null,
  linkedServiceOrderId: null,
  orderType: null,
  side: null,
  price: null,
  status: 'accepted',
  contractSymbol: 'MESU6.CME',
  eventTimeUtc: new Date(t0),
  seq: ++seq,
  ...over,
});

describe('attributeTrade — bracket path', () => {
  it('attributes stop and target from children linked to the entry order (tag 137)', () => {
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'sell', price: 4990 }),
      ev({ serviceOrderId: '102', linkedServiceOrderId: '100', orderType: 'Limit', side: 'sell', price: 5020 }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBe('bracket');
    expect(r.initialStopPrice).toBe(4990);
    expect(r.initialTargetPrice).toBe(5020);
    expect(r.initialRiskPoints).toBe(10);
    expect(r.initialRiskUsd).toBe(100); // 10 pts × 2 lots × $5
    expect(r.rMultiple).toBe(0.5); // $50 / $100
  });

  it('ignores self-referencing linkage (broker acks repeat the order own id)', () => {
    const events = [
      // An ack of the ENTRY order itself: linked id == its own id, stop-typed it is not.
      ev({ serviceOrderId: '100', linkedServiceOrderId: '100', orderType: 'Market', side: 'buy' }),
      ev({ serviceOrderId: '101', linkedServiceOrderId: '101', orderType: 'Stop', side: 'sell', price: 4995 }),
    ];
    // The self-linked stop is NOT bracket-linked; with no held status it may still
    // infer (protective side) — source must not claim 'bracket'.
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBe('inferred');
    expect(r.initialStopPrice).toBe(4995);
  });

  it('attributes an unlinked client-held child logged at entry as bracket', () => {
    const events = [
      ev({
        serviceOrderId: '101',
        orderType: 'Stop',
        side: 'sell',
        price: 4992,
        status: 'held',
        eventTimeUtc: new Date(t0 + 300),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBe('bracket');
    expect(r.initialStopPrice).toBe(4992);
  });

  it('uses the order FIRST logged price as the initial stop, later modifications notwithstanding', () => {
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'sell', price: 4990 }),
      ev({
        serviceOrderId: '101',
        orderType: 'Stop',
        side: 'sell',
        price: 4980,
        status: 'modified',
        eventTimeUtc: new Date(t0 + 60_000),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.initialStopPrice).toBe(4990);
    expect(r.initialRiskPoints).toBe(10);
  });
});

describe('attributeTrade — inferred path', () => {
  it('infers from the earliest protective resting stop while open', () => {
    const events = [
      ev({
        serviceOrderId: '300',
        orderType: 'Stop',
        side: 'sell',
        price: 4985,
        eventTimeUtc: new Date(t0 + 30_000),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBe('inferred');
    expect(r.initialStopPrice).toBe(4985);
    expect(r.initialRiskPoints).toBe(15);
  });

  it('rejects a "stop" on the wrong (non-protective) side of the entry', () => {
    const events = [
      // A stop ABOVE a long's entry is not protective (e.g. a stop-entry elsewhere).
      ev({ serviceOrderId: '300', orderType: 'Stop', side: 'sell', price: 5010, eventTimeUtc: new Date(t0 + 5_000) }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBeNull();
    expect(r.initialStopPrice).toBeNull();
  });

  it('joins across symbol-format drift via canonical contracts', () => {
    const events = [
      ev({
        serviceOrderId: '300',
        orderType: 'Stop',
        side: 'sell',
        price: 4990,
        contractSymbol: 'MESU26', // CSV-style vs the trade's live-style MESU6.CME
        eventTimeUtc: new Date(t0 + 1_000),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.initialStopPrice).toBe(4990);
  });

  it('ignores events for other contracts and outside the trade window', () => {
    const events = [
      ev({ serviceOrderId: '1', orderType: 'Stop', side: 'sell', price: 4990, contractSymbol: 'ESU6.CME' }),
      ev({
        serviceOrderId: '2',
        orderType: 'Stop',
        side: 'sell',
        price: 4990,
        eventTimeUtc: new Date(t0 + 60 * 60_000), // an hour after close
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.riskSource).toBeNull();
  });
});

describe('attributeTrade — mental-stop style (the constraint)', () => {
  it('yields all-null risk (not an error) when no protective order exists', () => {
    const r = attributeTrade(baseTrade(), []);
    expect(r).toEqual({
      initialStopPrice: null,
      initialTargetPrice: null,
      closingStopPrice: null,
      initialRiskPoints: null,
      initialRiskUsd: null,
      rMultiple: null,
      riskSource: null,
      stopWidened: false,
      maxRiskPoints: null,
      exitType: null,
    });
  });
});

describe('attributeTrade — manual override', () => {
  it('manual stop beats an automatic attribution and sources as manual', () => {
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'sell', price: 4990 }),
    ];
    const r = attributeTrade(baseTrade({ manualStopPrice: 4980 }), events);
    expect(r.riskSource).toBe('manual');
    expect(r.initialStopPrice).toBe(4980);
    expect(r.initialRiskPoints).toBe(20);
    expect(r.initialRiskUsd).toBe(200);
    expect(r.rMultiple).toBe(0.25);
  });

  it('a manual target alone still marks the attribution manual and keeps risk null', () => {
    const r = attributeTrade(baseTrade({ manualTargetPrice: 5030 }), []);
    expect(r.riskSource).toBe('manual');
    expect(r.initialTargetPrice).toBe(5030);
    expect(r.initialRiskPoints).toBeNull();
    expect(r.rMultiple).toBeNull();
  });

  it('a manual stop at the entry price (zero distance) computes no R', () => {
    const r = attributeTrade(baseTrade({ manualStopPrice: 5000 }), []);
    expect(r.riskSource).toBe('manual');
    expect(r.initialRiskPoints).toBeNull();
    expect(r.rMultiple).toBeNull();
  });
});

describe('attributeTrade — stop widening', () => {
  it('flags a stop moved further from entry while open, tracking the worst distance', () => {
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'sell', price: 4990 }),
      ev({
        serviceOrderId: '101',
        orderType: 'Stop',
        side: 'sell',
        price: 4975,
        status: 'modified',
        eventTimeUtc: new Date(t0 + 2 * 60_000),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.stopWidened).toBe(true);
    expect(r.maxRiskPoints).toBe(25);
    expect(r.initialRiskPoints).toBe(10); // R stays denominated in the PLANNED risk
  });

  it('does not flag a stop tightened toward entry (trailing)', () => {
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'sell', price: 4990 }),
      ev({
        serviceOrderId: '101',
        orderType: 'Stop',
        side: 'sell',
        price: 4996,
        status: 'modified',
        eventTimeUtc: new Date(t0 + 2 * 60_000),
      }),
    ];
    const r = attributeTrade(baseTrade(), events);
    expect(r.stopWidened).toBe(false);
    expect(r.maxRiskPoints).toBe(10);
  });
});

describe('attributeTrade — exit classification', () => {
  const stopExit = ev({
    serviceOrderId: '900',
    orderType: 'Stop',
    side: 'sell',
    price: 4990,
    status: 'filled',
    eventTimeUtc: new Date(t0 + 9 * 60_000),
  });

  it('classifies a filled stop order as stop_out', () => {
    const r = attributeTrade(baseTrade(), [stopExit]);
    expect(r.exitType).toBe('stop_out');
  });

  it('classifies a filled opposite-side limit as target', () => {
    const events = [
      ev({
        serviceOrderId: '900',
        orderType: 'Limit',
        side: 'sell',
        price: 5020,
        status: 'filled',
        eventTimeUtc: new Date(t0 + 9 * 60_000),
      }),
    ];
    expect(attributeTrade(baseTrade(), events).exitType).toBe('target');
  });

  it('classifies a market flatten as manual', () => {
    const events = [
      ev({
        serviceOrderId: '900',
        orderType: 'Market',
        side: 'sell',
        status: 'filled',
        eventTimeUtc: new Date(t0 + 9 * 60_000),
      }),
    ];
    expect(attributeTrade(baseTrade(), events).exitType).toBe('manual');
  });

  it('leaves exit unclassified with no order events for the exit order', () => {
    expect(attributeTrade(baseTrade(), []).exitType).toBeNull();
  });

  it('leaves an open trade unclassified', () => {
    const open = baseTrade({ status: 'open', closedAtUtc: null, pnl: null, exitOrderId: null });
    expect(attributeTrade(open, [stopExit]).exitType).toBeNull();
  });
});

describe('attributeTrade — shorts', () => {
  it('handles the short-side geometry (stop above, target below)', () => {
    const trade = baseTrade({ direction: 'short', pnl: -100 });
    const events = [
      ev({ serviceOrderId: '101', linkedServiceOrderId: '100', orderType: 'Stop', side: 'buy', price: 5010 }),
      ev({ serviceOrderId: '102', linkedServiceOrderId: '100', orderType: 'Limit', side: 'buy', price: 4980 }),
    ];
    const r = attributeTrade(trade, events);
    expect(r.initialStopPrice).toBe(5010);
    expect(r.initialTargetPrice).toBe(4980);
    expect(r.initialRiskPoints).toBe(10);
    expect(r.rMultiple).toBe(-1); // −$100 / $100
  });
});

describe('attributeTrade — inferred-stop plausibility floor', () => {
  /** A resting sell 1 tick under a long's entry — the shape that produced +50R prints. */
  const nearTouch = () => ev({ serviceOrderId: '201', orderType: 'Stop', side: 'sell', price: 4999.75 });
  /** MES pinned at 13 ticks ⇒ floor = 13 × 0.25 × 0.25 = 0.8125 points. */
  const FLOOR = 13 * 0.25 * 0.25;

  it('disbelieves an inferred stop tighter than the floor', () => {
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: FLOOR }), [nearTouch()]);
    expect(r.initialStopPrice).toBeNull();
    expect(r.initialRiskUsd).toBeNull();
    expect(r.rMultiple).toBeNull();
    expect(r.riskSource).toBeNull();
  });

  it('keeps that same stop when no floor is armed (unpinned symbol)', () => {
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: null }), [nearTouch()]);
    expect(r.initialStopPrice).toBe(4999.75);
    expect(r.riskSource).toBe('inferred');
  });

  it('keeps an inferred stop at or beyond the floor', () => {
    const wide = ev({ serviceOrderId: '202', orderType: 'Stop', side: 'sell', price: 4995 });
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: FLOOR }), [wide]);
    expect(r.initialStopPrice).toBe(4995);
    expect(r.initialRiskPoints).toBe(5);
    expect(r.riskSource).toBe('inferred');
  });

  it('never second-guesses a bracket child, however tight', () => {
    // Explicit parent linkage (tag 137) is evidence of a real protective order.
    const bracket = ev({
      serviceOrderId: '203',
      linkedServiceOrderId: '100',
      orderType: 'Stop',
      side: 'sell',
      price: 4999.75,
    });
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: FLOOR }), [bracket]);
    expect(r.initialStopPrice).toBe(4999.75);
    expect(r.riskSource).toBe('bracket');
  });

  it('never second-guesses a manual stop, however tight', () => {
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: FLOOR, manualStopPrice: 4999.75 }), []);
    expect(r.initialStopPrice).toBe(4999.75);
    expect(r.riskSource).toBe('manual');
  });

  it('keeps an attributed target when only the stop is disbelieved', () => {
    const events = [nearTouch(), ev({ serviceOrderId: '204', orderType: 'Limit', side: 'sell', price: 5010 })];
    const r = attributeTrade(baseTrade({ minInferredRiskPoints: FLOOR }), events);
    expect(r.initialStopPrice).toBeNull();
    expect(r.initialTargetPrice).toBe(5010);
    // A target alone still yields no denominator, so the estimator takes the trade.
    expect(r.initialRiskUsd).toBeNull();
  });
});
