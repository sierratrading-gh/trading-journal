import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { detectAndParseStatement } from '../src/import/parsers/format-registry';
import { parseFlexibleNumber, parseStatementTimestamp } from '../src/import/parsers/number-time';

/** Minimal valid ZIP/.xlsx builder for unit testing XTB workbook parsing. */
function buildMinimalZip(files: Record<string, string>): Buffer {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const rawBuf = Buffer.from(content, 'utf-8');
    const compBuf = deflateRawSync(rawBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localChunks.push(local, compBuf);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralChunks.push(central);

    offset += local.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

describe('parseFlexibleNumber & parseStatementTimestamp', () => {
  it('parses US, European, currency, and accounting negative numbers', () => {
    expect(parseFlexibleNumber('$1,234.56')).toBe(1234.56);
    expect(parseFlexibleNumber('(45.20)')).toBe(-45.2);
    expect(parseFlexibleNumber('1.234,56')).toBe(1234.56);
    expect(parseFlexibleNumber('-€99,50')).toBe(-99.5);
    expect(parseFlexibleNumber('')).toBeNull();
  });

  it('parses IBKR Flex, MetaTrader, US, and explicit offset timestamps', () => {
    expect(parseStatementTimestamp('20260105;093000', 'America/New_York')).toBe('2026-01-05T14:30:00.000Z');
    expect(parseStatementTimestamp('2026.07.05 04:00:00', 'Europe/Helsinki')).toBe('2026-07-05T01:00:00.000Z');
    expect(parseStatementTimestamp('01/05/2026 09:30:00 AM', 'America/New_York')).toBe('2026-01-05T14:30:00.000Z');
    expect(parseStatementTimestamp('2026-01-05T14:30:00Z', 'America/New_York')).toBe('2026-01-05T14:30:00.000Z');
  });
});

describe('detectAndParseStatement — auto-detected broker & migration formats', () => {
  it('leaves Sierra Chart Trade Activity Log on the dedicated Sierra template path', () => {
    const csv = 'DateTime\tTradeAccount\tSymbol\tBuySell\tQuantity\tFillPrice\tServiceOrderID\tFillExecutionServiceID\n2026-06-01 13:30:00.000\tAPEX-1\tMESU6\tBuy\t1\t550000\t100\t200\n';
    expect(detectAndParseStatement(Buffer.from(csv))).toBeNull();
  });

  it('detects and parses NinjaTrader 8 executions preserving multi-account copy trades', () => {
    const csv = [
      'Instrument,Action,Quantity,Price,Time,ID,E/X,Position,Order ID,Name,Commission,Rate,Account,Connection',
      'MNQ 06-26,Buy,2,21000.25,06/01/2026 09:30:00 AM,EX-1,Entry,2,ORD-1,Entry,$1.24,1,APEX-1,Rithmic',
      'MNQ 06-26,Buy,2,21000.25,06/01/2026 09:30:00 AM,EX-2,Entry,2,ORD-2,Entry,$1.24,1,APEX-2,Rithmic',
    ].join('\n');
    const res = detectAndParseStatement(Buffer.from(csv));
    expect(res?.formatId).toBe('ninjatrader_csv');
    expect(res?.executions).toHaveLength(2);
    expect(res?.executions[0]!.accountIdentifier).toBe('APEX-1');
    expect(res?.executions[1]!.accountIdentifier).toBe('APEX-2');
    expect(res?.executions[0]!.assetClass).toBe('futures');
  });

  it('detects and parses Tradovate fills CSV (Filled rows only)', () => {
    const csv = [
      'Account,Contract,B/S,Filled Qty,Avg Fill Price,Fill Time,Status,OrderId,Fill ID',
      'TV-101,MESM6,Buy,1,5510.50,06/01/2026 08:30:00,Filled,9001,F-1',
      'TV-101,MESM6,Sell,1,5515.00,06/01/2026 08:35:00,Canceled,9002,F-2',
    ].join('\n');
    const res = detectAndParseStatement(Buffer.from(csv));
    expect(res?.formatId).toBe('tradovate_csv');
    expect(res?.executions).toHaveLength(1);
    expect(res?.skippedRows).toBe(1);
    expect(res?.executions[0]!.contractSymbol).toBe('MESM6');
  });

  it('detects and parses TopstepX fills CSV (Bid/Ask side vocabulary)', () => {
    const csv = [
      'Id,ContractName,EnteredAt,FilledAt,Side,Size,ExecutePrice,AccountName,Status',
      '1001,MNQU6,2026-06-01T13:30:00Z,2026-06-01T13:30:01Z,Bid,3,21200.5,TS-50K,Filled',
      '1002,MNQU6,2026-06-01T13:35:00Z,2026-06-01T13:35:01Z,Ask,3,21210.5,TS-50K,Filled',
    ].join('\n');
    const res = detectAndParseStatement(Buffer.from(csv));
    expect(res?.formatId).toBe('topstepx_csv');
    expect(res?.executions).toHaveLength(2);
    expect(res?.executions[0]!.side).toBe('buy');
    expect(res?.executions[1]!.side).toBe('sell');
  });

  it('detects and parses TradingView Paper & Strategy exports', () => {
    const paper = [
      'Symbol,Side,Type,Qty,Fill Price,Status,Closing Time,Order ID',
      'ESM26,Buy,Market,1,5500.25,Filled,2026-06-01 13:30:00,TV-1',
    ].join('\n');
    const pRes = detectAndParseStatement(Buffer.from(paper));
    expect(pRes?.formatId).toBe('tradingview_paper_csv');
    expect(pRes?.executions).toHaveLength(1);

    const strat = [
      'Trade #,Type,Signal,Date/Time,Price USD,Contracts',
      '1,Entry long,Breakout,2026-06-01 13:30,5500.25,2',
      '1,Exit long,Target,2026-06-01 13:45,5510.25,2',
    ].join('\n');
    const sRes = detectAndParseStatement(Buffer.from(strat));
    expect(sRes?.formatId).toBe('tradingview_strategy_csv');
    expect(sRes?.executions).toHaveLength(2);
    expect(sRes?.executions[0]!.side).toBe('buy');
    expect(sRes?.executions[1]!.side).toBe('sell');
  });

  it('detects and parses IBKR Activity CSV, Flex CSV, and Flex XML', () => {
    const act = [
      'Statement,Header,Field Name,Field Value',
      'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price',
      'Trades,Data,Order,Stocks,USD,AAPL,"2026-01-05, 09:30:00",10,195.50',
      'Trades,Data,SubTotal,Stocks,USD,AAPL,,10,',
    ].join('\n');
    const actRes = detectAndParseStatement(Buffer.from(act));
    expect(actRes?.formatId).toBe('ibkr_activity_csv');
    expect(actRes?.executions).toHaveLength(1);
    expect(actRes?.executions[0]!.assetClass).toBe('equity');

    const flexCsv = [
      'ClientAccountID,Symbol,Buy/Sell,Quantity,TradePrice,Date/Time,IBOrderID,IBExecID',
      'U12345,ESU6,BUY,1,5520.00,20260601;093000,O1,E1',
    ].join('\n');
    const fcRes = detectAndParseStatement(Buffer.from(flexCsv));
    expect(fcRes?.formatId).toBe('ibkr_flex_csv');
    expect(fcRes?.executions).toHaveLength(1);

    const flexXml = `<?xml version="1.0"?><FlexQueryResponse><FlexStatements><FlexStatement><Trades>
      <Trade accountId="U12345" assetCategory="STK" symbol="NVDA" buySell="BUY" quantity="5" tradePrice="130.25" dateTime="20260105;093000" levelOfDetail="EXECUTION" ibOrderID="O9" ibExecID="E9" />
      <Trade accountId="U12345" assetCategory="STK" symbol="NVDA" buySell="BUY" quantity="5" tradePrice="130.25" dateTime="20260105;093000" levelOfDetail="ORDER" />
    </Trades></FlexStatement></FlexStatements></FlexQueryResponse>`;
    const fxRes = detectAndParseStatement(Buffer.from(flexXml));
    expect(fxRes?.formatId).toBe('ibkr_flex_xml');
    expect(fxRes?.executions).toHaveLength(1);
    expect(fxRes?.skippedRows).toBe(1);
  });

  it('detects and parses ThinkorSwim, Webull, DAS, Tradervue, TradeZella, and Hyperliquid CSVs', () => {
    const tos = [
      'Account Statement for 1234',
      'Account Trade History',
      'Exec Time,Spread,Side,Qty,Pos Effect,Symbol,Exp,Strike,Type,Price,Net Price',
      '1/5/26 09:30:00,STOCK,BUY,+100,TO OPEN,SPY,,,STOCK,510.25,510.25',
    ].join('\n');
    expect(detectAndParseStatement(Buffer.from(tos))?.formatId).toBe('thinkorswim_csv');

    const webull = 'Symbol,Side,Status,Filled,Avg Price,Filled Time\nAAPL,Buy,Filled,10,200.50,01/05/2026 09:30:00 EST\n';
    expect(detectAndParseStatement(Buffer.from(webull))?.formatId).toBe('webull_csv');

    const das = 'Date,Time,Symb,B/S,Shares,Price,Account\n01/05/2026,09:30:00,AMD,B,50,150.00,DAS-1\n';
    expect(detectAndParseStatement(Buffer.from(das))?.formatId).toBe('dastrader_csv');

    const tv = 'Date,Time,Symbol,Quantity,Price,Side\n2026-01-05,09:30:00,TSLA,10,250.00,Buy\n';
    expect(detectAndParseStatement(Buffer.from(tv))?.formatId).toBe('tradervue_csv');

    const tz = 'Symbol,Side,Open Date,Close Date,Entry Price,Exit Price,Volume,Net P&L\nMESM6,Long,2026-06-01 09:30:00,2026-06-01 09:45:00,5500,5510,1,50\n';
    const tzRes = detectAndParseStatement(Buffer.from(tz));
    expect(tzRes?.formatId).toBe('tradezella_csv');
    expect(tzRes?.reconstructedFromTrades).toBe(true);
    expect(tzRes?.executions).toHaveLength(2);

    const hl = [
      'time,coin,dir,px,sz,ntl,fee,closedPnl',
      '2026-06-01 13:30:00,BTC,Open Long,95000,0.5,47500,10,0',
      '2026-06-01 13:45:00,ANTH (io),Close Long (Price Improved),12.5,10,125,0.1,5',
      '2026-06-01 14:00:00,PURR,Buy,0.2,100,20,0.01,0',
    ].join('\n');
    const hlRes = detectAndParseStatement(Buffer.from(hl));
    expect(hlRes?.formatId).toBe('hyperliquid_csv');
    expect(hlRes?.executions).toHaveLength(2);
    expect(hlRes?.executions[1]!.contractSymbol).toBe('IO:ANTH');
    expect(hlRes?.skippedRows).toBe(1);
  });

  it('detects and parses MT4 HTML, MT5 Deals HTML, and XTB .xlsx workbooks', () => {
    const mt4 = `<html><body><table>
      <tr><th>Ticket</th><th>Open Time</th><th>Type</th><th>Size</th><th>Item</th><th>Price</th><th>S/L</th><th>T/P</th><th>Close Time</th><th>Price</th></tr>
      <tr><td>1001</td><td>2026.06.01 09:00:00</td><td>buy</td><td>1.0</td><td>EURUSD</td><td>1.1000</td><td>0</td><td>0</td><td>2026.06.01 10:00:00</td><td>1.1050</td></tr>
    </table></body></html>`;
    const mt4Res = detectAndParseStatement(Buffer.from(mt4));
    expect(mt4Res?.formatId).toBe('mt4_html');
    expect(mt4Res?.executions).toHaveLength(2);

    const mt5 = `<html><body><table>
      <tr><th>Time</th><th>Deal</th><th>Symbol</th><th>Type</th><th>Direction</th><th>Volume</th><th>Price</th><th>Order</th></tr>
      <tr><td>2026.06.01 09:00:00</td><td>5001</td><td>EURUSD</td><td>buy</td><td>in</td><td>1.0</td><td>1.1000</td><td>9001</td></tr>
    </table></body></html>`;
    const mt5Res = detectAndParseStatement(Buffer.from(mt5));
    expect(mt5Res?.formatId).toBe('mt5_deals');
    expect(mt5Res?.executions).toHaveLength(1);

    const xtbZip = buildMinimalZip({
      'xl/workbook.xml': `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Closed Positions" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      'xl/sharedStrings.xml': `<sst><si><t>Position</t></si><si><t>Symbol</t></si><si><t>Type</t></si><si><t>Volume</t></si><si><t>Open Time</t></si><si><t>Open Price</t></si><si><t>Close Time</t></si><si><t>Close Price</t></si><si><t>P-1</t></si><si><t>AAPL.US</t></si><si><t>BUY</t></si><si><t>2026-06-01 13:30:00 UTC</t></si><si><t>2026-06-01 14:30:00 UTC</t></si></sst>`,
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
        <row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c><c r="G1" t="s"><v>6</v></c><c r="H1" t="s"><v>7</v></c></row>
        <row><c r="A2" t="s"><v>8</v></c><c r="B2" t="s"><v>9</v></c><c r="C2" t="s"><v>10</v></c><c r="D2"><v>5</v></c><c r="E2" t="s"><v>11</v></c><c r="F2"><v>200.5</v></c><c r="G2" t="s"><v>12</v></c><c r="H2"><v>205.5</v></c></row>
      </sheetData></worksheet>`,
    });
    const xtbRes = detectAndParseStatement(xtbZip);
    expect(xtbRes?.formatId).toBe('xtb_xlsx');
    expect(xtbRes?.executions).toHaveLength(2);
    expect(xtbRes?.executions[0]!.contractSymbol).toBe('AAPL.US');
  });
});
