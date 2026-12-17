import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { AppConfigService } from '../../config/app-config.service';
import { AppException } from '../../common/app-error';
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiModelOption,
  AiProvider,
  AiProviderStreamEvent,
} from './ai-provider.interface';
import { DEFAULT_MAX_TOKENS } from './ai-provider.interface';

type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
const IMAGE_MEDIA_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export const ANTHROPIC_DEFAULT = 'claude-opus-5-5';

/** Current Claude models the user may pick for an analysis (most capable first). */
const CLAUDE_MODELS: AiModelOption[] = [
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (peak reasoning)', vision: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (recommended)', vision: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (balanced)', vision: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest)', vision: true },
];

/**
 * Adaptive thinking + `output_config.effort: 'high'` for Fable/Opus/Sonnet 4.6+ & 5.x.
 * Haiku 5.5 uses its own fast default (`medium`) when omitted; Haiku 4.5 rejects them.
 */
const SUPPORTS_THINKING_EFFORT = /^claude-(fable-5|opus-(4-(6|7|8)|5)|sonnet-(4-6|5))/;

/** USD per 1M tokens [input, output], for cost estimation. */
const CLAUDE_PRICES: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-fable-5-1': [10, 50],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-opus-4-8': [5, 25],
  'claude-opus-4-7': [5, 25],
  'claude-opus-4-6': [5, 25],
  'claude-sonnet-4-6': [3, 15],
  'claude-haiku-4-5': [1, 5],
};

function estimateCost(model: string, inTok: number, outTok: number): number | null {
  const p = CLAUDE_PRICES[model];
  if (!p) return null;
  return (inTok / 1e6) * p[0] + (outTok / 1e6) * p[1];
}

/**
 * Claude (Anthropic) implementation of {@link AiProvider}. Streams markdown via the
 * Messages API with adaptive thinking + high effort on supporting models; chart
 * screenshots are sent as base64 image blocks on the latest user turn.
 */
@Injectable()
export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  private readonly logger = new Logger(AnthropicProvider.name);

  constructor(private readonly config: AppConfigService) {}

  isConfigured(): boolean {
    return this.config.anthropicApiKey.trim().length > 0;
  }

  builtInDefaultModel(): string {
    return ANTHROPIC_DEFAULT;
  }

  defaultModel(): string {
    const custom = this.config.aiModel.trim();
    return custom && custom.startsWith('claude-') ? custom : ANTHROPIC_DEFAULT;
  }

  availableModels(): AiModelOption[] {
    const def = this.defaultModel();
    const known = CLAUDE_MODELS.find((m) => m.id === def);
    const rest = CLAUDE_MODELS.filter((m) => m.id !== def);
    const first = known ?? { id: def, label: def, vision: true };
    return [first, ...rest];
  }

  async *streamText(req: AiCompletionRequest): AsyncIterable<AiProviderStreamEvent> {
    const client = new Anthropic({ apiKey: this.config.anthropicApiKey });
    const model = req.model ?? this.defaultModel();
    const messages = this.buildMessages(req);
    const tools: Anthropic.Tool[] | undefined = req.tools?.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema,
    }));
    const maxRounds = tools?.length ? (req.maxToolRounds ?? 5) : 1;

    let resolvedModel = model;
    let inTok = 0;
    let outTok = 0;

    try {
      for (let round = 0; round < maxRounds; round++) {
        const params: Anthropic.MessageStreamParams = {
          model,
          max_tokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
          system: req.system,
          messages,
        };
        if (SUPPORTS_THINKING_EFFORT.test(model)) {
          params.thinking = { type: 'adaptive' };
          params.output_config = { effort: 'high' };
        }
        if (tools?.length) params.tools = tools;

        const stream = client.messages.stream(params);
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'delta', text: event.delta.text };
          }
        }
        const final = await stream.finalMessage();
        resolvedModel = final.model;
        inTok += final.usage.input_tokens;
        outTok += final.usage.output_tokens;

        // Resolve any tool calls server-side, then loop for the model's next turn.
        if (final.stop_reason === 'tool_use' && tools?.length && req.executeTool) {
          messages.push({ role: 'assistant', content: final.content });
          const results: Anthropic.ContentBlockParam[] = [];
          for (const block of final.content) {
            if (block.type === 'tool_use') {
              const out = await this.runTool(req.executeTool, block.name, block.input);
              results.push({ type: 'tool_result', tool_use_id: block.id, content: out });
            }
          }
          messages.push({ role: 'user', content: results });
          continue;
        }
        break; // end_turn (or no tools)
      }
      yield {
        type: 'done',
        model: resolvedModel,
        usage: { inputTokens: inTok, outputTokens: outTok, costUsd: estimateCost(resolvedModel, inTok, outTok) },
      };
    } catch (err) {
      throw this.toAppException(err);
    }
  }

  /** Run one tool call, returning a JSON string (errors are returned, not thrown). */
  private async runTool(exec: NonNullable<AiCompletionRequest['executeTool']>, name: string, input: unknown): Promise<string> {
    try {
      const result = await exec(name, (input ?? {}) as Record<string, unknown>);
      return JSON.stringify(result);
    } catch (e) {
      return JSON.stringify({ error: e instanceof Error ? e.message : 'tool failed' });
    }
  }

  async complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    let text = '';
    let model = req.model ?? this.defaultModel();
    let usage = { inputTokens: 0, outputTokens: 0, costUsd: null as number | null };
    for await (const ev of this.streamText(req)) {
      if (ev.type === 'delta') text += ev.text;
      else {
        model = ev.model;
        usage = ev.usage;
      }
    }
    return { text, model, usage };
  }

  /** Map AiChatMessages to Anthropic messages; attach images to the latest user turn. */
  private buildMessages(req: AiCompletionRequest): Anthropic.MessageParam[] {
    const imgs = (req.images ?? []).filter((i) => IMAGE_MEDIA_TYPES.includes(i.mediaType));
    let lastUser = -1;
    req.messages.forEach((m, i) => {
      if (m.role === 'user') lastUser = i;
    });
    return req.messages.map((m, i) => {
      if (m.role === 'user' && i === lastUser && imgs.length) {
        const content: Anthropic.ContentBlockParam[] = [
          ...imgs.map(
            (img): Anthropic.ContentBlockParam => ({
              type: 'image',
              source: { type: 'base64', media_type: img.mediaType as ImageMediaType, data: img.dataBase64 },
            }),
          ),
          { type: 'text', text: m.content },
        ];
        return { role: 'user', content };
      }
      return { role: m.role, content: m.content };
    });
  }

  private toAppException(err: unknown): AppException {
    const status = typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : undefined;
    if (status === 429 || err instanceof Anthropic.RateLimitError) {
      return AppException.of('error.ai.rateLimited', {}, 429);
    }
    if (
      status === 401 ||
      status === 403 ||
      err instanceof Anthropic.AuthenticationError ||
      err instanceof Anthropic.PermissionDeniedError
    ) {
      return AppException.of('error.ai.failed', { reason: 'auth' }, 502);
    }
    this.logger.error(`Anthropic request failed: ${err instanceof Error ? err.message : String(err)}`);
    return AppException.of('error.ai.failed', { reason: status ? `api_${status}` : 'error' }, 502);
  }
}
