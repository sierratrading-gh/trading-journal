import { Injectable } from '@nestjs/common';
import type { AiProviderId } from '@trading-journal/shared';
import { AppConfigService } from '../../config/app-config.service';
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiModelOption,
  AiProvider,
  AiProviderStreamEvent,
} from './ai-provider.interface';
import { AnthropicProvider } from './anthropic.provider';
import { LocalOpenAiProvider } from './local.provider';
import { OpenAiProvider } from './openai.provider';
import { OpenRouterProvider } from './openrouter.provider';

/**
 * Dynamic {@link AiProvider} router that resolves the active provider (`openrouter`,
 * `anthropic`, or `openai`) from {@link AppConfigService} on every call. Allows switching
 * AI provider, API keys, or default models in Settings → AI without restarting the server.
 */
@Injectable()
export class AiProviderRouter implements AiProvider {
  constructor(
    private readonly config: AppConfigService,
    private readonly anthropic: AnthropicProvider,
    private readonly openrouter: OpenRouterProvider,
    private readonly openai: OpenAiProvider,
    private readonly local: LocalOpenAiProvider,
  ) {}

  private get active(): AiProvider {
    if (this.config.aiProvider === 'anthropic') return this.anthropic;
    if (this.config.aiProvider === 'openai') return this.openai;
    if (this.config.aiProvider === 'local') return this.local;
    return this.openrouter;
  }

  get name(): string {
    return this.active.name;
  }

  isConfigured(): boolean {
    return this.active.isConfigured();
  }

  defaultModel(): string {
    return this.active.defaultModel();
  }

  availableModels(): AiModelOption[] {
    return this.active.availableModels();
  }

  /** Known model catalogs per provider so Settings → AI can render pickers for all. */
  catalog(): Record<AiProviderId, { defaultModel: string; models: AiModelOption[] }> {
    return {
      openrouter: {
        defaultModel: this.openrouter.builtInDefaultModel(),
        models: this.openrouter.availableModels(),
      },
      anthropic: {
        defaultModel: this.anthropic.builtInDefaultModel(),
        models: this.anthropic.availableModels(),
      },
      openai: {
        defaultModel: this.openai.builtInDefaultModel(),
        models: this.openai.availableModels(),
      },
      local: {
        defaultModel: this.local.builtInDefaultModel(),
        models: this.local.availableModels(),
      },
    };
  }

  streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent> {
    return this.active.streamText(req);
  }

  complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    return this.active.complete(req);
  }
}
