import { describe, expect, it } from 'vitest';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ImportTemplatesService } from '../src/import/import-templates.service';
import { parseCsv } from '../src/import/csv-parser';
import { mapRows } from '../src/import/row-mapper';

function makeMockPrisma() {
  const store = new Map<string, unknown>();
  const prisma = {
    appSetting: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        if (!store.has(where.key)) return null;
        return { key: where.key, value: store.get(where.key) };
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; value: unknown };
        update: { value: unknown };
      }) => {
        const val = store.has(where.key) ? update.value : create.value;
        store.set(where.key, val);
        return { key: where.key, value: val };
      },
    },
  } as unknown as PrismaService;
  return { prisma, store };
}

const TRADOVATE_CSV = [
  '_id,_orderId,_contractId,_timestamp,_tradeDate,_action,_qty,_price,_active,_accountId,Fill ID,Order ID,Timestamp,Date,Account,B/S,Quantity,Price,_priceFormat,_priceFormatType,_tickSize,Contract,Product,Product Description,commission',
  '753000910034,753000910031,4470324,2026-12-04 14:38:12.350Z,2026-12-04,1,1,27220.5,true,74868859,753000910034,753000910031,12/04/2026 06:38:12,12/4/26,FNFTFADANIELGREENLEA65314, Sell,1,27220.50,-2,0,0.25,MNQZ6,MNQ,Micro E-mini NASDAQ-100,0.39',
  '753000910051,753000910048,4470324,2026-12-04 14:38:45.716Z,2026-12-04,0,1,27219.25,true,74868859,753000910051,753000910048,12/04/2026 06:38:45,12/4/26,FNFTFADANIELGREENLEA65314, Buy,1,27219.25,-2,0,0.25,MNQZ6,MNQ,Micro E-mini NASDAQ-100,0.39',
].join('\r\n');

describe('ImportTemplatesService', () => {
  it('auto-maps Tradovate Fills CSV and parses all rows without errors', async () => {
    const { prisma } = makeMockPrisma();
    const svc = new ImportTemplatesService(prisma);

    const template = await svc.suggestFor(TRADOVATE_CSV);
    const csv = parseCsv(TRADOVATE_CSV, template.options.delimiter);
    const mapped = mapRows(csv, template);

    expect(mapped.missingColumns).toEqual([]);
    expect(mapped.errors).toEqual([]);
    expect(mapped.executions).toHaveLength(2);
    expect(mapped.executions[0]).toMatchObject({
      accountIdentifier: 'FNFTFADANIELGREENLEA65314',
      contractSymbol: 'MNQZ6',
      symbolRoot: 'MNQ',
      side: 'sell',
      qty: 1,
      price: 27220.5,
      execTimeUtc: '2026-12-04T14:38:12.350Z',
    });
    expect(mapped.executions[1]).toMatchObject({
      side: 'buy',
      price: 27219.25,
      execTimeUtc: '2026-12-04T14:38:45.716Z',
    });
  });

  it('remembers a confirmed template by header SHA-256 and recalls it on subsequent uploads', async () => {
    const { prisma, store } = makeMockPrisma();
    const svc = new ImportTemplatesService(prisma);

    const initial = await svc.suggestFor(TRADOVATE_CSV);
    expect(initial.id).toBe('suggested');

    const customized = {
      ...initial,
      mapping: { ...initial.mapping, price: 'Price', execTime: 'Timestamp' },
      options: { ...initial.options, sourceTimezone: 'America/Los_Angeles' },
    };
    await svc.rememberFor(TRADOVATE_CSV, customized);
    expect(store.size).toBe(1);

    // Same header (even with different data rows) recalls the saved template.
    const nextFile = TRADOVATE_CSV.split('\r\n')[0] + '\r\n';
    const recalled = await svc.suggestFor(nextFile);
    expect(recalled.id).toBe('remembered');
    expect(recalled.mapping.price).toBe('Price');
    expect(recalled.mapping.execTime).toBe('Timestamp');
    expect(recalled.options.sourceTimezone).toBe('America/Los_Angeles');

    // Different header does not recall the Tradovate template.
    const otherFile = 'Time,Account,Symbol,Side,Qty,Price\n';
    const other = await svc.suggestFor(otherFile);
    expect(other.id).toBe('suggested');
    expect(other.mapping.price).toBe('Price');
    expect(other.options.sourceTimezone).toBe('UTC');
  });
});
