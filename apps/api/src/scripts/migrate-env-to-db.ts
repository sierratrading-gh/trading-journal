import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_PROVIDERS_CONFIG,
  DEFAULT_VOICE_CONFIG,
  mergeAiConfig,
  mergeMarketDataConfig,
  mergeProvidersConfig,
  mergeVoiceConfig,
  type ProvidersRuntimeConfig,
} from '@trading-journal/shared';
import { SECRET_KEYS, type SecretKeyName } from '../config/app-config.service';
import { encryptSecret, loadOrCreateEncryptionKey } from '../config/secret-crypto';

/**
 * Secret-safe one-time `.env` → PostgreSQL migration script.
 *
 * Reads key/value pairs from `--env-file <path>`, `--stdin`, or `process.env`,
 * encrypts API keys/passwords with AES-256-GCM using the active encryption key
 * (`SETTINGS_ENCRYPTION_KEY` or `SECRETS_DIR/encryption.key`), and persists all
 * DB-managed settings + `COMPOSE_PROFILES` enable toggles into `app_setting`.
 *
 * NEVER prints any secret value to stdout or stderr — only key names and status.
 */

function parseDotenv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (val.length >= 2 && val[0] === val[val.length - 1] && (val[0] === '"' || val[0] === "'")) {
      val = val.slice(1, -1);
    }
    if (key) out[key] = val;
  }
  return out;
}

function parseBool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  const s = v.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return undefined;
}

function parseNum(v: string | undefined): number | undefined {
  if (v === undefined || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseKvStr(raw: string | undefined): Record<string, string> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toUpperCase();
    const v = part.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function parseKvNum(raw: string | undefined): Record<string, number> | undefined {
  if (!raw || !raw.trim()) return undefined;
  const out: Record<string, number> = {};
  for (const part of raw.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toUpperCase();
    const n = Number(part.slice(idx + 1).trim());
    if (k && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

function readStdin(): string {
  return readFileSync(0, 'utf8');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let sourceEnv: Record<string, string> = {};

  if (args.includes('--stdin')) {
    sourceEnv = parseDotenv(readStdin());
  } else {
    const fileIdx = args.indexOf('--env-file');
    if (fileIdx >= 0 && args[fileIdx + 1]) {
      sourceEnv = parseDotenv(readFileSync(resolve(args[fileIdx + 1]!), 'utf8'));
    } else {
      for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') sourceEnv[k] = v;
      }
    }
  }

  const secretsDir = resolve(process.cwd(), process.env.SECRETS_DIR ?? './data/secrets');
  const encKey = loadOrCreateEncryptionKey(
    process.env.SETTINGS_ENCRYPTION_KEY || sourceEnv.SETTINGS_ENCRYPTION_KEY,
    resolve(secretsDir, 'encryption.key'),
  );

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  await prisma.$connect();

  try {
    const existingRows = await prisma.appSetting.findMany({
      where: { key: { in: ['ai', 'voice', 'marketData', 'providers'] } },
    });
    const existing = new Map(existingRows.map((r) => [r.key, r.value as unknown]));

    const migrated: string[] = [];

    // 1. AI settings
    const aiPatch: Record<string, unknown> = {};
    if (sourceEnv.AI_PROVIDER) {
      aiPatch.provider = sourceEnv.AI_PROVIDER.trim().toLowerCase();
      migrated.push('AI_PROVIDER');
    }
    if (sourceEnv.AI_MODEL !== undefined && sourceEnv.AI_MODEL.trim() !== '') {
      aiPatch.model = sourceEnv.AI_MODEL.trim();
      migrated.push('AI_MODEL');
    }
    if (sourceEnv.AI_MODEL_PREFLIGHT !== undefined && sourceEnv.AI_MODEL_PREFLIGHT.trim() !== '') {
      aiPatch.modelPreflight = sourceEnv.AI_MODEL_PREFLIGHT.trim();
      migrated.push('AI_MODEL_PREFLIGHT');
    }
    const maxShots = parseNum(sourceEnv.AI_MAX_SCREENSHOTS);
    if (maxShots !== undefined) {
      aiPatch.maxScreenshots = maxShots;
      migrated.push('AI_MAX_SCREENSHOTS');
    }
    if (Object.keys(aiPatch).length > 0) {
      const baseAi = mergeAiConfig(DEFAULT_AI_CONFIG, existing.get('ai'));
      const nextAi = mergeAiConfig(baseAi, aiPatch);
      await prisma.appSetting.upsert({
        where: { key: 'ai' },
        create: { key: 'ai', value: nextAi as unknown as Prisma.InputJsonValue },
        update: { value: nextAi as unknown as Prisma.InputJsonValue },
      });
    }

    // 2. Voice settings
    const voicePatch: Record<string, unknown> = {};
    const sttEn = parseBool(sourceEnv.STT_ENABLED);
    if (sttEn !== undefined) {
      voicePatch.sttEnabled = sttEn;
      migrated.push('STT_ENABLED');
    }
    if (sourceEnv.STT_DEVICE?.trim()) {
      voicePatch.sttDevice = sourceEnv.STT_DEVICE.trim().toLowerCase();
      migrated.push('STT_DEVICE');
    }
    if (sourceEnv.STT_COMPUTE_TYPE?.trim()) {
      voicePatch.sttComputeType = sourceEnv.STT_COMPUTE_TYPE.trim().toLowerCase();
      migrated.push('STT_COMPUTE_TYPE');
    }
    const ttsEn = parseBool(sourceEnv.TTS_ENABLED);
    if (ttsEn !== undefined) {
      voicePatch.ttsEnabled = ttsEn;
      migrated.push('TTS_ENABLED');
    }
    if (sourceEnv.TTS_VOICE_EN?.trim()) {
      voicePatch.ttsVoiceEn = sourceEnv.TTS_VOICE_EN.trim();
      migrated.push('TTS_VOICE_EN');
    }
    if (sourceEnv.TTS_VOICE_ES?.trim()) {
      voicePatch.ttsVoiceEs = sourceEnv.TTS_VOICE_ES.trim();
      migrated.push('TTS_VOICE_ES');
    }
    if (Object.keys(voicePatch).length > 0) {
      const baseVoice = mergeVoiceConfig(DEFAULT_VOICE_CONFIG, existing.get('voice'));
      const nextVoice = mergeVoiceConfig(baseVoice, voicePatch);
      await prisma.appSetting.upsert({
        where: { key: 'voice' },
        create: { key: 'voice', value: nextVoice as unknown as Prisma.InputJsonValue },
        update: { value: nextVoice as unknown as Prisma.InputJsonValue },
      });
    }

    // 3. Market data refresh delay
    const refreshDelay = parseNum(sourceEnv.MARKET_DATA_REFRESH_DELAY_MIN);
    if (refreshDelay !== undefined) {
      const baseMd = mergeMarketDataConfig(DEFAULT_MARKET_DATA_CONFIG, existing.get('marketData'));
      const nextMd = mergeMarketDataConfig(baseMd, { refreshDelayMin: refreshDelay });
      await prisma.appSetting.upsert({
        where: { key: 'marketData' },
        create: { key: 'marketData', value: nextMd as unknown as Prisma.InputJsonValue },
        update: { value: nextMd as unknown as Prisma.InputJsonValue },
      });
      migrated.push('MARKET_DATA_REFRESH_DELAY_MIN');
    }

    // 4. Built-in providers + COMPOSE_PROFILES enable flags
    const baseProviders: ProvidersRuntimeConfig = mergeProvidersConfig(
      DEFAULT_PROVIDERS_CONFIG,
      existing.get('providers'),
    );
    const profiles = new Set(
      (sourceEnv.COMPOSE_PROFILES ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

    const provPatch: Record<string, Record<string, unknown>> = {
      'databento-delayed': {},
      'databento-live': {},
      yahoo: {},
      'sierrachart-dtc': {},
      'csv-watcher': {},
    };
    let providersTouched = false;

    if (sourceEnv.COMPOSE_PROFILES !== undefined) {
      if (profiles.has('md-databento-delayed')) provPatch['databento-delayed']!.enabled = true;
      if (profiles.has('md-databento-live')) provPatch['databento-live']!.enabled = true;
      if (profiles.has('md-yahoo')) provPatch.yahoo!.enabled = true;
      if (profiles.has('ta-sierrachart-dtc')) provPatch['sierrachart-dtc']!.enabled = true;
      if (profiles.has('ta-csv-watcher')) provPatch['csv-watcher']!.enabled = true;
      providersTouched = true;
      migrated.push('COMPOSE_PROFILES');
    }

    if (sourceEnv.DATABENTO_DATASET?.trim()) {
      provPatch['databento-delayed']!.dataset = sourceEnv.DATABENTO_DATASET.trim();
      provPatch['databento-live']!.dataset = sourceEnv.DATABENTO_DATASET.trim();
      providersTouched = true;
      migrated.push('DATABENTO_DATASET');
    }
    const sweepSec = parseNum(sourceEnv.PROVIDER_SWEEP_SEC);
    if (sweepSec !== undefined) {
      provPatch['databento-delayed']!.sweepSec = sweepSec;
      provPatch['databento-live']!.sweepSec = sweepSec;
      provPatch.yahoo!.sweepSec = sweepSec;
      providersTouched = true;
      migrated.push('PROVIDER_SWEEP_SEC');
    }
    const yahooMap = parseKvStr(sourceEnv.YAHOO_SYMBOL_MAP);
    if (yahooMap) {
      provPatch.yahoo!.symbolMap = yahooMap;
      providersTouched = true;
      migrated.push('YAHOO_SYMBOL_MAP');
    }

    // Sierra Chart DTC (leave dtcHost empty unless explicitly custom non-local/non-docker)
    const dtcHost = (sourceEnv.SIERRACHART_DTC_HOST ?? '').trim();
    if (dtcHost && dtcHost !== '127.0.0.1' && dtcHost !== 'localhost' && dtcHost !== 'host.docker.internal') {
      provPatch['sierrachart-dtc']!.dtcHost = dtcHost;
      providersTouched = true;
      migrated.push('SIERRACHART_DTC_HOST');
    }
    const dtcPort = parseNum(sourceEnv.SIERRACHART_DTC_PORT);
    if (dtcPort !== undefined) {
      provPatch['sierrachart-dtc']!.dtcPort = dtcPort;
      providersTouched = true;
      migrated.push('SIERRACHART_DTC_PORT');
    }
    if (sourceEnv.SIERRACHART_DTC_USERNAME?.trim()) {
      provPatch['sierrachart-dtc']!.username = sourceEnv.SIERRACHART_DTC_USERNAME.trim();
      providersTouched = true;
      migrated.push('SIERRACHART_DTC_USERNAME');
    }
    const dtcBackfill = parseNum(sourceEnv.SIERRACHART_BACKFILL_DAYS);
    if (dtcBackfill !== undefined) {
      provPatch['sierrachart-dtc']!.backfillDays = dtcBackfill;
      providersTouched = true;
      migrated.push('SIERRACHART_BACKFILL_DAYS');
    }
    if (sourceEnv.SIERRACHART_ACCOUNTS?.trim()) {
      provPatch['sierrachart-dtc']!.accounts = sourceEnv.SIERRACHART_ACCOUNTS.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      providersTouched = true;
      migrated.push('SIERRACHART_ACCOUNTS');
    }
    if (sourceEnv.SIERRACHART_PRICE_SCALE?.trim()) {
      provPatch['sierrachart-dtc']!.priceScale = sourceEnv.SIERRACHART_PRICE_SCALE.trim();
      providersTouched = true;
      migrated.push('SIERRACHART_PRICE_SCALE');
    }
    const dtcScales = parseKvNum(sourceEnv.SIERRACHART_PRICE_SCALES);
    if (dtcScales) {
      provPatch['sierrachart-dtc']!.priceScales = dtcScales;
      providersTouched = true;
      migrated.push('SIERRACHART_PRICE_SCALES');
    }
    if (sourceEnv.SIERRACHART_SIM_ACCOUNT_REGEX?.trim()) {
      provPatch['sierrachart-dtc']!.simAccountRegex = sourceEnv.SIERRACHART_SIM_ACCOUNT_REGEX.trim();
      providersTouched = true;
      migrated.push('SIERRACHART_SIM_ACCOUNT_REGEX');
    }
    for (const [envK, field] of [
      ['SIERRACHART_FORCE_SIM', 'forceSim'],
      ['SIERRACHART_DTC_TLS', 'tls'],
      ['SIERRACHART_DTC_TLS_INSECURE', 'tlsInsecure'],
      ['SIERRACHART_DTC_SKIP_ENCODING_REQUEST', 'skipEncodingRequest'],
    ] as const) {
      const b = parseBool(sourceEnv[envK]);
      if (b !== undefined) {
        provPatch['sierrachart-dtc']![field] = b;
        providersTouched = true;
        migrated.push(envK);
      }
    }

    // CSV Watcher
    if (sourceEnv.CSV_SOURCE_TZ?.trim()) {
      provPatch['csv-watcher']!.sourceTz = sourceEnv.CSV_SOURCE_TZ.trim();
      providersTouched = true;
      migrated.push('CSV_SOURCE_TZ');
    }
    if (sourceEnv.CSV_PRICE_SCALE?.trim()) {
      provPatch['csv-watcher']!.priceScale = sourceEnv.CSV_PRICE_SCALE.trim();
      providersTouched = true;
      migrated.push('CSV_PRICE_SCALE');
    }
    if (sourceEnv.CSV_INGEST_MODE?.trim()) {
      provPatch['csv-watcher']!.ingestMode = sourceEnv.CSV_INGEST_MODE.trim();
      providersTouched = true;
      migrated.push('CSV_INGEST_MODE');
    }
    const csvPoll = parseNum(sourceEnv.CSV_POLL_SEC);
    if (csvPoll !== undefined) {
      provPatch['csv-watcher']!.pollSec = csvPoll;
      providersTouched = true;
      migrated.push('CSV_POLL_SEC');
    }

    if (providersTouched) {
      const nextProviders = mergeProvidersConfig(baseProviders, provPatch);
      await prisma.appSetting.upsert({
        where: { key: 'providers' },
        create: { key: 'providers', value: nextProviders as unknown as Prisma.InputJsonValue },
        update: { value: nextProviders as unknown as Prisma.InputJsonValue },
      });
    }

    // 5. Encrypted secrets (NEVER log secret values)
    const secretMap: Array<[string, SecretKeyName]> = [
      ['ANTHROPIC_API_KEY', 'anthropicApiKey'],
      ['OPENROUTER_API_KEY', 'openRouterApiKey'],
      ['OPENAI_API_KEY', 'openAiApiKey'],
      ['DATABENTO_API_KEY', 'databentoApiKey'],
      ['SIERRACHART_DTC_PASSWORD', 'sierrachartDtcPassword'],
    ];
    const migratedSecrets: string[] = [];
    for (const [envKey, secretName] of secretMap) {
      const val = (sourceEnv[envKey] ?? '').trim();
      if (!val) continue;
      const encrypted = encryptSecret(val, encKey);
      const dbKey = SECRET_KEYS[secretName];
      await prisma.appSetting.upsert({
        where: { key: dbKey },
        create: { key: dbKey, value: encrypted as unknown as Prisma.InputJsonValue },
        update: { value: encrypted as unknown as Prisma.InputJsonValue },
      });
      migratedSecrets.push(envKey);
    }

    // 6. Mark onboarding completed so existing installs are never prompted again
    await prisma.appSetting.upsert({
      where: { key: 'onboardingCompleted' },
      create: { key: 'onboardingCompleted', value: true },
      update: { value: true },
    });

    // eslint-disable-next-line no-console
    console.log(
      `[migrate-env-to-db] Migrated ${migrated.length} setting(s): ${migrated.join(', ') || '(none)'}`,
    );
    // eslint-disable-next-line no-console
    console.log(
      `[migrate-env-to-db] Migrated ${migratedSecrets.length} secret(s) (AES-256-GCM encrypted): ${
        migratedSecrets.join(', ') || '(none)'
      }`,
    );
    // eslint-disable-next-line no-console
    console.log('[migrate-env-to-db] Marked onboardingCompleted = true.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(`[migrate-env-to-db] Failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
