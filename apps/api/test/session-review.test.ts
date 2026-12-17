import { describe, expect, it, vi } from 'vitest';
import { CockpitService } from '../src/cockpit/cockpit.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { SettingsService } from '../src/settings/settings.service';
import type { EventsService } from '../src/events/events.service';

/**
 * Unit tests for the session-review upsert semantics (close-session wizard):
 * partial writes, blank-clears, grade validation, and the close/reopen stamp.
 * Prisma is mocked — only the data the service hands it is under test.
 */

const DATE = '2026-07-17';
const TRADE_ID = 'trade_1';
// A close inside DATE's session window under the settings below (16:00 New York).
const CLOSED_AT = new Date('2026-07-17T20:00:00Z');

function makeService(opts: { tradeStatus?: 'open' | 'closed' } = {}) {
  const upsert = vi.fn(async ({ create }: { create: Record<string, unknown> }) => ({
    tradingDate: DATE,
    reflection: null,
    wentWell: null,
    toImprove: null,
    followedPlan: null,
    grade: null,
    carryForward: null,
    worstTradeId: null,
    worstTradeNote: null,
    closedAt: null,
    createdAt: new Date('2026-07-17T21:00:00Z'),
    updatedAt: new Date('2026-07-17T21:00:00Z'),
    ...create,
  }));
  // Validating a best/worst-trade pick resolves the trade's own session day, which reads
  // the trade's close time and the display tz + reset hour from settings.
  const findTrade = vi.fn(async () => ({
    closedAtUtc: CLOSED_AT,
    status: opts.tradeStatus ?? 'closed',
  }));
  const prisma = {
    sessionReview: { upsert },
    trade: { findUnique: findTrade },
  } as unknown as PrismaService;
  const settings = {
    get: async () => ({ displayTimezone: 'America/New_York', cockpit: { sessionResetHour: 0 } }),
  } as unknown as SettingsService;
  const service = new CockpitService(prisma, settings, {} as EventsService);
  return { service, upsert, findTrade };
}

describe('CockpitService.upsertReview', () => {
  it('writes only the fields present (partial update)', async () => {
    const { service, upsert } = makeService();
    await service.upsertReview(DATE, { reflection: 'solid day' });
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update).toEqual({ tradingDate: DATE, reflection: 'solid day' });
    // Omitted fields must not appear at all — an undefined key would clear them.
    expect('wentWell' in args.update).toBe(false);
    expect('grade' in args.update).toBe(false);
  });

  it('trims text and clears on blank or explicit null', async () => {
    const { service, upsert } = makeService();
    await service.upsertReview(DATE, { wentWell: '  patience  ', toImprove: '   ', carryForward: null });
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update.wentWell).toBe('patience');
    expect(args.update.toImprove).toBeNull();
    expect(args.update.carryForward).toBeNull();
  });

  it('accepts each valid grade and clears with null', async () => {
    const { service, upsert } = makeService();
    for (const grade of ['A', 'B', 'C', 'D', 'F'] as const) {
      await service.upsertReview(DATE, { grade });
      const args = upsert.mock.calls.at(-1)![0] as { update: Record<string, unknown> };
      expect(args.update.grade).toBe(grade);
    }
    await service.upsertReview(DATE, { grade: null });
    const args = upsert.mock.calls.at(-1)![0] as { update: Record<string, unknown> };
    expect(args.update.grade).toBeNull();
  });

  it('rejects an invalid grade with a validation error', async () => {
    const { service, upsert } = makeService();
    // "E" is not on the US letter scale; the DTO type is bypassed on purpose.
    await expect(
      service.upsertReview(DATE, { grade: 'E' as unknown as 'A' }),
    ).rejects.toMatchObject({ apiError: { code: 'error.validation', httpStatus: 422 } });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('CockpitService.setReviewClosed', () => {
  it('close stamps closedAt even with no prior draft (upsert-create)', async () => {
    const { service, upsert } = makeService();
    const dto = await service.setReviewClosed(DATE, true);
    const args = upsert.mock.calls[0]![0] as { create: Record<string, unknown>; update: Record<string, unknown> };
    expect(args.create.closedAt).toBeInstanceOf(Date);
    expect(args.update.closedAt).toBeInstanceOf(Date);
    expect(dto.closedAt).not.toBeNull();
  });

  it('reopen clears closedAt', async () => {
    const { service, upsert } = makeService();
    const dto = await service.setReviewClosed(DATE, false);
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update.closedAt).toBeNull();
    expect(dto.closedAt).toBeNull();
  });
});

/**
 * The worst-trade half of the ritual (close wizard) — the pick is validated against the
 * session day exactly like the best trade, but the LESSON is deliberately independent of
 * it: a deleted trade nulls the FK and the note must still stand on its own.
 */
describe('CockpitService.upsertReview — worst trade', () => {
  it('writes the pick and the lesson together, trimming the note', async () => {
    const { service, upsert } = makeService();
    await service.upsertReview(DATE, { worstTradeId: TRADE_ID, worstTradeNote: '  chased the reclaim  ' });
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update.worstTradeId).toBe(TRADE_ID);
    expect(args.update.worstTradeNote).toBe('chased the reclaim');
  });

  it('clears the pick and the lesson on explicit null / blank', async () => {
    const { service, upsert } = makeService();
    await service.upsertReview(DATE, { worstTradeId: null, worstTradeNote: '   ' });
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update.worstTradeId).toBeNull();
    expect(args.update.worstTradeNote).toBeNull();
  });

  it('saves the lesson alone, leaving the pick untouched', async () => {
    const { service, upsert } = makeService();
    await service.upsertReview(DATE, { worstTradeNote: 'sized up into a loss' });
    const args = upsert.mock.calls[0]![0] as { update: Record<string, unknown> };
    expect(args.update.worstTradeNote).toBe('sized up into a loss');
    // An undefined key would clear the pick — it must be absent entirely.
    expect('worstTradeId' in args.update).toBe(false);
  });

  it('rejects a trade from another session day, naming the right field', async () => {
    const { service, upsert } = makeService();
    await expect(
      service.upsertReview('2026-07-18', { worstTradeId: TRADE_ID }),
    ).rejects.toMatchObject({ apiError: { code: 'error.validation', data: { field: 'worstTradeId' }, httpStatus: 422 } });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects a still-open trade', async () => {
    const { service, upsert } = makeService({ tradeStatus: 'open' });
    await expect(
      service.upsertReview(DATE, { worstTradeId: TRADE_ID }),
    ).rejects.toMatchObject({ apiError: { code: 'error.validation', httpStatus: 422 } });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('needs no trade lookup to clear the pick', async () => {
    const { service, findTrade } = makeService();
    await service.upsertReview(DATE, { worstTradeId: null });
    expect(findTrade).not.toHaveBeenCalled();
  });
});
