import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiModelOption,
  AiProvider,
  AiProviderStreamEvent,
} from './ai-provider.interface';
import { DEFAULT_MAX_TOKENS } from './ai-provider.interface';
import {
  collectCompletion,
  streamChatCompletions,
  type ChatCompletionsModel,
} from './openai-compat';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

/**
 * A curated set of top models across providers, reachable via OpenRouter. Slugs,
 * vision capability, and prices come from OpenRouter's /models catalog. Ordered
 * cheapest → most expensive (combined prompt+completion price) — the UI dropdown order.
 */
const OPENROUTER_MODELS: ChatCompletionsModel[] = [
  { id: 'z-ai/glm-5.3-flash', label: 'GLM-5.3 Flash', vision: true, price: [0.074, 0.24] },
  { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', vision: true, price: [0.034, 0.46] },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', vision: true, price: [0.1, 0.5] },
  { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash', vision: true, price: [0.825, 4.125] },
  { id: 'qwen/qwen4-max', label: 'Qwen4 Max', vision: true, price: [1.425, 4.275] },
  { id: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', vision: true, price: [1.5, 7.5] },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5', vision: true, price: [2.0, 10.0] },
  { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', vision: true, price: [2.0, 10.0] },
  { id: 'anthropic/claude-opus-5.5', label: 'Claude Opus 5.5', vision: true, price: [4.0, 20.0] },
  { id: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', vision: true, price: [8.0, 40.0] },
];

export const OPENROUTER_DEFAULT = 'google/gemini-4-hydrogen';

/**
 * OpenRouter implementation of {@link AiProvider} — one key, many models, via the
 * OpenAI-compatible streaming endpoint. Responses are streamed markdown (no
 * structured-output param, which varies by model). Screenshots are attached only
 * for vision-capable models. Cost is OpenRouter's reported value, else a catalog map.
 */
@Injectable()
export class OpenRouterProvider implements AiProvider {
  readonly name = 'openrouter';
  private readonly logger = new Logger(OpenRouterProvider.name);

  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return this.config.openRouterApiKey.trim().length > 0;
  }

  builtInDefaultModel(): string {
    return OPENROUTER_DEFAULT;
  }

  defaultModel(): string {
    const custom = this.config.aiModel.trim();
    return custom && custom.includes('/') ? custom : OPENROUTER_DEFAULT;
  }

  availableModels(): AiModelOption[] {
    // Preserve the price-sorted order (default is highlighted via the DTO, not position).
    const def = this.defaultModel();
    const list: ChatCompletionsModel[] = OPENROUTER_MODELS.some((m) => m.id === def)
      ? OPENROUTER_MODELS
      : [{ id: def, label: def, vision: false, price: [0, 0] }, ...OPENROUTER_MODELS];
    return list.map(({ id, label, vision }) => ({ id, label, vision }));
  }

  streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent> {
    const model = req.model ?? this.defaultModel();
    const entry = OPENROUTER_MODELS.find((m) => m.id === model);
    return streamChatCompletions(
      {
        label: 'OpenRouter',
        url: OPENROUTER_URL,
        apiKey: this.config.openRouterApiKey,
        extraHeaders: { 'X-Title': 'Trading Journal' },
        model,
        vision: entry?.vision ?? false,
        price: entry?.price,
        buildBody: (messages, tools) => ({
          model,
          max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          stream: true,
          usage: { include: true },
          // Reasoning models (gemini-3.5-flash, GLM, qwen-thinking…) otherwise stream
          // chain-of-thought in `delta.reasoning` with empty `content`; excluding it
          // makes them stream the answer as `content`.
          reasoning: { exclude: true },
          messages,
          ...(tools ? { tools } : {}),
        }),
        logger: this.logger,
      },
      req,
    );
  }

  complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    return collectCompletion(this.streamText(req), req.model ?? this.defaultModel());
  }
}
