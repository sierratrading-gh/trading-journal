import { createHash } from 'node:crypto';
import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { resolve } from 'node:path';
import {
  BUILTIN_PROVIDER_IDS,
  DEFAULT_AI_CONFIG,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_PROVIDERS_CONFIG,
  DEFAULT_VOICE_CONFIG,
  maskSecretHint,
  mergeAiConfig,
  mergeMarketDataConfig,
  mergeProvidersConfig,
  mergeVoiceConfig,
  type AiProviderId,
  type AiRuntimeConfig,
  type AiSettingsDto,
  type BuiltinProviderId,
  type IngestKeyRevealDto,
  type MarketDataRuntimeConfig,
  type ProviderManifestDto,
  type ProviderRemoteConfigDto,
  type ProvidersRuntimeConfig,
  type ProvidersSettingsDto,
  type SecretStateDto,
  type UpdateAiSettingsDto,
  type UpdateMarketDataSettingsDto,
  type UpdateProvidersSettingsDto,
  type UpdateVoiceSettingsDto,
  type VoiceRuntimeConfig,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecretEnvelope,
  loadOrCreateEncryptionKey,
  loadOrCreateIngestApiKey,
} from './secret-crypto';

/** Minimum character length required for `INGEST_API_KEY` before ingest routes open. */
export const MIN_INGEST_KEY_LENGTH = 16;

export const SECRET_KEYS = {
  anthropicApiKey: 'secret.anthropicApiKey',
  openRouterApiKey: 'secret.openRouterApiKey',
  openAiApiKey: 'secret.openAiApiKey',
  localApiKey: 'secret.localApiKey',
  databentoApiKey: 'secret.databentoApiKey',
  sierrachartDtcPassword: 'secret.sierrachartDtcPassword',
} as const;

export type SecretKeyName = keyof typeof SECRET_KEYS;

const RUNTIME_SETTING_KEYS = [
  'ai',
  'voice',
  'marketData',
  'providers',
  ...Object.values(SECRET_KEYS),
] as const;

function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

/**
 * Typed access to bootstrap `.env` configuration (ports, paths, DB URL, host security)
 * plus a synchronous in-memory cache of DB-backed runtime configuration (AI, voice,
 * market-data timing, built-in external provider settings, and AES-256-GCM encrypted
 * secrets).
 *
 * Runtime settings live strictly in PostgreSQL (`app_setting`) — hydrated once on
 * `onModuleInit()` and updated synchronously on every write via Settings / Onboarding UI.
 */
@Injectable()
export class AppConfigService implements OnModuleInit {
  private readonly logger = new Logger(AppConfigService.name);

  private encryptionKey: Buffer | null = null;
  private resolvedIngestKey: { key: string; source: 'env' | 'generated' | 'none' } | null = null;

  private aiState: AiRuntimeConfig = { ...DEFAULT_AI_CONFIG };
  private voiceState: VoiceRuntimeConfig = {
    ...DEFAULT_VOICE_CONFIG,
    sttReplacements: { ...DEFAULT_VOICE_CONFIG.sttReplacements },
  };
  private marketDataState: MarketDataRuntimeConfig = { ...DEFAULT_MARKET_DATA_CONFIG };
  private providersState: ProvidersRuntimeConfig = mergeProvidersConfig(DEFAULT_PROVIDERS_CONFIG, {});
  private secretsState: Record<SecretKeyName, string> = {
    anthropicApiKey: '',
    openRouterApiKey: '',
    openAiApiKey: '',
    localApiKey: '',
    databentoApiKey: '',
    sierrachartDtcPassword: '',
  };

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.ensureBootstrapKeys();
    await this.reloadFromDatabase();
  }

  /**
   * Load or auto-create `SETTINGS_ENCRYPTION_KEY` (app-only volume) and `INGEST_API_KEY`
   * (shared read-only with the `providers` container when not supplied via `.env`).
   */
  private ensureBootstrapKeys(): void {
    if (!this.encryptionKey) {
      const keyFile = resolve(this.secretsDir, 'encryption.key');
      this.encryptionKey = loadOrCreateEncryptionKey(
        this.config.get<string>('SETTINGS_ENCRYPTION_KEY'),
        keyFile,
      );
    }
    if (!this.resolvedIngestKey) {
      const envKey = this.config.get<string>('INGEST_API_KEY');
      const keyFile = this.ingestKeyFile;
      this.resolvedIngestKey = loadOrCreateIngestApiKey(envKey, keyFile, MIN_INGEST_KEY_LENGTH);
    }
  }

  /** Hydrate all DB-owned runtime settings & encrypted secrets into the synchronous cache. */
  async reloadFromDatabase(): Promise<void> {
    if (!this.prisma) return;
    this.ensureBootstrapKeys();

    const rows = await this.prisma.appSetting.findMany({
      where: { key: { in: [...RUNTIME_SETTING_KEYS] } },
    });
    const map = new Map(rows.map((r) => [r.key, r.value as unknown]));

    this.aiState = mergeAiConfig(DEFAULT_AI_CONFIG, map.get('ai'));
    this.voiceState = mergeVoiceConfig(DEFAULT_VOICE_CONFIG, map.get('voice'));
    this.marketDataState = mergeMarketDataConfig(DEFAULT_MARKET_DATA_CONFIG, map.get('marketData'));
    this.providersState = mergeProvidersConfig(DEFAULT_PROVIDERS_CONFIG, map.get('providers'));

    for (const [name, dbKey] of Object.entries(SECRET_KEYS) as Array<[SecretKeyName, string]>) {
      const raw = map.get(dbKey);
      this.secretsState[name] = this.decodeSecret(name, raw);
    }
  }

  private decodeSecret(name: string, raw: unknown): string {
    if (!raw) return '';
    if (isEncryptedSecretEnvelope(raw) && this.encryptionKey) {
      try {
        return decryptSecret(raw, this.encryptionKey);
      } catch (err) {
        this.logger.error(
          `Failed to decrypt secret "${name}" — check SETTINGS_ENCRYPTION_KEY or encryption.key volume: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return '';
      }
    }
    return '';
  }

  // --- Bootstrap environment (stays in .env / container env) ----------------

  get port(): number {
    return Number(this.config.get('PORT') ?? 3001);
  }

  /**
   * Interface address the HTTP server binds to. Defaults to loopback (`127.0.0.1`) for
   * native host safety; `docker-compose.yml` sets `HOST=0.0.0.0` inside the container
   * while binding `127.0.0.1:3001:3001` on the Docker host.
   */
  get bindHost(): string {
    const raw = (this.config.get<string>('HOST') ?? '127.0.0.1').trim();
    return raw || '127.0.0.1';
  }

  get webOrigin(): string {
    return this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:5173';
  }

  /** Extra hostnames allowed in the HTTP `Host` header (e.g. Tailscale/LAN hostnames). */
  get allowedHosts(): string[] {
    const out = new Set<string>();
    try {
      const web = new URL(this.webOrigin);
      if (web.hostname) out.add(web.hostname.toLowerCase());
    } catch {
      // ignore invalid URL
    }
    const raw = this.config.get<string>('ALLOWED_HOSTS') ?? '';
    for (const part of raw.split(',')) {
      const h = part.trim().toLowerCase();
      if (h) out.add(h);
    }
    return [...out];
  }

  /** Absolute root for Parquet market-data files. */
  get marketDataDir(): string {
    const raw = this.config.get<string>('MARKET_DATA_DIR') ?? './market-data';
    return resolve(process.cwd(), raw);
  }

  /** Absolute root for archived original import files (record-keeping, not in git). */
  get importArchiveDir(): string {
    const raw = this.config.get<string>('IMPORT_ARCHIVE_DIR') ?? './data/import-archive';
    return resolve(process.cwd(), raw);
  }

  /** Absolute root for user-uploaded trade screenshots (not in git). */
  get screenshotsDir(): string {
    const raw = this.config.get<string>('SCREENSHOTS_DIR') ?? './data/screenshots';
    return resolve(process.cwd(), raw);
  }

  /** App-only persistent directory holding the auto-generated `encryption.key` when not in `.env`. */
  get secretsDir(): string {
    const raw = this.config.get<string>('SECRETS_DIR') ?? './data/secrets';
    return resolve(process.cwd(), raw);
  }

  /** Path where an auto-generated `INGEST_API_KEY` is persisted (shared `:ro` with Docker `providers`). */
  get ingestKeyFile(): string {
    const raw = this.config.get<string>('INGEST_API_KEY_FILE') ?? './data/ingest-key/ingest.key';
    return resolve(process.cwd(), raw);
  }

  get pythonBin(): string {
    return this.config.get<string>('PYTHON_BIN') ?? 'python3';
  }

  /** Absolute path to the voice-transcriber package (for `python -m transcriber`). */
  get transcriberDir(): string {
    return resolve(process.cwd(), '../voice-transcriber');
  }

  /** Python interpreter for the local voice sidecar (Parakeet + Kokoro). Defaults to PYTHON_BIN. */
  get voicePythonBin(): string {
    const v =
      this.config.get<string>('VOICE_PYTHON_BIN') ?? this.config.get<string>('WHISPER_PYTHON_BIN');
    return v && v.trim() ? v : this.pythonBin;
  }

  /** Persistent cache dir for downloaded STT model weights (a volume in Docker). */
  get sttModelsDir(): string {
    const raw =
      this.config.get<string>('STT_MODELS_DIR') ??
      this.config.get<string>('WHISPER_MODELS_DIR') ??
      './data/stt-models';
    return resolve(process.cwd(), raw);
  }

  /** Persistent cache dir for downloaded TTS model weights (a volume in Docker). */
  get ttsModelsDir(): string {
    const raw =
      this.config.get<string>('TTS_MODELS_DIR') ??
      this.config.get<string>('PIPER_VOICES_DIR') ??
      './data/tts-models';
    return resolve(process.cwd(), raw);
  }

  /** Exchange timezone for futures session/trading-day math (ET for GLBX index). */
  get exchangeTimezone(): string {
    return 'America/New_York';
  }

  /**
   * Whether Core automatically fetches the public US economic calendar (FinancialJuice).
   * Enabled by default; set `ECON_CALENDAR_ENABLED=false` to disable all outbound calendar syncs.
   */
  get econCalendarEnabled(): boolean {
    const raw = (this.config.get<string>('ECON_CALENDAR_ENABLED') ?? 'true').trim().toLowerCase();
    return !['0', 'false', 'no', 'off'].includes(raw);
  }

  /**
   * Shared secret required via `x-api-key` (or `Authorization: Bearer <key>`) on all
   * `/api/ingest/*` and `/api/live/*` data-provider endpoints.
   */
  get ingestApiKey(): string {
    if (this.resolvedIngestKey) return this.resolvedIngestKey.key;
    return this.config.get<string>('INGEST_API_KEY') ?? '';
  }

  /** True when a strong `INGEST_API_KEY` is configured so external providers can authenticate. */
  get ingestConfigured(): boolean {
    return this.ingestApiKey.trim().length >= MIN_INGEST_KEY_LENGTH;
  }

  /** Explicit on-demand reveal payload for Settings → Data & Onboarding (external provider setup). */
  getIngestKeyReveal(): IngestKeyRevealDto {
    if (!this.resolvedIngestKey) {
      const raw = (this.config.get<string>('INGEST_API_KEY') ?? '').trim();
      return { ingestApiKey: raw, source: raw.length >= MIN_INGEST_KEY_LENGTH ? 'env' : 'none' };
    }
    return {
      ingestApiKey: this.resolvedIngestKey.key,
      source: this.resolvedIngestKey.source,
    };
  }

  // --- DB-backed runtime config: Market Data --------------------------------

  get marketDataConfig(): MarketDataRuntimeConfig {
    return { ...this.marketDataState };
  }

  /**
   * Minutes after a market's last live close before its session bars are re-queued for
   * refresh, so the chart shows what price did after the exit. Debounced per market. Default 30.
   */
  get marketDataRefreshDelayMs(): number {
    return this.marketDataState.refreshDelayMin * 60_000;
  }

  // --- DB-backed runtime config: AI analysis --------------------------------

  get aiConfig(): AiRuntimeConfig {
    return { ...this.aiState };
  }

  get aiProvider(): AiProviderId {
    return this.aiState.provider;
  }

  get anthropicApiKey(): string {
    return this.secretsState.anthropicApiKey;
  }

  get openRouterApiKey(): string {
    return this.secretsState.openRouterApiKey;
  }

  get openAiApiKey(): string {
    return this.secretsState.openAiApiKey;
  }

  get localAiApiKey(): string {
    return this.secretsState.localApiKey;
  }

  get localAiBaseUrl(): string {
    return this.aiState.localBaseUrl;
  }

  get localAiVision(): boolean {
    return this.aiState.localVision;
  }

  get aiModel(): string {
    return this.aiState.model;
  }

  get aiModelPreflight(): string {
    return this.aiState.modelPreflight;
  }

  get aiMaxScreenshots(): number {
    return this.aiState.maxScreenshots;
  }

  /** True when the active provider has a key (so the UI can show AI affordances). */
  get aiConfigured(): boolean {
    if (this.aiProvider === 'local') {
      return this.localAiBaseUrl.trim().length > 0;
    }
    const key =
      this.aiProvider === 'openrouter'
        ? this.openRouterApiKey
        : this.aiProvider === 'openai'
          ? this.openAiApiKey
          : this.anthropicApiKey;
    return key.trim().length > 0;
  }

  getAiSettingsDto(): AiSettingsDto {
    return {
      ...this.aiState,
      anthropicApiKey: this.secretState('anthropicApiKey'),
      openRouterApiKey: this.secretState('openRouterApiKey'),
      openAiApiKey: this.secretState('openAiApiKey'),
      localApiKey: this.secretState('localApiKey'),
    };
  }

  // --- DB-backed runtime config: Voice (STT + TTS) --------------------------

  get voiceConfig(): VoiceRuntimeConfig {
    return {
      ...this.voiceState,
      sttReplacements: { ...this.voiceState.sttReplacements },
    };
  }

  get transcriptionEnabled(): boolean {
    return this.voiceState.sttEnabled;
  }

  get sttDevice(): string {
    return this.voiceState.sttDevice;
  }

  get sttComputeType(): string {
    return this.voiceState.sttComputeType;
  }

  get sttReplacements(): Record<string, string> {
    return { ...this.voiceState.sttReplacements };
  }

  get ttsEnabled(): boolean {
    return this.voiceState.ttsEnabled;
  }

  get ttsSpeed(): number {
    return this.voiceState.ttsSpeed;
  }

  ttsVoice(locale: string): string {
    return locale === 'es' ? this.voiceState.ttsVoiceEs : this.voiceState.ttsVoiceEn;
  }

  // --- DB-backed runtime config: Built-in external providers ----------------

  get providersConfig(): ProvidersRuntimeConfig {
    return mergeProvidersConfig(DEFAULT_PROVIDERS_CONFIG, this.providersState);
  }

  get databentoApiKey(): string {
    return this.secretsState.databentoApiKey;
  }

  get sierrachartDtcPassword(): string {
    return this.secretsState.sierrachartDtcPassword;
  }

  getProvidersSettingsDto(): ProvidersSettingsDto {
    return {
      ...this.providersConfig,
      databentoApiKey: this.secretState('databentoApiKey'),
      sierrachartDtcPassword: this.secretState('sierrachartDtcPassword'),
    };
  }

  /** Build the decrypted, provider-scoped remote config payload for `/api/ingest/providers/:id/config`. */
  getProviderRemoteConfig(providerId: BuiltinProviderId): ProviderRemoteConfigDto {
    const { enabled, config } = this.buildProviderPayload(providerId);
    const version = stableHash({ enabled, config });
    return { providerId, version, enabled, config };
  }

  /** Return the deterministic config version hash for a built-in provider (undefined for custom/external). */
  getProviderConfigVersion(providerId: string): string | undefined {
    if (!(BUILTIN_PROVIDER_IDS as readonly string[]).includes(providerId)) return undefined;
    return this.getProviderRemoteConfig(providerId as BuiltinProviderId).version;
  }

  /** Full supervisor manifest for `/api/ingest/providers/manifest`. */
  getProviderManifest(): ProviderManifestDto {
    const providers = {} as ProviderManifestDto['providers'];
    for (const id of BUILTIN_PROVIDER_IDS) {
      const remote = this.getProviderRemoteConfig(id);
      providers[id] = { enabled: remote.enabled, configVersion: remote.version };
    }
    return { version: stableHash(providers), providers };
  }

  private buildProviderPayload(providerId: BuiltinProviderId): {
    enabled: boolean;
    config: Record<string, unknown>;
  } {
    switch (providerId) {
      case 'databento-delayed': {
        const cfg = this.providersState['databento-delayed'];
        return {
          enabled: cfg.enabled,
          config: {
            apiKey: this.secretsState.databentoApiKey,
            dataset: cfg.dataset,
            sweepSec: cfg.sweepSec,
          },
        };
      }
      case 'databento-live': {
        const cfg = this.providersState['databento-live'];
        return {
          enabled: cfg.enabled,
          config: {
            apiKey: this.secretsState.databentoApiKey,
            dataset: cfg.dataset,
            sweepSec: cfg.sweepSec,
          },
        };
      }
      case 'yahoo': {
        const cfg = this.providersState.yahoo;
        return {
          enabled: cfg.enabled,
          config: {
            symbolMap: cfg.symbolMap,
            sweepSec: cfg.sweepSec,
          },
        };
      }
      case 'sierrachart-dtc': {
        const cfg = this.providersState['sierrachart-dtc'];
        return {
          enabled: cfg.enabled,
          config: {
            dtcHost: cfg.dtcHost,
            dtcPort: cfg.dtcPort,
            username: cfg.username,
            password: this.secretsState.sierrachartDtcPassword,
            backfillDays: cfg.backfillDays,
            accounts: cfg.accounts,
            priceScale: cfg.priceScale,
            priceScales: cfg.priceScales,
            simAccountRegex: cfg.simAccountRegex,
            forceSim: cfg.forceSim,
            tls: cfg.tls,
            tlsInsecure: cfg.tlsInsecure,
            skipEncodingRequest: cfg.skipEncodingRequest,
          },
        };
      }
      case 'csv-watcher': {
        const cfg = this.providersState['csv-watcher'];
        return {
          enabled: cfg.enabled,
          config: {
            sourceTz: cfg.sourceTz,
            priceScale: cfg.priceScale,
            ingestMode: cfg.ingestMode,
            pollSec: cfg.pollSec,
          },
        };
      }
      case 'broker-sync': {
        const cfg = this.providersState['broker-sync'];
        return {
          enabled: cfg.enabled,
          config: {
            defaultPollSec: cfg.defaultPollSec,
          },
        };
      }
    }
  }

  // --- Persistence mutations (DB + live in-memory cache update) -------------

  async updateAiSettings(dto: UpdateAiSettingsDto): Promise<void> {
    const next = mergeAiConfig(this.aiState, dto);
    await this.writeSetting('ai', next as unknown as Prisma.InputJsonValue);
    this.aiState = next;

    if (dto.anthropicApiKey !== undefined) {
      await this.writeSecret('anthropicApiKey', dto.anthropicApiKey);
    }
    if (dto.openRouterApiKey !== undefined) {
      await this.writeSecret('openRouterApiKey', dto.openRouterApiKey);
    }
    if (dto.openAiApiKey !== undefined) {
      await this.writeSecret('openAiApiKey', dto.openAiApiKey);
    }
    if (dto.localApiKey !== undefined) {
      await this.writeSecret('localApiKey', dto.localApiKey);
    }
  }

  async updateVoiceSettings(dto: UpdateVoiceSettingsDto): Promise<void> {
    const next = mergeVoiceConfig(this.voiceState, dto);
    await this.writeSetting('voice', next as unknown as Prisma.InputJsonValue);
    this.voiceState = next;
  }

  async updateMarketDataSettings(dto: UpdateMarketDataSettingsDto): Promise<void> {
    const next = mergeMarketDataConfig(this.marketDataState, dto);
    await this.writeSetting('marketData', next as unknown as Prisma.InputJsonValue);
    this.marketDataState = next;
  }

  /**
   * Persist partial provider config & secrets; returns the list of built-in provider IDs
   * whose effective remote config changed (so SSE/manifest listeners wake up immediately).
   */
  async updateProvidersSettings(dto: UpdateProvidersSettingsDto): Promise<BuiltinProviderId[]> {
    const before = new Map<BuiltinProviderId, string>();
    for (const id of BUILTIN_PROVIDER_IDS) {
      before.set(id, this.getProviderRemoteConfig(id).version);
    }

    const next = mergeProvidersConfig(this.providersState, dto);
    await this.writeSetting('providers', next as unknown as Prisma.InputJsonValue);
    this.providersState = next;

    if (dto.databentoApiKey !== undefined) {
      await this.writeSecret('databentoApiKey', dto.databentoApiKey);
    }
    if (dto.sierrachartDtcPassword !== undefined) {
      await this.writeSecret('sierrachartDtcPassword', dto.sierrachartDtcPassword);
    }

    const changed: BuiltinProviderId[] = [];
    for (const id of BUILTIN_PROVIDER_IDS) {
      if (this.getProviderRemoteConfig(id).version !== before.get(id)) {
        changed.push(id);
      }
    }
    return changed;
  }

  /** Encrypt an arbitrary string secret with the app's AES-256-GCM key. */
  encryptValue(plaintext: string): Prisma.InputJsonValue {
    this.ensureBootstrapKeys();
    return encryptSecret(plaintext, this.encryptionKey!) as unknown as Prisma.InputJsonValue;
  }

  /** Decrypt an AES-256-GCM secret envelope previously created by `encryptValue`. */
  decryptValue(envelope: unknown): string {
    this.ensureBootstrapKeys();
    if (!envelope || !isEncryptedSecretEnvelope(envelope) || !this.encryptionKey) return '';
    try {
      return decryptSecret(envelope, this.encryptionKey);
    } catch (err) {
      this.logger.error(
        `Failed to decrypt secret envelope: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }
  }

  private secretState(name: SecretKeyName): SecretStateDto {
    const value = this.secretsState[name];
    if (!value) return { configured: false, hint: null };
    return { configured: true, hint: maskSecretHint(value) };
  }

  private async writeSetting(key: string, value: Prisma.InputJsonValue): Promise<void> {
    if (!this.prisma) return;
    await this.prisma.appSetting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
  }

  private async writeSecret(name: SecretKeyName, raw: string | null): Promise<void> {
    const dbKey = SECRET_KEYS[name];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) {
      if (this.prisma) {
        await this.prisma.appSetting.deleteMany({ where: { key: dbKey } });
      }
      this.secretsState[name] = '';
      return;
    }

    this.ensureBootstrapKeys();
    const encrypted = encryptSecret(trimmed, this.encryptionKey!);
    await this.writeSetting(dbKey, encrypted as unknown as Prisma.InputJsonValue);
    this.secretsState[name] = trimmed;
  }
}
