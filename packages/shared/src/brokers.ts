import type { AssetClass } from './enums';
import type { SecretStateDto } from './runtime-config';

/**
 * Native catalog of supported live broker/exchange connectors and desktop
 * trading-platform forwarders. Drives both the Settings → Data connection UI
 * and the first-run Setup Wizard dynamically.
 */

export const BROKER_CATEGORIES = ['futures', 'equities', 'crypto'] as const;
export type BrokerCategory = (typeof BROKER_CATEGORIES)[number];

export const BROKER_ENVIRONMENTS = ['live', 'paper', 'demo'] as const;
export type BrokerEnvironment = (typeof BROKER_ENVIRONMENTS)[number];

export const BROKER_SYNC_MODES = ['websocket', 'poll'] as const;
export type BrokerSyncMode = (typeof BROKER_SYNC_MODES)[number];

export const BROKER_IDS = [
  // Futures & multi-asset derivatives
  'tradovate',
  'topstep',
  'ibkr-flex',
  'tastytrade',
  'tradestation',
  // Equities & options
  'alpaca',
  'schwab',
  'tradier',
  'webull',
  'public',
  'questrade',
  'etrade',
  'trading212',
  // Crypto & perpetuals
  'binance',
  'hyperliquid',
  'bybit',
  'okx',
  'kucoin',
  'kraken',
  'coinbase',
  'robinhood-crypto',
  'crypto-com',
  'gemini',
] as const;
export type BrokerId = (typeof BROKER_IDS)[number];

export const DESKTOP_PLATFORM_IDS = [
  'ninjatrader',
  'motivewave',
  'quantower',
  'atas',
] as const;
export type DesktopPlatformId = (typeof DESKTOP_PLATFORM_IDS)[number];

export interface BrokerCredentialField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  helpText?: string;
}

export interface BrokerDescriptor {
  id: BrokerId;
  name: string;
  category: BrokerCategory;
  assetClasses: AssetClass[];
  syncMode: BrokerSyncMode;
  environments: BrokerEnvironment[];
  defaultEnvironment: BrokerEnvironment;
  supportsOrderEvents: boolean;
  usesStatementTimezone: boolean;
  defaultPollSec: number;
  fields: BrokerCredentialField[];
  setupSummary: string;
}

export interface DesktopPlatformDescriptor {
  id: DesktopPlatformId;
  name: string;
  integrationDir: string;
  language: string;
  steps: string[];
}

export const BROKER_CATALOG: readonly BrokerDescriptor[] = [
  {
    id: 'tradovate',
    name: 'Tradovate',
    category: 'futures',
    assetClasses: ['futures'],
    syncMode: 'websocket',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: true,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'username', label: 'Username', secret: false, required: true, placeholder: 'your-username' },
      { key: 'password', label: 'Password', secret: true, required: true },
      { key: 'appId', label: 'App ID', secret: false, required: true, placeholder: 'TradingJournal' },
      { key: 'cid', label: 'Client ID (CID)', secret: false, required: true, placeholder: '8' },
      { key: 'sec', label: 'API Secret', secret: true, required: true },
    ],
    setupSummary: 'Generate an API key in Tradovate Application Settings (read-only/market permissions). Supports live WebSocket fills and order events.',
  },
  {
    id: 'topstep',
    name: 'Topstep (ProjectX)',
    category: 'futures',
    assetClasses: ['futures'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 15,
    fields: [
      { key: 'userName', label: 'TopstepX Username', secret: false, required: true },
      { key: 'apiKey', label: 'ProjectX API Key', secret: true, required: true },
    ],
    setupSummary: 'Create a self-serve API key in TopstepX API settings. Syncs active accounts, positions, and 30-day fills.',
  },
  {
    id: 'ibkr-flex',
    name: 'Interactive Brokers (Flex Query)',
    category: 'futures',
    assetClasses: ['futures', 'equity', 'option', 'forex'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: true,
    defaultPollSec: 300,
    fields: [
      { key: 'flexToken', label: 'Flex Web Service Token', secret: true, required: true },
      { key: 'flexQueryId', label: 'Flex Query ID', secret: false, required: true, placeholder: '123456' },
    ],
    setupSummary: 'Enable Flex Web Service in IBKR Client Portal → Performance & Reports → Flex Queries (include Trades at Execution level).',
  },
  {
    id: 'tastytrade',
    name: 'tastytrade',
    category: 'futures',
    assetClasses: ['futures', 'equity', 'option'],
    syncMode: 'websocket',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: true,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'username', label: 'Username or Email', secret: false, required: true },
      { key: 'password', label: 'Password', secret: true, required: false, helpText: 'Used for initial login; replaced automatically with rotating remember token.' },
      { key: 'rememberToken', label: 'Remember Token (optional)', secret: true, required: false },
    ],
    setupSummary: 'Uses tastytrade official API with rotating remember tokens and live Account Streamer updates.',
  },
  {
    id: 'tradestation',
    name: 'TradeStation',
    category: 'futures',
    assetClasses: ['futures', 'equity', 'option'],
    syncMode: 'poll',
    environments: ['live', 'paper'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 20,
    fields: [
      { key: 'clientId', label: 'OAuth Client ID', secret: false, required: true },
      { key: 'clientSecret', label: 'OAuth Client Secret', secret: true, required: true },
      { key: 'refreshToken', label: 'OAuth Refresh Token', secret: true, required: true },
    ],
    setupSummary: 'Uses your TradeStation API v3 OAuth2 refresh token (read-only scope).',
  },
  {
    id: 'alpaca',
    name: 'Alpaca',
    category: 'equities',
    assetClasses: ['equity', 'crypto'],
    syncMode: 'websocket',
    environments: ['paper', 'live'],
    defaultEnvironment: 'paper',
    supportsOrderEvents: true,
    usesStatementTimezone: false,
    defaultPollSec: 20,
    fields: [
      { key: 'apiKey', label: 'API Key ID', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret Key', secret: true, required: true },
    ],
    setupSummary: 'Generate an API Key in Alpaca Dashboard. Streams live fills via WebSocket and backfills FILL activities.',
  },
  {
    id: 'schwab',
    name: 'Charles Schwab',
    category: 'equities',
    assetClasses: ['equity', 'option', 'futures'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'clientId', label: 'App Key (Client ID)', secret: false, required: true },
      { key: 'clientSecret', label: 'App Secret', secret: true, required: true },
      { key: 'refreshToken', label: 'OAuth2 Refresh Token', secret: true, required: true },
    ],
    setupSummary: 'Uses your Schwab Developer Portal Trader API OAuth2 credentials.',
  },
  {
    id: 'tradier',
    name: 'Tradier',
    category: 'equities',
    assetClasses: ['equity', 'option'],
    syncMode: 'poll',
    environments: ['live', 'paper'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'accessToken', label: 'API Access Token', secret: true, required: true },
    ],
    setupSummary: 'Generate a read-only access token from Tradier Developer Settings.',
  },
  {
    id: 'webull',
    name: 'Webull (OpenAPI)',
    category: 'equities',
    assetClasses: ['equity', 'option'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'appKey', label: 'App Key', secret: false, required: true },
      { key: 'appSecret', label: 'App Secret', secret: true, required: true },
    ],
    setupSummary: 'Uses Webull OpenAPI App Key and Secret (reads up to 1 year of order history).',
  },
  {
    id: 'public',
    name: 'Public.com',
    category: 'equities',
    assetClasses: ['equity', 'option', 'crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'apiSecret', label: 'API Secret Key', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only API secret key in Public.com API settings.',
  },
  {
    id: 'questrade',
    name: 'Questrade',
    category: 'equities',
    assetClasses: ['equity', 'option'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'refreshToken', label: 'API Refresh Token', secret: true, required: true },
    ],
    setupSummary: 'Generate a personal API token in Questrade App Hub. Rotated tokens are persisted automatically.',
  },
  {
    id: 'etrade',
    name: 'E*TRADE',
    category: 'equities',
    assetClasses: ['equity', 'option'],
    syncMode: 'poll',
    environments: ['live', 'paper'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'consumerKey', label: 'OAuth Consumer Key', secret: false, required: true },
      { key: 'consumerSecret', label: 'OAuth Consumer Secret', secret: true, required: true },
      { key: 'accessToken', label: 'OAuth Access Token', secret: true, required: true },
      { key: 'accessTokenSecret', label: 'OAuth Access Token Secret', secret: true, required: true },
    ],
    setupSummary: 'Uses E*TRADE OAuth 1.0a consumer and access tokens.',
  },
  {
    id: 'trading212',
    name: 'Trading 212',
    category: 'equities',
    assetClasses: ['equity'],
    syncMode: 'poll',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 60,
    fields: [
      { key: 'apiKey', label: 'API Key', secret: true, required: true },
    ],
    setupSummary: 'Generate a read-only API key in Trading 212 Settings → API.',
  },
  {
    id: 'binance',
    name: 'Binance (Futures & Spot)',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'websocket',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: true,
    usesStatementTimezone: false,
    defaultPollSec: 15,
    fields: [
      { key: 'apiKey', label: 'API Key (Read-Only)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only API key (Enable Reading only). Supports USD-M perpetual futures and User Data Stream.',
  },
  {
    id: 'hyperliquid',
    name: 'Hyperliquid',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'websocket',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 15,
    fields: [
      { key: 'walletAddress', label: 'Wallet Address (0x...)', secret: false, required: true, placeholder: '0x...' },
    ],
    setupSummary: 'Read-only public wallet sync — no private key required. Streams live fills via WebSocket.',
  },
  {
    id: 'bybit',
    name: 'Bybit',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'websocket',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 15,
    fields: [
      { key: 'apiKey', label: 'API Key (Read-Only)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only V5 API key in Bybit API Management. Supports linear, inverse, and spot executions.',
  },
  {
    id: 'okx',
    name: 'OKX',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 20,
    fields: [
      { key: 'apiKey', label: 'API Key (Read-Only)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
      { key: 'passphrase', label: 'Passphrase', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only V5 API key with passphrase in OKX API settings.',
  },
  {
    id: 'kucoin',
    name: 'KuCoin',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 20,
    fields: [
      { key: 'apiKey', label: 'API Key (Read-Only)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
      { key: 'passphrase', label: 'Passphrase', secret: true, required: true },
    ],
    setupSummary: 'Create a General (read-only) V2 API key with passphrase in KuCoin.',
  },
  {
    id: 'kraken',
    name: 'Kraken',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'apiKey', label: 'API Key', secret: false, required: true },
      { key: 'apiSecret', label: 'Private Key (Base64)', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only API key with Query Funds + Query Closed Orders & Trades permissions.',
  },
  {
    id: 'coinbase',
    name: 'Coinbase (Advanced Trade)',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'accessToken', label: 'OAuth2 Access Token / Bearer JWT', secret: true, required: true },
    ],
    setupSummary: 'Uses Coinbase Advanced Trade read-only OAuth2 token or CDP JWT.',
  },
  {
    id: 'robinhood-crypto',
    name: 'Robinhood Crypto',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'apiKey', label: 'API Key', secret: false, required: true },
      { key: 'privateKey', label: 'Ed25519 Private Key (Base64)', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only Crypto Trading API key with an Ed25519 keypair in Robinhood.',
  },
  {
    id: 'crypto-com',
    name: 'Crypto.com Exchange',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'apiKey', label: 'API Key (Read-Only)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
    ],
    setupSummary: 'Create a read-only API key in Crypto.com Exchange settings.',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    category: 'crypto',
    assetClasses: ['crypto'],
    syncMode: 'poll',
    environments: ['live', 'demo'],
    defaultEnvironment: 'live',
    supportsOrderEvents: false,
    usesStatementTimezone: false,
    defaultPollSec: 30,
    fields: [
      { key: 'apiKey', label: 'API Key (Auditor Role)', secret: false, required: true },
      { key: 'apiSecret', label: 'API Secret', secret: true, required: true },
    ],
    setupSummary: 'Create an Auditor-role (strictly read-only) API key in Gemini settings.',
  },
];

export const DESKTOP_PLATFORM_CATALOG: readonly DesktopPlatformDescriptor[] = [
  {
    id: 'ninjatrader',
    name: 'NinjaTrader 8',
    integrationDir: 'integrations/ninjatrader-forwarder',
    language: 'C# AddOn',
    steps: [
      'Copy integrations/ninjatrader-forwarder/TradingJournalForwarder.cs into Documents\\NinjaTrader 8\\bin\\Custom\\AddOns\\.',
      'Open NinjaScript Editor in NinjaTrader 8 and press F5 to compile.',
      'Set your local API URL (http://127.0.0.1:3001) and Ingest API Key in the AddOn settings.',
    ],
  },
  {
    id: 'motivewave',
    name: 'MotiveWave',
    integrationDir: 'integrations/motivewave-forwarder',
    language: 'Java SDK Extension',
    steps: [
      'Build integrations/motivewave-forwarder with the MotiveWave SDK jar and copy the compiled class/jar into your MotiveWave extensions folder.',
      'Attach the Trading Journal Fill Forwarder study to any active workspace chart.',
      'Configure the local API URL (http://127.0.0.1:3001) and Ingest API Key in the study parameters.',
    ],
  },
  {
    id: 'quantower',
    name: 'Quantower',
    integrationDir: 'integrations/quantower-forwarder',
    language: 'C# Plugin',
    steps: [
      'Build integrations/quantower-forwarder against TradingPlatform.BusinessLayer.dll and place the DLL in Quantower\\Settings\\Scripts\\.',
      'Enable the Trading Journal Forwarder plugin from Quantower’s panel menu.',
      'Enter http://127.0.0.1:3001 and your Ingest API Key in the plugin settings.',
    ],
  },
  {
    id: 'atas',
    name: 'ATAS X',
    integrationDir: 'integrations/atas-forwarder',
    language: 'C# Strategy',
    steps: [
      'Build integrations/atas-forwarder against ATAS.Strategies.Chart.dll and drop the DLL into Documents\\ATAS\\Strategies\\.',
      'Attach the Trading Journal Fill Forwarder strategy (read-only; places zero orders) in ATAS.',
      'Set http://127.0.0.1:3001 and your Ingest API Key in the strategy parameters.',
    ],
  },
];

export function getBrokerDescriptor(brokerId: string): BrokerDescriptor | undefined {
  return BROKER_CATALOG.find((b) => b.id === brokerId);
}

// --- API DTOs ---------------------------------------------------------------

export interface BrokerConnectionDto {
  id: string;
  brokerId: BrokerId;
  label: string;
  enabled: boolean;
  environment: BrokerEnvironment;
  statementTimezone: string;
  pollIntervalSec: number;
  backfillDays: number;
  /** Masked state of each configured credential field (never plaintext for secret fields). */
  credentials: Record<string, SecretStateDto & { value?: string }>;
  lastSyncAt: string | null;
  lastStatus: 'healthy' | 'degraded' | 'error' | 'idle';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBrokerConnectionDto {
  brokerId: BrokerId;
  label?: string;
  enabled?: boolean;
  environment?: BrokerEnvironment;
  statementTimezone?: string;
  pollIntervalSec?: number;
  backfillDays?: number;
  credentials: Record<string, string>;
}

export interface UpdateBrokerConnectionDto {
  label?: string;
  enabled?: boolean;
  environment?: BrokerEnvironment;
  statementTimezone?: string;
  pollIntervalSec?: number;
  backfillDays?: number;
  /** Only provided keys are updated; empty string clears a field; omitted keys stay unchanged. */
  credentials?: Record<string, string | null>;
}

export interface TestBrokerConnectionDraftDto {
  brokerId: BrokerId;
  environment?: BrokerEnvironment;
  statementTimezone?: string;
  credentials: Record<string, string>;
}

export interface TestBrokerConnectionResultDto {
  ok: boolean;
  message: string;
  accountsDiscovered?: string[];
  fillsSampled?: number;
}

/** Decrypted payload served strictly over `/api/ingest/broker-connections` (API-key guarded). */
export interface IngestBrokerConnectionDto {
  id: string;
  brokerId: BrokerId;
  label: string;
  environment: BrokerEnvironment;
  statementTimezone: string;
  pollIntervalSec: number;
  backfillDays: number;
  credentials: Record<string, string>;
  cursor: Record<string, unknown> | null;
}

export interface UpdateBrokerConnectionStateDto {
  status?: 'healthy' | 'degraded' | 'error' | 'idle';
  error?: string | null;
  lastSyncAt?: string;
  cursor?: Record<string, unknown> | null;
  /** Optional rotated credentials (e.g., OAuth2 / Questrade refresh tokens) to persist encrypted. */
  rotatedCredentials?: Record<string, string>;
}
