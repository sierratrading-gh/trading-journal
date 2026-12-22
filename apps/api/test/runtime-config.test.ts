import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../src/prisma/prisma.service';
import { AppConfigService } from '../src/config/app-config.service';
import {
  decryptSecret,
  encryptSecret,
  generateHexKey,
  isEncryptedSecretEnvelope,
  loadOrCreateEncryptionKey,
  loadOrCreateIngestApiKey,
  parseEncryptionKey,
} from '../src/config/secret-crypto';
import { AiProviderRouter } from '../src/ai/providers/ai-provider-router';
import { AnthropicProvider } from '../src/ai/providers/anthropic.provider';
import { OpenAiProvider } from '../src/ai/providers/openai.provider';
import { LocalOpenAiProvider } from '../src/ai/providers/local.provider';
import { OpenRouterProvider } from '../src/ai/providers/openrouter.provider';
import { EconCalendarService } from '../src/econ-calendar/econ-calendar.service';
import type { SettingsService } from '../src/settings/settings.service';

function makeMockConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

function makeInMemoryPrisma() {
  const store = new Map<string, unknown>();
  const prisma = {
    appSetting: {
      findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
        where.key.in
          .filter((k) => store.has(k))
          .map((key) => ({ key, value: store.get(key) })),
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
      deleteMany: async ({ where }: { where: { key: string } }) => {
        const existed = store.delete(where.key);
        return { count: existed ? 1 : 0 };
      },
    },
  } as unknown as PrismaService;
  return { prisma, store };
}

describe('secret-crypto', () => {
  it('round-trips AES-256-GCM encryption and rejects tampered ciphertext', () => {
    const key = parseEncryptionKey(generateHexKey(32));
    const env = encryptSecret('sk-test-secret-123456', key);
    expect(isEncryptedSecretEnvelope(env)).toBe(true);
    expect(env.ct).not.toContain('sk-test');
    expect(decryptSecret(env, key)).toBe('sk-test-secret-123456');

    const tampered = { ...env, ct: Buffer.from('corrupted').toString('base64') };
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('auto-creates persistent encryption and ingest keys when env vars are unset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tj-secrets-'));
    try {
      const encPath = join(dir, 'encryption.key');
      const k1 = loadOrCreateEncryptionKey('', encPath);
      const k2 = loadOrCreateEncryptionKey('', encPath);
      expect(k1.equals(k2)).toBe(true);
      expect(k1.length).toBe(32);

      const ingPath = join(dir, 'ingest.key');
      const i1 = loadOrCreateIngestApiKey('', ingPath, 16);
      const i2 = loadOrCreateIngestApiKey('', ingPath, 16);
      expect(i1.source).toBe('generated');
      expect(i1.key.length).toBe(64);
      expect(i1.key).toBe(i2.key);
      expect(readFileSync(ingPath, 'utf8').trim()).toBe(i1.key);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('AppConfigService DB-backed runtime config & secret isolation', () => {
  it('persists encrypted secrets, masks browser DTOs, and isolates per-provider remote configs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tj-cfg-'));
    try {
      const { prisma, store } = makeInMemoryPrisma();
      const env = {
        SECRETS_DIR: join(dir, 'secrets'),
        INGEST_API_KEY_FILE: join(dir, 'ingest', 'ingest.key'),
      };
      const svc = new AppConfigService(makeMockConfig(env), prisma);
      await svc.onModuleInit();

      expect(svc.aiConfigured).toBe(false);
      expect(svc.ingestConfigured).toBe(true); // auto-generated

      // Update AI & secrets
      await svc.updateAiSettings({
        provider: 'openrouter',
        openRouterApiKey: 'sk-or-v1-secret-9876',
        model: 'google/gemini-2.5-flash',
        maxScreenshots: 4,
      });

      expect(svc.aiConfigured).toBe(true);
      expect(svc.openRouterApiKey).toBe('sk-or-v1-secret-9876');
      expect(svc.getAiSettingsDto().openRouterApiKey).toEqual({
        configured: true,
        hint: '••••9876',
      });
      // Stored value in DB must be encrypted, never plaintext
      const storedRaw = store.get('secret.openRouterApiKey');
      expect(isEncryptedSecretEnvelope(storedRaw)).toBe(true);
      expect(JSON.stringify(storedRaw)).not.toContain('9876');

      // Update providers + Databento key
      const changed = await svc.updateProvidersSettings({
        databentoApiKey: 'db-super-secret-4321',
        'databento-delayed': { enabled: true, dataset: 'GLBX.MDP3', sweepSec: 120 },
        yahoo: { enabled: true, symbolMap: { FDAX: 'FDAX.DE' } },
      });
      expect(changed).toContain('databento-delayed');
      expect(changed).toContain('databento-live'); // shares databentoApiKey
      expect(changed).toContain('yahoo');
      expect(changed).not.toContain('csv-watcher');

      const dbRemote = svc.getProviderRemoteConfig('databento-delayed');
      expect(dbRemote.enabled).toBe(true);
      expect(dbRemote.config.apiKey).toBe('db-super-secret-4321');
      expect(dbRemote.config).not.toHaveProperty('openRouterApiKey');

      const yahooRemote = svc.getProviderRemoteConfig('yahoo');
      expect(yahooRemote.enabled).toBe(true);
      expect(yahooRemote.config.symbolMap).toEqual({ FDAX: 'FDAX.DE' });
      expect(yahooRemote.config).not.toHaveProperty('apiKey');

      // Hydrate a fresh service instance against the same DB + encryption key volume
      const svc2 = new AppConfigService(makeMockConfig(env), prisma);
      await svc2.onModuleInit();
      expect(svc2.openRouterApiKey).toBe('sk-or-v1-secret-9876');
      expect(svc2.databentoApiKey).toBe('db-super-secret-4321');
      expect(svc2.aiModel).toBe('google/gemini-2.5-flash');
      expect(svc2.aiMaxScreenshots).toBe(4);
      expect(svc2.getProviderManifest().providers['databento-delayed'].enabled).toBe(true);

      // Clearing a secret deletes it from DB & memory
      await svc2.updateAiSettings({ openRouterApiKey: null });
      expect(svc2.openRouterApiKey).toBe('');
      expect(svc2.aiConfigured).toBe(false);
      expect(store.has('secret.openRouterApiKey')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('AiProviderRouter switches dynamically between OpenRouter, Anthropic, and OpenAI at runtime', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tj-router-'));
    try {
      const { prisma, store } = makeInMemoryPrisma();
      const cfg = new AppConfigService(
        makeMockConfig({
          SECRETS_DIR: join(dir, 'secrets'),
          INGEST_API_KEY_FILE: join(dir, 'ingest.key'),
        }),
        prisma,
      );
      await cfg.onModuleInit();

      const router = new AiProviderRouter(
        cfg,
        new AnthropicProvider(cfg),
        new OpenRouterProvider(cfg),
        new OpenAiProvider(cfg),
        new LocalOpenAiProvider(cfg),
      );

      expect(router.name).toBe('openrouter');
      expect(router.isConfigured()).toBe(false);

      await cfg.updateAiSettings({
        provider: 'anthropic',
        anthropicApiKey: 'sk-ant-test-key',
      });

      expect(router.name).toBe('anthropic');
      expect(router.isConfigured()).toBe(true);
      expect(router.catalog().anthropic.models.length).toBeGreaterThan(0);
      expect(router.catalog().openrouter.models.length).toBeGreaterThan(0);
      expect(router.catalog().openai.models.length).toBeGreaterThan(0);
      expect(router.catalog().local.models.length).toBeGreaterThan(0);

      await cfg.updateAiSettings({ provider: 'openai' });
      expect(router.name).toBe('openai');
      expect(router.isConfigured()).toBe(false);
      expect(cfg.aiConfigured).toBe(false);

      await cfg.updateAiSettings({ openAiApiKey: 'sk-proj-openai-5678' });
      expect(router.isConfigured()).toBe(true);
      expect(cfg.aiConfigured).toBe(true);
      expect(cfg.getAiSettingsDto().openAiApiKey).toEqual({
        configured: true,
        hint: '••••5678',
      });
      expect(isEncryptedSecretEnvelope(store.get('secret.openAiApiKey'))).toBe(true);

      await cfg.updateAiSettings({ openAiApiKey: null });
      expect(router.isConfigured()).toBe(false);
      expect(store.has('secret.openAiApiKey')).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('respects ECON_CALENDAR_ENABLED=false opt-out without making outbound requests', async () => {
    const enabledCfg = new AppConfigService(makeMockConfig({}));
    expect(enabledCfg.econCalendarEnabled).toBe(true);

    for (const falsy of ['false', '0', 'no', 'off', 'FALSE']) {
      const disabledCfg = new AppConfigService(makeMockConfig({ ECON_CALENDAR_ENABLED: falsy }));
      expect(disabledCfg.econCalendarEnabled).toBe(false);
    }

    const disabledCfg = new AppConfigService(makeMockConfig({ ECON_CALENDAR_ENABLED: 'false' }));
    const { prisma } = makeInMemoryPrisma();
    const svc = new EconCalendarService(prisma, {} as SettingsService, disabledCfg);

    const status = await svc.sync();
    expect(status.ok).toBe(false);
    expect(status.reason).toContain('ECON_CALENDAR_ENABLED=false');
    await expect(svc.onModuleInit()).resolves.toBeUndefined();
  });
});
