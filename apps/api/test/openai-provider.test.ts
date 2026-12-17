import 'reflect-metadata';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenAiProvider } from '../src/ai/providers/openai.provider';
import type { AppConfigService } from '../src/config/app-config.service';
import type { AiProviderStreamEvent } from '../src/ai/providers/ai-provider.interface';

function sseResponse(body: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(body));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const config = { openAiApiKey: 'sk-test-openai', aiModel: '' } as unknown as AppConfigService;

afterEach(() => vi.restoreAllMocks());

describe('OpenAiProvider', () => {
  it('sends OpenAI Chat Completions payload with max_completion_tokens and stream_options', async () => {
    const sse =
      'data: {"model":"gpt-6.2-sol","choices":[{"delta":{"content":"Hi there"}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":500}}\n\n' +
      'data: [DONE]\n\n';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(sse));
    const provider = new OpenAiProvider(config);

    const result = await provider.complete({
      system: 'sys',
      messages: [{ role: 'user', content: 'hello' }],
      maxTokens: 4096,
      images: [{ mediaType: 'image/png', dataBase64: 'AAAA' }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-openai');
    expect(headers['X-Title']).toBeUndefined();

    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.model).toBe('gpt-6.2-sol');
    expect(body.max_completion_tokens).toBe(4096);
    expect(body.max_tokens).toBeUndefined();
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.usage).toBeUndefined();
    expect(body.reasoning).toBeUndefined();
    // Image attached for vision-capable gpt-6.2-sol
    expect(body.messages[1].content).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ]);

    expect(result.text).toBe('Hi there');
    expect(result.model).toBe('gpt-6.2-sol');
    expect(result.usage.inputTokens).toBe(1000);
    expect(result.usage.outputTokens).toBe(500);
    // gpt-6.2-sol is $2/1M input, $10/1M output
    expect(result.usage.costUsd).toBeCloseTo(0.002 + 0.005, 8);
  });

  it('accumulates streamed tool calls, executes them, and streams final answer', async () => {
    const round1 =
      'data: {"model":"gpt-6.2-sol","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"list_accounts","arguments":"{}"}}]}}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n' +
      'data: [DONE]\n\n';
    const round2 =
      'data: {"model":"gpt-6.2-sol","choices":[{"delta":{"content":"You have 1 account."},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":25,"completion_tokens":6}}\n\n' +
      'data: [DONE]\n\n';

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(sseResponse(round1))
      .mockResolvedValueOnce(sseResponse(round2));

    const executeTool = vi.fn().mockResolvedValue([{ name: 'Main' }]);
    const provider = new OpenAiProvider(config);

    const events: AiProviderStreamEvent[] = [];
    for await (const ev of provider.streamText({
      system: 'sys',
      messages: [{ role: 'user', content: 'accounts?' }],
      tools: [{ name: 'list_accounts', description: 'list', parameters: { type: 'object' } }],
      executeTool,
    })) {
      events.push(ev);
    }

    expect(executeTool).toHaveBeenCalledWith('list_accounts', {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const done = events.find((e) => e.type === 'done') as Extract<AiProviderStreamEvent, { type: 'done' }>;
    expect(done.usage.inputTokens).toBe(35);
    expect(done.usage.outputTokens).toBe(10);
  });
});
