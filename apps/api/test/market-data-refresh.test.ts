import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketDataRefreshService } from '../src/market-data/market-data-refresh.service';
import type { MarketDataService } from '../src/market-data/market-data.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { EventsService } from '../src/events/events.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const MIN = 60_000;
const DELAY = 30 * MIN;
const T0 = Date.parse('2026-09-23T14:00:00.000Z');

function setup() {
  const refreshContractDay = vi.fn(async () => 'ready' as const);
  const marketData = {
    // Raw symbol → canonical contract; the session day is fixed for these tests.
    planTradingDays: vi.fn(async (execs: Array<{ contractSymbol: string }>) =>
      execs.map((e) => ({ contract: e.contractSymbol.slice(0, 5), date: '2026-09-23' })),
    ),
    refreshContractDay,
  } as unknown as MarketDataService;
  const emit = vi.fn();
  const service = new MarketDataRefreshService(
    {} as PrismaService,
    { marketDataRefreshDelayMs: DELAY } as AppConfigService,
    marketData,
    { emit } as unknown as EventsService,
  );
  return { service, refreshContractDay, emit };
}

describe('MarketDataRefreshService.schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it('debounces closes on the same market into one refresh, delay after the last close', async () => {
    const { service, refreshContractDay, emit } = setup();
    await service.schedule('MNQZ6_FUT_CME', new Date(T0));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await service.schedule('MNQZ6.CME', new Date(T0 + 5 * MIN)); // same canonical, later close

    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(refreshContractDay).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(refreshContractDay).toHaveBeenCalledTimes(1);
    expect(refreshContractDay).toHaveBeenCalledWith('MNQZ6', '2026-09-23');
    expect(emit).toHaveBeenCalledWith({ kind: 'trade.updated' });
  });

  it('keeps independent timers per market', async () => {
    const { service, refreshContractDay } = setup();
    await service.schedule('MNQZ6', new Date(T0));
    await service.schedule('MESZ6', new Date(T0 + 10 * MIN));

    await vi.advanceTimersByTimeAsync(DELAY);
    expect(refreshContractDay).toHaveBeenCalledTimes(1);
    expect(refreshContractDay).toHaveBeenLastCalledWith('MNQZ6', '2026-09-23');

    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(refreshContractDay).toHaveBeenCalledTimes(2);
    expect(refreshContractDay).toHaveBeenLastCalledWith('MESZ6', '2026-09-23');
  });

  it('fires immediately for a close older than the delay (re-armed after a restart)', async () => {
    const { service, refreshContractDay } = setup();
    await service.schedule('MNQZ6', new Date(T0 - 2 * DELAY));
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshContractDay).toHaveBeenCalledTimes(1);
  });

  it('does not notify the UI when the refresh did not produce bars', async () => {
    const { service, refreshContractDay, emit } = setup();
    refreshContractDay.mockResolvedValueOnce('gap' as never);
    await service.schedule('MNQZ6', new Date(T0));
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(refreshContractDay).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalled();
  });
});
