import { describe, it, expect } from 'vitest';
import {
  parseImportTemplate,
  sniffDelimiter,
  suggestColumnMapping,
  suggestImportTemplate,
} from '../src/import';

// The real Sierra "Trade Activity Log" header (29 tab-separated columns).
const SIERRA_COLUMNS = [
  'ActivityType', 'DateTime', 'TransDateTime', 'Symbol', 'OrderActionSource', 'InternalOrderID',
  'ServiceOrderID', 'OrderType', 'Quantity', 'BuySell', 'Price', 'Price2', 'OrderStatus',
  'FillPrice', 'FilledQuantity', 'TradeAccount', 'OpenClose', 'ParentInternalOrderID',
  'PositionQuantity', 'FillExecutionServiceID', 'HighDuringPosition', 'LowDuringPosition', 'Note',
  'AccountBalance', 'ExchangeOrderID', 'ClientOrderID', 'TimeInForce', 'Username', 'IsAutomated',
];
const SIERRA_HEADER_LINE = SIERRA_COLUMNS.join('\t');

describe('sniffDelimiter', () => {
  it('detects tab vs comma', () => {
    expect(sniffDelimiter(SIERRA_HEADER_LINE)).toBe('\t');
    expect(sniffDelimiter('Time,Account,Symbol,Side,Qty,Price')).toBe(',');
  });
});

describe('suggestColumnMapping', () => {
  it('maps the real Sierra header, preferring Quantity and FillPrice', () => {
    const m = suggestColumnMapping(SIERRA_COLUMNS);
    expect(m.execTime).toBe('DateTime'); // not TransDateTime
    expect(m.account).toBe('TradeAccount'); // not Account
    expect(m.contractSymbol).toBe('Symbol');
    expect(m.side).toBe('BuySell');
    expect(m.price).toBe('FillPrice'); // not the order's Price column
    // Critical: per-fill Quantity, never the cumulative FilledQuantity.
    expect(m.qty).toBe('Quantity');
    // Order id + fill id auto-map for dedup (ServiceOrderID preferred over InternalOrderID).
    expect(m.orderId).toBe('ServiceOrderID');
    expect(m.fillId).toBe('FillExecutionServiceID');
    expect(m.externalId).toBeUndefined();
  });

  it('prefers ServiceOrderID for orderId but falls back to InternalOrderID', () => {
    expect(suggestColumnMapping(['InternalOrderID', 'FillExecutionServiceID']).orderId).toBe('InternalOrderID');
    expect(suggestColumnMapping(['ServiceOrderID', 'InternalOrderID']).orderId).toBe('ServiceOrderID');
  });

  it('matches case/spacing/underscore-insensitively for other providers', () => {
    const m = suggestColumnMapping(['Fill Time', 'account_id', 'Ticker', 'B/S', 'Size', 'Avg Fill Price']);
    expect(m.execTime).toBe('Fill Time');
    expect(m.account).toBe('account_id');
    expect(m.contractSymbol).toBe('Ticker');
    expect(m.side).toBe('B/S');
    expect(m.qty).toBe('Size');
    expect(m.price).toBe('Avg Fill Price');
  });
});

describe('suggestImportTemplate', () => {
  it('defaults a Sierra file to tab + price scale 100', () => {
    const t = suggestImportTemplate(SIERRA_COLUMNS, SIERRA_HEADER_LINE);
    expect(t.options.delimiter).toBe('\t');
    expect(t.options.priceScale).toBe(100);
    expect(t.mapping.qty).toBe('Quantity');
    expect(t.mapping.orderId).toBe('ServiceOrderID');
    expect(t.mapping.fillId).toBe('FillExecutionServiceID');
    expect(t.options.sourceTimezone).toBe('UTC');
  });

  it('defaults a generic comma file to no scaling', () => {
    const headers = ['Time', 'Account', 'Symbol', 'Side', 'Qty', 'Price'];
    const t = suggestImportTemplate(headers, headers.join(','), { sourceTimezone: 'Europe/Madrid' });
    expect(t.options.delimiter).toBe(',');
    expect(t.options.priceScale).toBe(1);
    expect(t.options.sourceTimezone).toBe('Europe/Madrid');
  });

  it('maps Tradovate Fills CSV side to B/S rather than numeric _action', () => {
    const headers = [
      '_id',
      '_orderId',
      '_contractId',
      '_timestamp',
      '_tradeDate',
      '_action',
      '_qty',
      '_price',
      '_active',
      '_accountId',
      'Fill ID',
      'Order ID',
      'Timestamp',
      'Date',
      'Account',
      'B/S',
      'Quantity',
      'Price',
      '_priceFormat',
      '_priceFormatType',
      '_tickSize',
      'Contract',
      'Product',
      'Product Description',
      'commission',
    ];
    const t = suggestImportTemplate(headers, headers.join(','));
    expect(t.options.delimiter).toBe(',');
    expect(t.options.priceScale).toBe(1);
    expect(t.mapping.side).toBe('B/S');
    expect(t.mapping.execTime).toBe('_timestamp');
    expect(t.mapping.account).toBe('Account');
    expect(t.mapping.contractSymbol).toBe('Contract');
    expect(t.mapping.qty).toBe('Quantity');
    expect(t.mapping.price).toBe('_price');
    expect(t.mapping.orderId).toBe('_orderId');
    expect(t.mapping.fillId).toBe('Fill ID');
  });
});

describe('parseImportTemplate', () => {
  const valid = {
    mapping: {
      execTime: 'DateTime',
      account: 'TradeAccount',
      contractSymbol: 'Symbol',
      side: 'BuySell',
      qty: 'Quantity',
      price: 'FillPrice',
    },
    options: {
      sourceTimezone: 'America/Chicago',
      buyValues: ['Buy'],
      sellValues: ['Sell'],
      decimalSeparator: '.',
      delimiter: '\t',
      stripThousands: true,
      priceScale: 100,
    },
  };

  it('accepts a valid template and normalizes it', () => {
    const t = parseImportTemplate(valid);
    expect(t.mapping.qty).toBe('Quantity');
    expect(t.options.priceScale).toBe(100);
    expect(t.options.sourceTimezone).toBe('America/Chicago');
    expect(t.source).toBe('sierra_csv');
  });

  it('throws when a required field is unmapped', () => {
    const broken = { ...valid, mapping: { ...valid.mapping, price: '' } };
    expect(() => parseImportTemplate(broken)).toThrow(/price/);
  });

  it('coerces bad options to safe defaults', () => {
    const t = parseImportTemplate({ ...valid, options: { ...valid.options, priceScale: -5, buyValues: [] } });
    expect(t.options.priceScale).toBe(1); // non-positive → 1 (no scaling)
    expect(t.options.buyValues.length).toBeGreaterThan(0); // empty → default vocab
  });
});
