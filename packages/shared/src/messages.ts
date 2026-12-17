/**
 * The i18n message-code contract.
 *
 * Internationalization rule: the backend NEVER returns user-facing prose. It
 * returns a stable `code` plus a typed `data` payload. The frontend owns every
 * display string and renders `t(code, data)` against the active locale's resource
 * bundle. Adding a language = translating the values, with zero backend changes.
 *
 * Both the API and the web app import this module, so the set of codes and the
 * shape of each payload are a single typed contract — a locale bundle that omits
 * a code, or a payload that drifts, is caught at build time (see the web app's
 * `assertLocaleCoversMessages` check).
 */

/** Every message code maps to the exact payload the translated string interpolates. */
export interface MessagePayloads {
  // --- Import lifecycle & results -------------------------------------------
  'import.queued': { filename: string };
  'import.processing': { filename: string };
  'import.ready': { label: string };
  'import.failed': { label: string };
  /** "{inserted} new, {duplicatesSkipped} duplicates skipped" + discovery counts. */
  'import.result': {
    rows: number;
    inserted: number;
    duplicatesSkipped: number;
    accountsDiscovered: number;
    tradesReconstructed: number;
  };
  'import.empty': Record<string, never>;

  // --- Market data ----------------------------------------------------------
  'marketData.fetching': { contractsDays: number };
  'marketData.ready': { files: number };
  'marketData.partial': { ready: number; failed: number; gaps: number };
  'marketData.unavailable': { contractSymbol: string; tradingDate: string };
  'marketData.noApiKey': Record<string, never>;
  /** A re-sync of missing chart data was queued for this many contract-days. */
  'marketData.synced': { days: number };

  // --- Symbols --------------------------------------------------------------
  'symbol.remapped': { rawSymbol: string; canonicalSymbol: string };

  // --- Data management ------------------------------------------------------
  'delete.import.done': { executionsRemoved: number; tradesRecomputed: number };
  'delete.import.allDone': { batchesRemoved: number; executionsRemoved: number };
  'delete.account.done': { account: string; executionsRemoved: number; tradesRemoved: number };
  'delete.account.allDone': { accountsRemoved: number; executionsRemoved: number; tradesRemoved: number };
  'delete.marketData.done': { contractSymbol: string; tradingDate: string };
  'delete.marketData.allDone': { filesRemoved: number };

  // --- Trade reconciliation -------------------------------------------------
  /** Drifted executions were re-keyed onto a stuck-open trade; `closed` says if it flattened. */
  'reconcile.rekeyed': { contractSymbol: string; mergedExecutions: number; closed: boolean };
  /** A synthetic offsetting fill was injected to flatten a stuck-open trade. */
  'reconcile.manualClosed': { contractSymbol: string; qty: number };
  /** Executions on/after a cutoff were permanently deleted and the account recomputed. */
  'reconcile.purged': { executionsRemoved: number; tradesRemoved: number };

  // --- Job / notifications --------------------------------------------------
  'job.completed': { type: string };
  'job.failed': { type: string };

  // --- Cockpit tilt alerts (one per deterministic rule) ---------------------
  /** Re-entered too soon after a losing close. */
  'cockpit.alert.revenge': { account: string; seconds: number };
  /** Opened a trade while the post-trade cooldown was still running. */
  'cockpit.alert.cooldownViolation': { account: string; seconds: number };
  /** Opened a trade inside the manually-started cooldown window ("seconds" = time that was left). */
  'cockpit.alert.manualCooldown': { account: string; seconds: number };
  /** Sized up sharply following a loss. */
  'cockpit.alert.sizeEscalation': { account: string; pct: number };
  /** Hit the consecutive-loss threshold. */
  'cockpit.alert.consecutiveLosses': { account: string; count: number };
  /** Realized loss nearing the account's daily stop. */
  'cockpit.alert.approachingStop': { account: string; pct: number };
  /** Realized loss hit the daily stop — the account is locked out for the session. */
  'cockpit.alert.dailyStop': { account: string };
  /** Exceeded the day plan's max-trades cap. */
  'cockpit.alert.overtrading': { account: string; count: number; max: number };
}

export type MessageCode = keyof MessagePayloads;

/**
 * The on-the-wire shape of anything the frontend translates: a code (a message or
 * error code — both live in the same locale bundle) plus interpolation data. Both
 * {@link AppMessage} and {@link ApiError} are structurally assignable to this, so
 * DTOs can carry either without the backend ever emitting prose.
 */
export interface TranslatableMessage {
  code: string;
  data: Record<string, unknown>;
}

/** A structured, translatable message produced by the backend. */
export interface AppMessage<K extends MessageCode = MessageCode> {
  code: K;
  data: MessagePayloads[K];
}

/** Constructor that keeps `code` and `data` type-aligned at call sites. */
export function appMessage<K extends MessageCode>(code: K, data: MessagePayloads[K]): AppMessage<K> {
  return { code, data };
}

/**
 * Error codes returned by the API in a structured error body. Like messages,
 * these are translated client-side; `data` carries interpolation values.
 */
export interface ErrorPayloads {
  'error.import.parseFailed': { line: number; reason: string };
  'error.import.missingColumn': { field: string; column: string };
  'error.import.noRows': Record<string, never>;
  'error.import.unmappedRequiredField': { field: string };
  'error.import.invalidTemplate': { reason: string };
  'error.notFound': { resource: string };
  'error.instrument.unknownSymbol': { symbol: string };
  'error.instrument.duplicate': { symbol: string };
  'error.instrument.inUse': { symbol: string };
  'error.tag.duplicate': { name: string };
  'error.playbook.duplicate': { name: string };
  'error.commissionProfile.duplicate': { name: string };
  'error.validation': { field: string };
  // --- AI analysis ----------------------------------------------------------
  /** No AI provider key is configured (the feature is off). */
  'error.ai.notConfigured': Record<string, never>;
  /** Provider rate-limited the request — retry shortly. */
  'error.ai.rateLimited': Record<string, never>;
  /** Any other provider-side failure; `reason` is a short, non-localized detail. */
  'error.ai.failed': { reason: string };
  // --- Voice-note transcription --------------------------------------------
  /** Local transcription is turned off (STT_ENABLED=false). */
  'error.transcription.disabled': Record<string, never>;
  /** The transcriber sidecar failed; `reason` is a short, non-localized detail. */
  'error.transcription.failed': { reason: string };
  /** Local text-to-speech is turned off (TTS_ENABLED=false). */
  'error.tts.disabled': Record<string, never>;
  /** The Kokoro-82M synthesizer sidecar failed; `reason` is a short, non-localized detail. */
  'error.tts.failed': { reason: string };
  // --- Trade reconciliation -------------------------------------------------
  /** Reconcile was requested for a trade that is not open (already flat). */
  'error.reconcile.notOpen': { tradeId: string };
  /** The executions to re-key are invalid: wrong account, or not a same-canonical drift. */
  'error.reconcile.invalidExecutions': Record<string, never>;
  // --- Decisions ------------------------------------------------------------
  /** Manual merge rejected: the trades don't share a canonical contract + direction. */
  'error.decisions.mergeIncompatible': Record<string, never>;
  'error.internal': Record<string, never>;
}

export type ErrorCode = keyof ErrorPayloads;

export interface ApiError<K extends ErrorCode = ErrorCode> {
  code: K;
  data: ErrorPayloads[K];
  /** HTTP status the API responded with — convenience for the client. */
  httpStatus: number;
}

export function apiError<K extends ErrorCode>(
  code: K,
  data: ErrorPayloads[K],
  httpStatus = 400,
): ApiError<K> {
  return { code, data, httpStatus };
}

/** All message codes, for exhaustive locale-coverage checks at build time. */
export const ALL_MESSAGE_CODES: readonly MessageCode[] = [
  'import.queued',
  'import.processing',
  'import.ready',
  'import.failed',
  'import.result',
  'import.empty',
  'marketData.fetching',
  'marketData.ready',
  'marketData.partial',
  'marketData.unavailable',
  'marketData.noApiKey',
  'marketData.synced',
  'symbol.remapped',
  'delete.import.done',
  'delete.import.allDone',
  'delete.account.done',
  'delete.account.allDone',
  'delete.marketData.done',
  'delete.marketData.allDone',
  'reconcile.rekeyed',
  'reconcile.manualClosed',
  'reconcile.purged',
  'job.completed',
  'job.failed',
  'cockpit.alert.revenge',
  'cockpit.alert.cooldownViolation',
  'cockpit.alert.manualCooldown',
  'cockpit.alert.sizeEscalation',
  'cockpit.alert.consecutiveLosses',
  'cockpit.alert.approachingStop',
  'cockpit.alert.dailyStop',
  'cockpit.alert.overtrading',
];

export const ALL_ERROR_CODES: readonly ErrorCode[] = [
  'error.import.parseFailed',
  'error.import.missingColumn',
  'error.import.noRows',
  'error.import.unmappedRequiredField',
  'error.import.invalidTemplate',
  'error.notFound',
  'error.instrument.unknownSymbol',
  'error.instrument.duplicate',
  'error.instrument.inUse',
  'error.tag.duplicate',
  'error.playbook.duplicate',
  'error.commissionProfile.duplicate',
  'error.validation',
  'error.ai.notConfigured',
  'error.ai.rateLimited',
  'error.ai.failed',
  'error.transcription.disabled',
  'error.transcription.failed',
  'error.tts.disabled',
  'error.tts.failed',
  'error.reconcile.notOpen',
  'error.reconcile.invalidExecutions',
  'error.internal',
];
