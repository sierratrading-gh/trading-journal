import 'reflect-metadata';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenRouterProvider } from '../src/ai/providers/openrouter.provider';
import type { AppConfigService } from '../src/config/app-config.service';
import type { AiProviderStreamEvent } from '../src/ai/providers/ai-provider.interface';

/** A Response whose body streams the given SSE text (single chunk; the parser buffers). */
function sseResponse(body: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(body));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const config = { openRouterApiKey: 'test-key', aiModel: '' } as unknown as AppConfigService;

afterEach(() => vi.restoreAllMocks());

describe('OpenRouterProvider tool-use loop', () => {
  it('accumulates a streamed tool call, executes it, then streams the final answer', async () => {
    // Round 1: model streams a tool call (arguments split across deltas) + usage.
    const round1 =
      'data: {"model":"x-ai/grok-4.3","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_analytics_breakdown","arguments":"{\\"dimension\\":"}}]}}]}\n\n' +
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"symbol\\"}"}}]}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"cost":0.0001}}\n\n' +
      'data: [DONE]\n\n';
    // Round 2: model streams the final answer + usage.
    const round2 =
      'data: {"model":"x-ai/grok-4.3","choices":[{"delta":{"content":"NQ is best at "}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"$3,680."},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":8,"cost":0.0002}}\n\n' +
      'data: [DONE]\n\n';

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(sseResponse(round1))
      .mockResolvedValueOnce(sseResponse(round2));

    const executeTool = vi.fn().mockResolvedValue({ top: { label: 'NQ', netPnl: 3680 } });
    const provider = new OpenRouterProvider(config);

    const events: AiProviderStreamEvent[] = [];
    for await (const ev of provider.streamText({
      system: 'sys',
      messages: [{ role: 'user', content: 'best symbol?' }],
      model: 'x-ai/grok-4.3',
      tools: [{ name: 'get_analytics_breakdown', description: 'd', parameters: { type: 'object' } }],
      executeTool,
    })) {
      events.push(ev);
    }

    // The tool was called once, with arguments reassembled from the split deltas.
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledWith('get_analytics_breakdown', { dimension: 'symbol' });

    // Two model rounds (tool call, then answer).
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Round 2's request carried the assistant tool_calls turn + the tool result.
    const body2 = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string);
    const roles = body2.messages.map((m: { role: string }) => m.role);
    expect(roles).toContain('assistant');
    expect(roles).toContain('tool');
    const toolMsg = body2.messages.find((m: { role: string }) => m.role === 'tool');
    expect(String(toolMsg.content)).toContain('3680');

    // Final answer is the concatenated content deltas; usage sums across both rounds.
    const text = events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('');
    expect(text).toBe('NQ is best at $3,680.');
    const done = events.find((e) => e.type === 'done');
    expect(done).toBeDefined();
    const usage = (done as { usage: { inputTokens: number; outputTokens: number; costUsd: number | null } }).usage;
    expect(usage.inputTokens).toBe(30);
    expect(usage.outputTokens).toBe(13);
    expect(usage.costUsd).toBeCloseTo(0.0003, 6);
  });

  it('streams a plain answer with no tools (single round)', async () => {
    const body =
      'data: {"model":"meta-llama/llama-4-scout","choices":[{"delta":{"content":"hello"}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"cost":0.000001}}\n\n' +
      'data: [DONE]\n\n';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(body));
    const provider = new OpenRouterProvider(config);

    const out: string[] = [];
    for await (const ev of provider.streamText({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      model: 'meta-llama/llama-4-scout',
    })) {
      if (ev.type === 'delta') out.push(ev.text);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(out.join('')).toBe('hello');
  });
});
