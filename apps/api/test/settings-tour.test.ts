import { describe, expect, it } from 'vitest';
import { ValidationPipe } from '@nestjs/common';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_PROVIDERS_CONFIG,
  DEFAULT_TOUR_SETTINGS,
  DEFAULT_VOICE_CONFIG,
  EMPTY_SECRET_STATE,
} from '@trading-journal/shared';
import { UpdateSettingsBody } from '../src/settings/settings.controller';
import { SettingsService } from '../src/settings/settings.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { ReconstructionService } from '../src/reconstruction/reconstruction.service';

function makeService(initialRows: Record<string, unknown> = {}, accountCount = 0) {
  const store = new Map<string, unknown>(Object.entries(initialRows));
  const prisma = {
    appSetting: {
      findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
        where.key.in
          .filter((k) => store.has(k))
          .map((k) => ({ key: k, value: store.get(k) })),
      upsert: async ({ where, update }: { where: { key: string }; update: { value: unknown } }) => {
        store.set(where.key, update.value);
        return { key: where.key, value: update.value };
      },
    },
    account: {
      count: async () => accountCount,
    },
  } as unknown as PrismaService;

  const config = {
    ingestConfigured: false,
    aiConfigured: false,
    transcriptionEnabled: false,
    ttsEnabled: false,
    voiceConfig: DEFAULT_VOICE_CONFIG,
    marketDataConfig: DEFAULT_MARKET_DATA_CONFIG,
    getAiSettingsDto: () => ({
      ...DEFAULT_AI_CONFIG,
      anthropicApiKey: EMPTY_SECRET_STATE,
      openRouterApiKey: EMPTY_SECRET_STATE,
      openAiApiKey: EMPTY_SECRET_STATE,
    }),
    getProvidersSettingsDto: () => ({
      ...DEFAULT_PROVIDERS_CONFIG,
      databentoApiKey: EMPTY_SECRET_STATE,
      sierrachartDtcPassword: EMPTY_SECRET_STATE,
    }),
  } as unknown as AppConfigService;

  const reconstruction = {
    estimateRiskFor: async () => undefined,
  } as unknown as ReconstructionService;

  return { service: new SettingsService(prisma, config, reconstruction), store };
}

describe('SettingsService tour persistence', () => {
  it('returns DEFAULT_TOUR_SETTINGS on both new and existing installations', async () => {
    const fresh = makeService({}, 0);
    const existing = makeService({ onboardingCompleted: true }, 5);

    expect((await fresh.service.get()).tour).toEqual(DEFAULT_TOUR_SETTINGS);
    expect((await existing.service.get()).tour).toEqual(DEFAULT_TOUR_SETTINGS);
  });

  it('persists seenTracks, preserves them on disable, and clears them on reset', async () => {
    const { service } = makeService({}, 2);

    const afterWelcome = await service.update({ tour: { seenTracks: ['welcome'] } });
    expect(afterWelcome.tour).toEqual({ disabled: false, seenTracks: ['welcome'] });

    const afterDisable = await service.update({ tour: { disabled: true } });
    expect(afterDisable.tour).toEqual({ disabled: true, seenTracks: ['welcome'] });

    const afterMore = await service.update({
      tour: { seenTracks: ['welcome', 'trades', 'settings-cockpit', 'invalid-id' as never] },
    });
    expect(afterMore.tour).toEqual({
      disabled: true,
      seenTracks: ['welcome', 'trades', 'settings-cockpit'],
    });

    const afterReset = await service.update({ tour: { disabled: false, seenTracks: [] } });
    expect(afterReset.tour).toEqual({ disabled: false, seenTracks: [] });
  });

  it('passes valid tour patches through Nest ValidationPipe(whitelist, transform) and rejects invalid shapes', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const meta = { type: 'body' as const, metatype: UpdateSettingsBody };

    const valid = await pipe.transform(
      { tour: { disabled: false, seenTracks: ['welcome', 'settings-cockpit'] }, unknownProp: 'strip-me' },
      meta,
    );
    expect(valid).toEqual({ tour: { disabled: false, seenTracks: ['welcome', 'settings-cockpit'] } });
    expect('unknownProp' in valid).toBe(false);

    const { service } = makeService({}, 1);
    const saved = await service.update(valid);
    expect(saved.tour).toEqual({ disabled: false, seenTracks: ['welcome', 'settings-cockpit'] });

    await expect(pipe.transform({ tour: 'invalid' }, meta)).rejects.toThrow();
    await expect(pipe.transform({ tour: ['welcome'] }, meta)).rejects.toThrow();
  });
});
