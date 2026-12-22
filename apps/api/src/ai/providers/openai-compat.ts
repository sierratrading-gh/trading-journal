import type { Logger } from '@nestjs/common';
import { AppException } from '../../common/app-error';
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiModelOption,
  AiProviderStreamEvent,
  AiUsage,
} from './ai-provider.interface';

/** Curated model entry with vision capability and fallback [input, output] USD per 1M tokens. */
export interface ChatCompletionsModel extends AiModelOption {
  vision: boolean;
  price: [number, number];
}

/** Loosely-typed OpenAI-format message (system/user/assistant/tool); JSON-serialized as-is. */
export type ChatCompletionsMessage = Record<string, unknown>;

interface ToolCallDelta {
  index: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface StreamChunk {
  model?: string;
  choices?: Array<{
    delta?: { content?: string; reasoning?: string; tool_calls?: ToolCallDelta[] };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}

interface RoundResult {
  toolCalls: Array<{ id: string; name: string; args: string }>;
  finishReason: string | null;
  model: string;
  hadContent: boolean;
  reasoning: string;
}

export interface ChatCompletionsStreamOptions {
  /** Human-readable provider label for error logs (e.g. "OpenAI", "OpenRouter"). */
  label: string;
  url: string;
  apiKey: string;
  extraHeaders?: Record<string, string>;
  model: string;
  vision: boolean;
  /** Optional fallback [input, output] USD per 1M tokens when the API does not report cost. */
  price?: [number, number];
  /** Build provider-specific fields merged into the POST body alongside `messages` and `tools`. */
  buildBody: (messages: ChatCompletionsMessage[], tools: unknown[] | undefined) => Record<string, unknown>;
  logger: Logger;
}

/**
 * Stream a markdown completion from an OpenAI-compatible `/v1/chat/completions` SSE endpoint,
 * attaching base64 screenshots when `vision` is true and running a server-side tool-use loop.
 */
export async function* streamChatCompletions(
  opts: ChatCompletionsStreamOptions,
  req: AiCompletionRequest,
): AsyncIterable<AiProviderStreamEvent> {
  const imgs = opts.vision ? (req.images ?? []) : [];

  let lastUser = -1;
  req.messages.forEach((m, i) => {
    if (m.role === 'user') lastUser = i;
  });
  const messages: ChatCompletionsMessage[] = [
    { role: 'system', content: req.system },
    ...req.messages.map((m, i): ChatCompletionsMessage => {
      if (m.role === 'user' && i === lastUser && imgs.length) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            ...imgs.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` },
            })),
          ],
        };
      }
      return { role: m.role, content: m.content };
    }),
  ];

  const tools = req.tools?.length
    ? req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }))
    : undefined;
  const maxRounds = tools ? (req.maxToolRounds ?? 5) : 1;

  const usage: AiUsage = { inputTokens: 0, outputTokens: 0, costUsd: null };
  let resolvedModel = opts.model;
  let anyContent = false;
  let lastReasoning = '';

  for (let round = 0; round < maxRounds; round++) {
    const body = opts.buildBody(messages, tools);

    let res: Response;
    try {
      res = await fetch(opts.url, {
        method: 'POST',
        headers: {
          ...(opts.apiKey.trim() ? { Authorization: `Bearer ${opts.apiKey.trim()}` } : {}),
          'Content-Type': 'application/json',
          ...opts.extraHeaders,
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      opts.logger.error(`${opts.label} request failed: ${err instanceof Error ? err.message : String(err)}`);
      throw AppException.of('error.ai.failed', { reason: 'network' }, 502);
    }
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      throw toAppException(opts.logger, opts.label, res.status, detail);
    }

    const r = yield* readRound(res, usage);
    resolvedModel = r.model || resolvedModel;
    if (r.hadContent) anyContent = true;
    lastReasoning = r.reasoning;

    // Resolve tool calls server-side, append assistant + tool messages, loop.
    if (r.finishReason === 'tool_calls' && r.toolCalls.length && tools && req.executeTool) {
      messages.push({
        role: 'assistant',
        content: '',
        tool_calls: r.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.args || '{}' },
        })),
      });
      for (const tc of r.toolCalls) {
        const out = await runTool(req.executeTool, tc.name, tc.args);
        messages.push({ role: 'tool', tool_call_id: tc.id, content: out });
      }
      continue;
    }
    break;
  }

  // Safety net: a reasoning model that emitted no content at all — surface its reasoning.
  if (!anyContent && lastReasoning) yield { type: 'delta', text: lastReasoning };

  if (usage.costUsd === null && opts.price) {
    usage.costUsd = (usage.inputTokens / 1e6) * opts.price[0] + (usage.outputTokens / 1e6) * opts.price[1];
  }
  yield { type: 'done', model: resolvedModel, usage };
}

/** Collect a {@link AiProviderStreamEvent} stream into a single {@link AiCompletionResult}. */
export async function collectCompletion(
  stream: AsyncIterable<AiProviderStreamEvent>,
  fallbackModel: string,
): Promise<AiCompletionResult> {
  let text = '';
  let model = fallbackModel;
  let usage: AiUsage = { inputTokens: 0, outputTokens: 0, costUsd: null };
  for await (const ev of stream) {
    if (ev.type === 'delta') text += ev.text;
    else {
      model = ev.model;
      usage = ev.usage;
    }
  }
  return { text, model, usage };
}

async function* readRound(res: Response, usage: AiUsage): AsyncGenerator<AiProviderStreamEvent, RoundResult, void> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  const result: RoundResult = { toolCalls: [], finishReason: null, model: '', hadContent: false, reasoning: '' };

  function* handle(line: string): Generator<AiProviderStreamEvent> {
    const t = line.trim();
    if (!t.startsWith('data:')) return;
    const payload = t.slice(5).trim();
    if (payload === '[DONE]') return;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(payload) as StreamChunk;
    } catch {
      return;
    }
    if (chunk.model) result.model = chunk.model;
    const choice = chunk.choices?.[0];
    const d = choice?.delta;
    if (d?.content) {
      result.hadContent = true;
      yield { type: 'delta', text: d.content };
    } else if (d?.reasoning) {
      result.reasoning += d.reasoning;
    }
    for (const tc of d?.tool_calls ?? []) {
      const cur = toolAcc.get(tc.index) ?? { id: '', name: '', args: '' };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name = tc.function.name;
      if (tc.function?.arguments) cur.args += tc.function.arguments;
      toolAcc.set(tc.index, cur);
    }
    if (choice?.finish_reason) result.finishReason = choice.finish_reason;
    if (chunk.usage) {
      usage.inputTokens += chunk.usage.prompt_tokens ?? 0;
      usage.outputTokens += chunk.usage.completion_tokens ?? 0;
      if (typeof chunk.usage.cost === 'number') usage.costUsd = (usage.costUsd ?? 0) + chunk.usage.cost;
    }
  }

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) yield* handle(line);
  }
  buffer += decoder.decode();
  for (const line of buffer.split('\n')) yield* handle(line);

  result.toolCalls = [...toolAcc.values()].filter((tc) => tc.name);
  return result;
}

async function runTool(
  exec: NonNullable<AiCompletionRequest['executeTool']>,
  name: string,
  args: string,
): Promise<string> {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = args ? (JSON.parse(args) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  try {
    return JSON.stringify(await exec(name, parsed));
  } catch (e) {
    return JSON.stringify({ error: e instanceof Error ? e.message : 'tool failed' });
  }
}

function toAppException(logger: Logger, label: string, status: number, detail: string): AppException {
  if (status === 429) return AppException.of('error.ai.rateLimited', {}, 429);
  if (status === 401 || status === 403) return AppException.of('error.ai.failed', { reason: 'auth' }, 502);
  logger.error(`${label} HTTP ${status}: ${detail.slice(0, 300)}`);
  return AppException.of('error.ai.failed', { reason: `api_${status}` }, 502);
}
