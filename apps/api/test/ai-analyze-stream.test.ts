import { describe, expect, it, vi } from 'vitest';
import { AiService } from '../src/ai/ai.service';
import { OpenRouterProvider } from '../src/ai/providers/openrouter.provider';
import { AnthropicProvider, ANTHROPIC_DEFAULT } from '../src/ai/providers/anthropic.provider';
import { OpenAiProvider, OPENAI_DEFAULT } from '../src/ai/providers/openai.provider';
import type { AiProvider, AiStreamChunk } from '../src/ai/providers/ai-provider.interface';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { SettingsService } from '../src/settings/settings.service';
import type { AppConfigService } from '../src/config/app-config.service';
import type { AiContextService } from '../src/ai/context/ai-context.service';
import type { AiToolsService } from '../src/ai/tools/ai-tools.service';
import type { TagsService } from '../src/tags/tags.service';
import type { PlaybooksService } from '../src/playbooks/playbooks.service';
import type { TradesService } from '../src/trades/trades.service';
import type { AiScopeType, AiStreamEvent } from '@trading-journal/shared';

/**
 * `analyzeStream` guard rails: an empty completion must never be persisted (it would be
 * cached under its inputHash and served as that day's analysis all day), and the pre-market
 * briefing must be able to pin a stronger model than the everyday default.
 */

const MODELS = [
  { id: 'cheap/model', label: 'Cheap', vision: false },
  { id: 'strong/model', label: 'Strong', vision: false },
];

function makeService(opts: { chunks: string[]; preflightModel?: string }) {
  const create = vi.fn(async () => ({ id: 'row_1', model: 'cheap/model' }));
  const seenModels: string[] = [];

  const provider = {
    name: 'openrouter',
    isConfigured: () => true,
    availableModels: () => MODELS,
    defaultModel: () => 'cheap/model',
    async *streamText({ model }: { model: string }): AsyncIterable<AiStreamChunk> {
      seenModels.push(model);
      for (const text of opts.chunks) yield { type: 'delta', text };
      yield { type: 'done', model, usage: { inputTokens: 100, outputTokens: 8000, costUsd: null } };
    },
  } as unknown as AiProvider;

  const prisma = {
    aiAnalysis: { findFirst: vi.fn(async () => null), create },
  } as unknown as PrismaService;
  const settings = {
    get: async () => ({ locale: 'en', displayTimezone: 'America/New_York' }),
  } as unknown as SettingsService;
  const config = {
    aiModelPreflight: opts.preflightModel ?? '',
    exchangeTimezone: 'America/New_York',
  } as unknown as AppConfigService;
  const context = {
    build: async () => ({ scopeKey: '2026-09-04', text: 'FACTS', images: [] }),
  } as unknown as AiContextService;

  const service = new AiService(
    provider,
    prisma,
    settings,
    config,
    context,
    {} as AiToolsService,
    {} as TagsService,
    {} as PlaybooksService,
    {} as TradesService,
  );
  return { service, create, seenModels };
}

const drain = async (service: AiService, scope: AiScopeType, model?: string): Promise<AiStreamEvent[]> => {
  const out: AiStreamEvent[] = [];
  for await (const ev of service.analyzeStream({ scopeType: scope, scopeKey: '2026-09-04', accountIds: [], model }))
    out.push(ev);
  return out;
};

describe('AiService.analyzeStream — empty completions', () => {
  it('fails instead of caching a blank analysis', async () => {
    // A reasoning model that spends its whole budget thinking finishes "successfully"
    // having emitted nothing. Persisting that would serve an empty briefing all day.
    const { service, create } = makeService({ chunks: ['   ', '\n'] });
    const events = await drain(service, 'preflight');
    expect(create).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ type: 'error', code: 'error.ai.failed', data: {} });
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('persists a normal completion', async () => {
    const { service, create } = makeService({ chunks: ['a real briefing'] });
    const events = await drain(service, 'preflight');
    expect(create).toHaveBeenCalledOnce();
    expect(events.at(-1)?.type).toBe('done');
  });
});

describe('AiService.analyzeStream — the preflight model pin', () => {
  it('uses the pinned model for the briefing', async () => {
    const { service, seenModels } = makeService({ chunks: ['ok'], preflightModel: 'strong/model' });
    await drain(service, 'preflight');
    expect(seenModels).toEqual(['strong/model']);
  });

  it('leaves every other scope on the requested model', async () => {
    const { service, seenModels } = makeService({ chunks: ['ok'], preflightModel: 'strong/model' });
    await drain(service, 'day', 'cheap/model');
    expect(seenModels).toEqual(['cheap/model']);
  });

  it('ignores a pin the provider does not offer', async () => {
    const { service, seenModels } = makeService({ chunks: ['ok'], preflightModel: 'retired/model' });
    await drain(service, 'preflight');
    expect(seenModels).toEqual(['cheap/model']);
  });
});

describe('AI provider model vision metadata', () => {
  it('exposes vision: true for curated OpenRouter models and vision: false for custom slugs', () => {
    const curated = new OpenRouterProvider({ aiModel: '', openRouterApiKey: 'k' } as AppConfigService);
    const curatedModels = curated.availableModels();
    expect(curatedModels.length).toBeGreaterThan(0);
    expect(curatedModels.every((m) => typeof m.vision === 'boolean')).toBe(true);
    expect(curatedModels.every((m) => m.vision)).toBe(true);

    const custom = new OpenRouterProvider({ aiModel: 'vendor/text-only-custom', openRouterApiKey: 'k' } as AppConfigService);
    const customEntry = custom.availableModels().find((m) => m.id === 'vendor/text-only-custom');
    expect(customEntry).toEqual({ id: 'vendor/text-only-custom', label: 'vendor/text-only-custom', vision: false });
  });

  it('exposes vision: true for Anthropic models and ignores OpenAI model overrides', () => {
    const anthropic = new AnthropicProvider({ aiModel: '', anthropicApiKey: 'k' } as AppConfigService);
    const models = anthropic.availableModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.vision === true)).toBe(true);

    const withOpenAi = new AnthropicProvider({ aiModel: 'gpt-6.2-sol', anthropicApiKey: 'k' } as AppConfigService);
    expect(withOpenAi.defaultModel()).toBe(ANTHROPIC_DEFAULT);
  });

  it('exposes vision: true for curated OpenAI models and ignores cross-provider overrides', () => {
    const openai = new OpenAiProvider({ aiModel: '', openAiApiKey: 'k' } as AppConfigService);
    const models = openai.availableModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.vision === true)).toBe(true);

    const withClaude = new OpenAiProvider({ aiModel: 'claude-opus-5-5', openAiApiKey: 'k' } as AppConfigService);
    expect(withClaude.defaultModel()).toBe(OPENAI_DEFAULT);

    const withOpenRouter = new OpenAiProvider({ aiModel: 'openai/gpt-6.2-sol', openAiApiKey: 'k' } as AppConfigService);
    expect(withOpenRouter.defaultModel()).toBe(OPENAI_DEFAULT);

    const withCustomOpenAi = new OpenAiProvider({ aiModel: 'gpt-6.3-astra', openAiApiKey: 'k' } as AppConfigService);
    expect(withCustomOpenAi.defaultModel()).toBe('gpt-6.3-astra');
  });
});
