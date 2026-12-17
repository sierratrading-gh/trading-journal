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

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

export const OPENAI_DEFAULT = 'gpt-6.2-sol';

/** Current OpenAI models the user may pick for an analysis (most capable first). */
const OPENAI_MODELS: ChatCompletionsModel[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra (peak reasoning)', vision: true, price: [8.0, 40.0] },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (recommended)', vision: true, price: [2.0, 10.0] },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (balanced)', vision: true, price: [1.0, 5.0] },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna (fastest)', vision: true, price: [0.1, 0.5] },
];

/**
 * Direct OpenAI implementation of {@link AiProvider} via the streaming Chat Completions
 * API. Uses `max_completion_tokens` (covering reasoning + visible output) and
 * `stream_options.include_usage` for token accounting.
 */
@Injectable()
export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';
  private readonly logger = new Logger(OpenAiProvider.name);

  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return this.config.openAiApiKey.trim().length > 0;
  }

  builtInDefaultModel(): string {
    return OPENAI_DEFAULT;
  }

  defaultModel(): string {
    const custom = this.config.aiModel.trim();
    return custom && !custom.includes('/') && !custom.startsWith('claude-') ? custom : OPENAI_DEFAULT;
  }

  availableModels(): AiModelOption[] {
    const def = this.defaultModel();
    const list: ChatCompletionsModel[] = OPENAI_MODELS.some((m) => m.id === def)
      ? OPENAI_MODELS
      : [{ id: def, label: def, vision: false, price: [0, 0] }, ...OPENAI_MODELS];
    return list.map(({ id, label, vision }) => ({ id, label, vision }));
  }

  streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent> {
    const model = req.model ?? this.defaultModel();
    const entry = OPENAI_MODELS.find((m) => m.id === model);
    return streamChatCompletions(
      {
        label: 'OpenAI',
        url: OPENAI_URL,
        apiKey: this.config.openAiApiKey,
        model,
        vision: entry?.vision ?? false,
        price: entry?.price,
        buildBody: (messages, tools) => ({
          model,
          max_completion_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          stream: true,
          stream_options: { include_usage: true },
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
