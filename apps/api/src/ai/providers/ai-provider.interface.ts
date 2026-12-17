/**
 * Provider-agnostic AI connector contract. Every response is streamed markdown text
 * (analysis + chat share this), so there is no structured-output path. Claude and
 * OpenRouter implement it; selection happens in the module via {@link AI_PROVIDER}.
 */

/** A base64-encoded image (chart screenshot) sent alongside the text context. */
export interface AiImage {
  /** A provider-accepted image MIME type (png/jpeg/webp/gif). */
  mediaType: string;
  dataBase64: string;
}

/** One conversational turn fed to the model. */
export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A tool the model may call (JSON-schema params; both providers accept this shape). */
export interface AiToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Executes a tool call server-side and returns a JSON-serializable result. */
export type AiToolExecutor = (name: string, args: Record<string, unknown>) => Promise<unknown>;

/**
 * Default output token cap for every provider call.
 *
 * On both APIs this budget covers a reasoning model's THINKING tokens as well as the prose
 * it finally emits — so a cap sized for the answer alone silently breaks those models: they
 * spend the whole allowance thinking, hit the ceiling, and return an empty completion. That
 * is what produced blank saved analyses (`tokensOut` pinned exactly at the old 8000 cap with
 * no content). Observed: a ~95-word pre-market briefing cost ~7.5k output tokens, essentially
 * all of it reasoning. The cap is a ceiling, not a spend — billing is on tokens actually
 * used — so it is set well clear of what any prompt here should need.
 */
export const DEFAULT_MAX_TOKENS = 32000;

export interface AiCompletionRequest {
  /** System prompt — role, grounding rules, and any curated context. */
  system: string;
  /** Conversation turns. For a one-shot analysis this is a single user message. */
  messages: AiChatMessage[];
  /** Optional images (chart screenshots) attached to the latest user turn. */
  images?: AiImage[];
  /** Output token cap; defaults to {@link DEFAULT_MAX_TOKENS}. */
  maxTokens?: number;
  /** Asks the model to answer in this locale (its prose is user-facing). */
  locale?: string;
  /** Model id to use; falls back to the provider's default when omitted. */
  model?: string;
  /** Tools the model may call. When set, the provider runs a tool-use loop. */
  tools?: AiToolDef[];
  /** Server-side tool executor (required when `tools` is set). */
  executeTool?: AiToolExecutor;
  /** Max tool-call rounds before forcing a final answer (default 5). */
  maxToolRounds?: number;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  /** Estimated (or provider-reported) USD cost; null when unknown. */
  costUsd: number | null;
}

/** Streaming output: text deltas followed by a single terminal `done`. */
export type AiProviderStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; model: string; usage: AiUsage };

export interface AiCompletionResult {
  text: string;
  model: string;
  usage: AiUsage;
}

/** One selectable model exposed by a provider (id, display label, and vision support). */
export interface AiModelOption {
  id: string;
  label: string;
  /** Whether this model accepts chart screenshots (image input). */
  vision: boolean;
}

export interface AiProvider {
  /** Stable provider id stored on the analysis (e.g. 'anthropic'). */
  readonly name: string;
  /** Whether this provider has the config it needs to run. */
  isConfigured(): boolean;
  /** Models the user may pick from (display order = UI order). */
  availableModels(): AiModelOption[];
  /** The default model id (used when no override is requested). */
  defaultModel(): string;
  /** Stream a completion as markdown text deltas + a terminal usage event. */
  streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent>;
  /** Convenience: run {@link streamText} to completion and return the full text. */
  complete(req: AiCompletionRequest): Promise<AiCompletionResult>;
  /** Optional per-provider model catalog (implemented by {@link AiProviderRouter}). */
  catalog?(): Record<string, { defaultModel: string; models: AiModelOption[] }>;
}

/** DI token for the active {@link AiProvider} (resolved from config in the module). */
export const AI_PROVIDER = Symbol('AI_PROVIDER');
