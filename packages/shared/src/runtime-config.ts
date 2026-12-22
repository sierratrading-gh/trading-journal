import type { IngestFillMode } from './enums';
import { DEFAULT_STT_REPLACEMENTS } from './voice-replacements';

/**
 * DB-backed runtime configuration types, defaults, and sanitizing merge helpers
 * shared across the NestJS API, React Settings/Onboarding UI, and migration scripts.
 *
 * Secrets (API keys, broker passwords) are NEVER stored inside these plain config
 * objects or returned in plaintext on browser endpoints — see {@link SecretStateDto}.
 */

export const AI_PROVIDERS = ['openrouter', 'anthropic', 'openai', 'local'] as const;
export type AiProviderId = (typeof AI_PROVIDERS)[number];

export const DEFAULT_LOCAL_AI_URL = 'http://127.0.0.1:11434/v1';
export const DOCKER_LOCAL_AI_URL = 'http://host.docker.internal:11434/v1';

export type LocalHardwareTier = 'insufficient' | 'lightweight' | 'midrange' | 'high';

export interface LocalLlmCheckDto {
  inDocker: boolean;
  recommendedBaseUrl: string;
  totalRamGb: number;
  freeRamGb: number;
  cpuCores: number;
  gpuName: string | null;
  gpuVramGb: number | null;
  hardwareTier: LocalHardwareTier;
  warnings: string[];
  reachable: boolean;
  probeUrl: string;
  probeError: string | null;
  discoveredModels: string[];
}

export const DEFAULT_STT_MODEL = 'nemo-parakeet-tdt-0.6b-v3';

export const STT_DEVICES = ['auto', 'cpu', 'cuda'] as const;
export type SttDevice = (typeof STT_DEVICES)[number];

export const STT_COMPUTE_TYPES = ['auto', 'int8', 'float32'] as const;
export type SttComputeType = (typeof STT_COMPUTE_TYPES)[number];

export const BUILTIN_PROVIDER_IDS = [
  'databento-delayed',
  'databento-live',
  'yahoo',
  'sierrachart-dtc',
  'csv-watcher',
  'broker-sync',
] as const;
export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];

/** Safe Kokoro-82M voice identifier (lowercase `<lang><gender>_<name>`, no hyphens). */
export const KOKORO_VOICE_PATTERN = /^[a-z]{2}_[a-z0-9_]{1,40}$/;

/** Built-in Kokoro-82M v1.0 English voices (American + British). */
export const KOKORO_VOICES_EN = [
  'af_heart',
  'af_alloy',
  'af_aoede',
  'af_bella',
  'af_jessica',
  'af_kore',
  'af_nicole',
  'af_nova',
  'af_river',
  'af_sarah',
  'af_sky',
  'am_adam',
  'am_echo',
  'am_eric',
  'am_fenrir',
  'am_liam',
  'am_michael',
  'am_onyx',
  'am_puck',
  'am_santa',
  'bf_alice',
  'bf_emma',
  'bf_isabella',
  'bf_lily',
  'bm_daniel',
  'bm_fable',
  'bm_george',
  'bm_lewis',
] as const;

/** Built-in Kokoro-82M v1.0 Spanish voices. */
export const KOKORO_VOICES_ES = ['ef_dora', 'em_alex', 'em_santa'] as const;

export const DEFAULT_SIM_ACCOUNT_REGEX = '^sim(?:\\d+|[-_\\s].*)?$';

/** Masked browser-safe representation of an encrypted DB secret. */
export interface SecretStateDto {
  configured: boolean;
  /** Masked tail hint (e.g. "••••1a2b"), or null when unset. */
  hint: string | null;
}

export const EMPTY_SECRET_STATE: SecretStateDto = { configured: false, hint: null };

// --- AI analysis ------------------------------------------------------------

export interface AiRuntimeConfig {
  provider: AiProviderId;
  /** Default model override for the active provider. Empty ⇒ provider's built-in default. */
  model: string;
  /** Optional dedicated model override for the daily pre-market briefing. */
  modelPreflight: string;
  /** Maximum number of trade screenshots attached to an AI analysis (0..20). */
  maxScreenshots: number;
  /** OpenAI-compatible base URL for Ollama / LM Studio / vLLM (e.g. http://127.0.0.1:11434/v1). */
  localBaseUrl: string;
  /** Whether the selected local model accepts multimodal image inputs (disabled by default for safety). */
  localVision: boolean;
}

export const DEFAULT_AI_CONFIG: AiRuntimeConfig = {
  provider: 'openrouter',
  model: '',
  modelPreflight: '',
  maxScreenshots: 6,
  localBaseUrl: DEFAULT_LOCAL_AI_URL,
  localVision: false,
};

export interface AiSettingsDto extends AiRuntimeConfig {
  anthropicApiKey: SecretStateDto;
  openRouterApiKey: SecretStateDto;
  openAiApiKey: SecretStateDto;
  localApiKey: SecretStateDto;
}

export interface UpdateAiSettingsDto {
  provider?: AiProviderId;
  model?: string;
  modelPreflight?: string;
  maxScreenshots?: number;
  localBaseUrl?: string;
  localVision?: boolean;
  /** Non-empty string sets/replaces the key; empty string or null clears it; undefined leaves unchanged. */
  anthropicApiKey?: string | null;
  openRouterApiKey?: string | null;
  openAiApiKey?: string | null;
  localApiKey?: string | null;
}

// --- Voice notes (STT) & Text-to-speech (TTS) -------------------------------

export interface VoiceRuntimeConfig {
  sttEnabled: boolean;
  sttDevice: SttDevice;
  sttComputeType: SttComputeType;
  /** Whole-word, case-insensitive post-transcription replacements (e.g. `"s p x" -> "SPX"`). */
  sttReplacements: Record<string, string>;
  ttsEnabled: boolean;
  ttsVoiceEn: string;
  ttsVoiceEs: string;
  /** Speech rate multiplier for Kokoro TTS (0.5..2.0, default 1.0). */
  ttsSpeed: number;
}

export const DEFAULT_VOICE_CONFIG: VoiceRuntimeConfig = {
  sttEnabled: true,
  sttDevice: 'auto',
  sttComputeType: 'auto',
  sttReplacements: { ...DEFAULT_STT_REPLACEMENTS },
  ttsEnabled: true,
  ttsVoiceEn: 'af_heart',
  ttsVoiceEs: 'ef_dora',
  ttsSpeed: 1.0,
};

export type UpdateVoiceSettingsDto = Partial<VoiceRuntimeConfig>;

// --- Market-data runtime timing & post-exit excursion cutoffs ---------------

export type PostExitCutoffMode = 'rth_close' | 'globex_close' | 'custom';

export interface PostExitCutoffRule {
  mode: PostExitCutoffMode;
  /** Exchange-tz 24h "HH:MM" used when mode === 'custom' (e.g. "15:30"). */
  customTime?: string;
}

export interface MarketDataRuntimeConfig {
  /** Minutes after a market's last live close before Core re-queues its session bars for refresh. */
  refreshDelayMin: number;
  /** Post-exit MFE/MAE measurement cutoff for trades closed during RTH (09:30–16:00 ET). */
  postExitCutoffRth: PostExitCutoffRule;
  /** Post-exit MFE/MAE measurement cutoff for trades closed during Globex/overnight/premarket. */
  postExitCutoffGlobex: PostExitCutoffRule;
}

export const DEFAULT_MARKET_DATA_CONFIG: MarketDataRuntimeConfig = {
  refreshDelayMin: 30,
  postExitCutoffRth: { mode: 'rth_close' },
  postExitCutoffGlobex: { mode: 'rth_close' },
};

export type UpdateMarketDataSettingsDto = Partial<MarketDataRuntimeConfig>;

// --- External data providers (managed via DB + supervisor / remote config) --

export interface DatabentoProviderConfig {
  enabled: boolean;
  dataset: string;
  sweepSec: number;
}

export interface YahooProviderConfig {
  enabled: boolean;
  /** Custom symbol-root → Yahoo ticker overrides (e.g. { FDAX: "FDAX.DE" }). */
  symbolMap: Record<string, string>;
  sweepSec: number;
}

export interface SierraChartDtcConfig {
  enabled: boolean;
  /** Optional custom DTC host override. Blank ⇒ provider runtime default (127.0.0.1 native / host.docker.internal Docker). */
  dtcHost: string;
  dtcPort: number;
  username: string;
  backfillDays: number;
  /** TradeAccount allowlist (empty = all accounts). */
  accounts: string[];
  priceScale: string;
  priceScales: Record<string, number>;
  simAccountRegex: string;
  forceSim: boolean;
  tls: boolean;
  tlsInsecure: boolean;
  skipEncodingRequest: boolean;
}

export interface CsvWatcherConfig {
  enabled: boolean;
  sourceTz: string;
  priceScale: string;
  ingestMode: IngestFillMode;
  pollSec: number;
}

export interface BrokerSyncProviderConfig {
  enabled: boolean;
  defaultPollSec: number;
}

export interface ProvidersRuntimeConfig {
  'databento-delayed': DatabentoProviderConfig;
  'databento-live': DatabentoProviderConfig;
  yahoo: YahooProviderConfig;
  'sierrachart-dtc': SierraChartDtcConfig;
  'csv-watcher': CsvWatcherConfig;
  'broker-sync': BrokerSyncProviderConfig;
}

export const DEFAULT_PROVIDERS_CONFIG: ProvidersRuntimeConfig = {
  'databento-delayed': {
    enabled: false,
    dataset: 'GLBX.MDP3',
    sweepSec: 180,
  },
  'databento-live': {
    enabled: false,
    dataset: 'GLBX.MDP3',
    sweepSec: 60,
  },
  yahoo: {
    enabled: false,
    symbolMap: {},
    sweepSec: 120,
  },
  'sierrachart-dtc': {
    enabled: false,
    dtcHost: '',
    dtcPort: 11099,
    username: '',
    backfillDays: 7,
    accounts: [],
    priceScale: 'auto',
    priceScales: {},
    simAccountRegex: DEFAULT_SIM_ACCOUNT_REGEX,
    forceSim: false,
    tls: false,
    tlsInsecure: false,
    skipEncodingRequest: false,
  },
  'csv-watcher': {
    enabled: false,
    sourceTz: 'UTC',
    priceScale: 'auto',
    ingestMode: 'backfill',
    pollSec: 5,
  },
  'broker-sync': {
    enabled: false,
    defaultPollSec: 30,
  },
};

export interface ProvidersSettingsDto extends ProvidersRuntimeConfig {
  databentoApiKey: SecretStateDto;
  sierrachartDtcPassword: SecretStateDto;
}

export interface UpdateProvidersSettingsDto {
  databentoApiKey?: string | null;
  sierrachartDtcPassword?: string | null;
  'databento-delayed'?: Partial<DatabentoProviderConfig>;
  'databento-live'?: Partial<DatabentoProviderConfig>;
  yahoo?: Partial<YahooProviderConfig>;
  'sierrachart-dtc'?: Partial<SierraChartDtcConfig>;
  'csv-watcher'?: Partial<CsvWatcherConfig>;
  'broker-sync'?: Partial<BrokerSyncProviderConfig>;
}

// --- Ingest remote-config & manifest DTOs (authenticated `/api/ingest/*`) ---

export interface ProviderManifestEntryDto {
  enabled: boolean;
  configVersion: string;
}

export interface ProviderManifestDto {
  version: string;
  providers: Record<BuiltinProviderId, ProviderManifestEntryDto>;
}

export interface ProviderRemoteConfigDto {
  providerId: string;
  version: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

/** Browser response for explicit "Reveal Ingest API Key" action in Settings → Data. */
export interface IngestKeyRevealDto {
  ingestApiKey: string;
  source: 'env' | 'generated' | 'none';
}

// --- Sanitizing merge helpers -----------------------------------------------

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function clampBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function cleanStr(v: unknown, fallback: string, maxLen = 256): string {
  return typeof v === 'string' ? v.trim().slice(0, maxLen) : fallback;
}

function cleanStringRecord(v: unknown, fallback: Record<string, string>): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fallback;
  const out: Record<string, string> = {};
  for (const [rawK, rawVal] of Object.entries(v as Record<string, unknown>)) {
    const k = rawK.trim().toUpperCase().slice(0, 32);
    const val = typeof rawVal === 'string' ? rawVal.trim().slice(0, 64) : '';
    if (k && val) out[k] = val;
  }
  return out;
}

function cleanNumberRecord(v: unknown, fallback: Record<string, number>): Record<string, number> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fallback;
  const out: Record<string, number> = {};
  for (const [rawK, rawVal] of Object.entries(v as Record<string, unknown>)) {
    const k = rawK.trim().toUpperCase().slice(0, 32);
    const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (k && Number.isFinite(n) && n > 0) out[k] = n;
  }
  return out;
}

function cleanStringArray(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return fallback;
  return v
    .map((item) => (typeof item === 'string' ? item.trim().slice(0, 128) : ''))
    .filter(Boolean);
}

export function mergeAiConfig(base: AiRuntimeConfig, override: unknown): AiRuntimeConfig {
  const o = (override ?? {}) as Partial<Record<keyof AiRuntimeConfig, unknown>>;
  const provider =
    typeof o.provider === 'string' && (AI_PROVIDERS as readonly string[]).includes(o.provider)
      ? (o.provider as AiProviderId)
      : base.provider;
  return {
    provider,
    model: cleanStr(o.model, base.model, 160),
    modelPreflight: cleanStr(o.modelPreflight, base.modelPreflight, 160),
    maxScreenshots: Math.round(clampNum(o.maxScreenshots, 0, 20, base.maxScreenshots)),
    localBaseUrl: cleanStr(o.localBaseUrl, base.localBaseUrl, 256) || DEFAULT_LOCAL_AI_URL,
    localVision: clampBool(o.localVision, base.localVision),
  };
}

function cleanReplacementsRecord(
  v: unknown,
  fallback: Record<string, string>,
): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...fallback };
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawK, rawVal] of Object.entries(v as Record<string, unknown>)) {
    if (count >= 500) break;
    const k = rawK.trim().toLowerCase().slice(0, 64);
    const val = typeof rawVal === 'string' ? rawVal.trim().slice(0, 64) : '';
    if (k && val) {
      out[k] = val;
      count += 1;
    }
  }
  return out;
}

export function mergeVoiceConfig(base: VoiceRuntimeConfig, override: unknown): VoiceRuntimeConfig {
  const o = (override ?? {}) as Partial<Record<keyof VoiceRuntimeConfig, unknown>>;
  const sttDevice =
    typeof o.sttDevice === 'string' && (STT_DEVICES as readonly string[]).includes(o.sttDevice)
      ? (o.sttDevice as SttDevice)
      : base.sttDevice;
  const sttComputeType =
    typeof o.sttComputeType === 'string' && (STT_COMPUTE_TYPES as readonly string[]).includes(o.sttComputeType)
      ? (o.sttComputeType as SttComputeType)
      : base.sttComputeType;
  const rawEn = typeof o.ttsVoiceEn === 'string' ? o.ttsVoiceEn.trim() : '';
  const rawEs = typeof o.ttsVoiceEs === 'string' ? o.ttsVoiceEs.trim() : '';
  return {
    sttEnabled: clampBool(o.sttEnabled, base.sttEnabled),
    sttDevice,
    sttComputeType,
    sttReplacements: cleanReplacementsRecord(o.sttReplacements, base.sttReplacements),
    ttsEnabled: clampBool(o.ttsEnabled, base.ttsEnabled),
    // Legacy Piper voice names contain hyphens/uppercase and fail KOKORO_VOICE_PATTERN,
    // so existing DB rows automatically migrate to the Kokoro defaults.
    ttsVoiceEn: KOKORO_VOICE_PATTERN.test(rawEn) ? rawEn : base.ttsVoiceEn,
    ttsVoiceEs: KOKORO_VOICE_PATTERN.test(rawEs) ? rawEs : base.ttsVoiceEs,
    ttsSpeed: Math.round(clampNum(o.ttsSpeed, 0.5, 2.0, base.ttsSpeed) * 20) / 20,
  };
}

function mergeCutoffRule(base: PostExitCutoffRule, override: unknown): PostExitCutoffRule {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return { ...base };
  }
  const o = override as Partial<Record<keyof PostExitCutoffRule, unknown>>;
  const mode: PostExitCutoffMode =
    o.mode === 'rth_close' || o.mode === 'globex_close' || o.mode === 'custom'
      ? o.mode
      : base.mode;
  const rawTime = typeof o.customTime === 'string' ? o.customTime.trim() : '';
  const customTime =
    mode === 'custom'
      ? /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime)
        ? rawTime
        : base.customTime ?? '16:00'
      : undefined;
  return customTime ? { mode, customTime } : { mode };
}

export function mergeMarketDataConfig(
  base: MarketDataRuntimeConfig,
  override: unknown,
): MarketDataRuntimeConfig {
  const o = (override ?? {}) as Partial<Record<keyof MarketDataRuntimeConfig, unknown>>;
  return {
    refreshDelayMin: Math.round(clampNum(o.refreshDelayMin, 0, 240, base.refreshDelayMin)),
    postExitCutoffRth: mergeCutoffRule(base.postExitCutoffRth, o.postExitCutoffRth),
    postExitCutoffGlobex: mergeCutoffRule(base.postExitCutoffGlobex, o.postExitCutoffGlobex),
  };
}

function mergeDatabentoConfig(
  base: DatabentoProviderConfig,
  override: unknown,
): DatabentoProviderConfig {
  const o = (override ?? {}) as Partial<Record<keyof DatabentoProviderConfig, unknown>>;
  return {
    enabled: clampBool(o.enabled, base.enabled),
    dataset: cleanStr(o.dataset, base.dataset, 64) || base.dataset,
    sweepSec: clampNum(o.sweepSec, 10, 3600, base.sweepSec),
  };
}

function mergeYahooConfig(base: YahooProviderConfig, override: unknown): YahooProviderConfig {
  const o = (override ?? {}) as Partial<Record<keyof YahooProviderConfig, unknown>>;
  return {
    enabled: clampBool(o.enabled, base.enabled),
    symbolMap: cleanStringRecord(o.symbolMap, base.symbolMap),
    sweepSec: clampNum(o.sweepSec, 15, 3600, base.sweepSec),
  };
}

function mergeSierraChartDtcConfig(
  base: SierraChartDtcConfig,
  override: unknown,
): SierraChartDtcConfig {
  const o = (override ?? {}) as Partial<Record<keyof SierraChartDtcConfig, unknown>>;
  return {
    enabled: clampBool(o.enabled, base.enabled),
    dtcHost: cleanStr(o.dtcHost, base.dtcHost, 255),
    dtcPort: Math.round(clampNum(o.dtcPort, 1, 65535, base.dtcPort)),
    username: cleanStr(o.username, base.username, 128),
    backfillDays: Math.round(clampNum(o.backfillDays, 0, 365, base.backfillDays)),
    accounts: cleanStringArray(o.accounts, base.accounts),
    priceScale: cleanStr(o.priceScale, base.priceScale, 32) || 'auto',
    priceScales: cleanNumberRecord(o.priceScales, base.priceScales),
    simAccountRegex: cleanStr(o.simAccountRegex, base.simAccountRegex, 256),
    forceSim: clampBool(o.forceSim, base.forceSim),
    tls: clampBool(o.tls, base.tls),
    tlsInsecure: clampBool(o.tlsInsecure, base.tlsInsecure),
    skipEncodingRequest: clampBool(o.skipEncodingRequest, base.skipEncodingRequest),
  };
}

function mergeCsvWatcherConfig(base: CsvWatcherConfig, override: unknown): CsvWatcherConfig {
  const o = (override ?? {}) as Partial<Record<keyof CsvWatcherConfig, unknown>>;
  const ingestMode: IngestFillMode =
    o.ingestMode === 'live' || o.ingestMode === 'backfill' ? o.ingestMode : base.ingestMode;
  return {
    enabled: clampBool(o.enabled, base.enabled),
    sourceTz: cleanStr(o.sourceTz, base.sourceTz, 64) || 'UTC',
    priceScale: cleanStr(o.priceScale, base.priceScale, 32) || 'auto',
    ingestMode,
    pollSec: clampNum(o.pollSec, 0.5, 3600, base.pollSec),
  };
}

function mergeBrokerSyncConfig(
  base: BrokerSyncProviderConfig,
  override: unknown,
): BrokerSyncProviderConfig {
  const o = (override ?? {}) as Partial<Record<keyof BrokerSyncProviderConfig, unknown>>;
  return {
    enabled: clampBool(o.enabled, base.enabled),
    defaultPollSec: Math.round(clampNum(o.defaultPollSec, 5, 3600, base.defaultPollSec)),
  };
}

export function mergeProvidersConfig(
  base: ProvidersRuntimeConfig,
  override: unknown,
): ProvidersRuntimeConfig {
  const o = (override ?? {}) as Partial<Record<BuiltinProviderId, unknown>>;
  return {
    'databento-delayed': mergeDatabentoConfig(base['databento-delayed'], o['databento-delayed']),
    'databento-live': mergeDatabentoConfig(base['databento-live'], o['databento-live']),
    yahoo: mergeYahooConfig(base.yahoo, o.yahoo),
    'sierrachart-dtc': mergeSierraChartDtcConfig(base['sierrachart-dtc'], o['sierrachart-dtc']),
    'csv-watcher': mergeCsvWatcherConfig(base['csv-watcher'], o['csv-watcher']),
    'broker-sync': mergeBrokerSyncConfig(base['broker-sync'], o['broker-sync']),
  };
}

/** Produce a safe masked tail hint (e.g. "••••a1b2") without exposing the secret. */
export function maskSecretHint(secret: string): string | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return '••••';
  return `••••${trimmed.slice(-4)}`;
}
