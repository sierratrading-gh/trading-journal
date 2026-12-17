import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, type AiAnalysis } from '@prisma/client';
import {
  tradingDateInTz,
  type AiAnalysisDto,
  type AiAnalysisSectionDto,
  type AiAnalyzeRequest,
  type AiChatRequest,
  type AiConversationDto,
  type AiMessageDto,
  type AiModelsDto,
  type AiScopeType,
  type AiStreamEvent,
  type AiTagSuggestionDto,
  type AnalyticsQuery,
  type TagDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AppConfigService } from '../config/app-config.service';
import { AppException } from '../common/app-error';
import {
  AI_PROVIDER,
  type AiImage,
  type AiProvider,
  type AiToolExecutor,
  type AiUsage,
} from './providers/ai-provider.interface';
import { AiContextService, type BuiltContext } from './context/ai-context.service';
import { AiToolsService } from './tools/ai-tools.service';
import { TagsService } from '../tags/tags.service';
import { PlaybooksService } from '../playbooks/playbooks.service';
import { TradesService } from '../trades/trades.service';
import { systemPrompt, chatSystemPrompt, globalSystemPrompt, suggestTagsPrompt, type TzContext } from './prompts';

type AiMessageRow = {
  id: string;
  role: string;
  content: string;
  tokensIn: number | null;
  tokensOut: number | null;
  costUsd: Prisma.Decimal | null;
  createdAt: Date;
};
type AiConversationRow = {
  id: string;
  scopeType: string;
  scopeKey: string;
  provider: string;
  model: string;
  createdAt: Date;
  messages: AiMessageRow[];
};

function toMessageDto(m: AiMessageRow): AiMessageDto {
  return {
    id: m.id,
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content,
    tokensIn: m.tokensIn,
    tokensOut: m.tokensOut,
    costUsd: m.costUsd === null ? null : Number(m.costUsd),
    createdAt: m.createdAt.toISOString(),
  };
}

function toConversationDto(c: AiConversationRow): AiConversationDto {
  return {
    id: c.id,
    scopeType: c.scopeType as AiScopeType,
    scopeKey: c.scopeKey,
    provider: c.provider,
    model: c.model,
    createdAt: c.createdAt.toISOString(),
    messages: c.messages.map(toMessageDto),
  };
}

/** Shape the tag-suggestion model returns; every field defensively normalized. */
interface ParsedSuggestion {
  strategyTags: string[];
  emotionTags: string[];
  playbook: string | null;
  rationale: string | null;
}

/**
 * Parse the model's JSON suggestion, tolerating a ```json fence or surrounding prose by
 * extracting the outermost {...}. Any malformed/missing field degrades to empty — the caller
 * then simply suggests nothing, never throws on a bad model reply.
 */
function parseSuggestion(text: string): ParsedSuggestion {
  const empty: ParsedSuggestion = { strategyTags: [], emotionTags: [], playbook: null, rationale: null };
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return empty;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return empty;
  }
  const strArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    strategyTags: strArray(obj.strategyTags),
    emotionTags: strArray(obj.emotionTags),
    playbook: typeof obj.playbook === 'string' && obj.playbook.trim() ? obj.playbook : null,
    rationale: typeof obj.rationale === 'string' && obj.rationale.trim() ? obj.rationale.trim() : null,
  };
}

function toDto(row: AiAnalysis): AiAnalysisDto {
  return {
    id: row.id,
    scopeType: row.scopeType as AiScopeType,
    scopeKey: row.scopeKey,
    provider: row.provider,
    model: row.model,
    content: row.content ?? null,
    summary: row.summary ?? null,
    sections: (row.sections as unknown as AiAnalysisSectionDto[]) ?? [],
    topPriority: row.topPriority,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class AiService {
  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly config: AppConfigService,
    private readonly context: AiContextService,
    private readonly tools: AiToolsService,
    private readonly tags: TagsService,
    private readonly playbooks: PlaybooksService,
    private readonly trades: TradesService,
  ) {}

  /** Whether the active provider is usable (key present). */
  get configured(): boolean {
    return this.provider.isConfigured();
  }

  /** Timezone grounding for prompts: the trader's display zone + the exchange/session zone. */
  private tzContext(displayTimezone: string): TzContext {
    return { display: displayTimezone, exchange: this.config.exchangeTimezone };
  }

  /**
   * Propose tags + a setup for one trade (propose-and-confirm). The model classifies
   * the trade against the trader's OWN taxonomy and returns JSON; we map its picks back to real
   * tag/playbook rows (dropping anything it invented). Nothing is applied — the UI confirms.
   */
  async suggestTags(tradeId: string): Promise<AiTagSuggestionDto> {
    if (!this.provider.isConfigured()) {
      throw AppException.of('error.ai.notConfigured', {}, 503);
    }
    const settings = await this.settings.get();
    const [trade, strategyTags, emotionTags, playbooks] = await Promise.all([
      this.trades.detail(tradeId),
      this.tags.list('strategy'),
      this.tags.list('emotion'),
      this.playbooks.list(),
    ]);

    // A COMPACT trade summary (not the full execution dump) keeps the classifier focused —
    // the full context tends to make small models echo raw numbers instead of classifying.
    const s = trade.stats;
    const n = (v: number | null): string => (v === null ? 'n/a' : String(v));
    const tradeLines = [
      `TRADE: ${trade.symbolRoot} ${s.direction}, size ${s.qtyTotal}, hold ${s.durationSec ?? 'n/a'}s`,
      `Realized P/L: ${n(s.netPnl ?? s.grossPnl)} ${s.currency}, ${n(s.pnlPoints)} points`,
      s.mfePoints !== null || s.maePoints !== null
        ? `Excursion: MFE ${n(s.mfePoints)} pts, MAE ${n(s.maePoints)} pts, efficiency ${s.mfeEfficiency === null ? 'n/a' : `${Math.round(s.mfeEfficiency * 100)}%`}`
        : 'Excursion: no market data',
      `Already-applied tags: ${trade.tags.map((tg) => tg.name).join(', ') || 'none'}`,
      trade.notes.length ? `Trader notes: ${trade.notes.map((no) => no.body.replace(/\s+/g, ' ')).join(' | ')}` : 'Trader notes: none',
    ];
    const nameList = (xs: { name: string }[]): string => (xs.length ? xs.map((x) => `"${x.name}"`).join(', ') : '(none)');
    const user = [
      ...tradeLines,
      '',
      `STRATEGY TAGS to choose from: ${nameList(strategyTags)}`,
      `EMOTION TAGS to choose from: ${nameList(emotionTags)}`,
      `PLAYBOOKS to choose from: ${nameList(playbooks)}`,
      '',
      'Classify this trade. Output only the JSON object.',
    ].join('\n');

    const result = await this.provider.complete({
      system: suggestTagsPrompt(settings.locale),
      messages: [{ role: 'user', content: user }],
      model: this.provider.defaultModel(),
      // No explicit cap: reasoning models spend hidden tokens before the (short) JSON, and a
      // tight ceiling starves the visible output entirely — 2000 here was well under the ~7.5k
      // one such model was measured spending on thought alone. DEFAULT_MAX_TOKENS leaves room;
      // the JSON itself is tiny, and an unused ceiling costs nothing.
    });

    const parsed = parseSuggestion(result.text);
    // Map the model's picks back to real rows by exact (case-insensitive) name; drop unknowns.
    const byName = (tags: TagDto[]): Map<string, TagDto> => new Map(tags.map((t) => [t.name.toLowerCase(), t]));
    const pickTags = (names: string[], pool: Map<string, TagDto>): TagDto[] => {
      const seen = new Set<string>();
      const out: TagDto[] = [];
      for (const n of names) {
        const t = pool.get(String(n).trim().toLowerCase());
        if (t && !seen.has(t.id)) {
          seen.add(t.id);
          out.push(t);
        }
      }
      return out;
    };
    const pbByName = new Map(playbooks.map((p) => [p.name.toLowerCase(), p]));
    const pb = parsed.playbook ? pbByName.get(parsed.playbook.trim().toLowerCase()) : undefined;

    return {
      strategyTags: pickTags(parsed.strategyTags, byName(strategyTags)),
      emotionTags: pickTags(parsed.emotionTags, byName(emotionTags)),
      playbook: pb ? { id: pb.id, name: pb.name, color: pb.color } : null,
      rationale: parsed.rationale,
    };
  }

  /**
   * Stream a scoped analysis as markdown deltas, persist it on completion, and emit a
   * terminal `done` (with the row id + usage). A cached, unchanged scope is replayed
   * as a single delta + done with no model call.
   */
  async *analyzeStream(req: AiAnalyzeRequest): AsyncIterable<AiStreamEvent> {
    if (!this.provider.isConfigured()) {
      yield { type: 'error', code: 'error.ai.notConfigured', data: {} };
      return;
    }

    const scope = req.scopeType;
    const accountIds = req.accountIds ?? [];
    const query: AnalyticsQuery = {
      accountIds,
      symbolRoot: req.symbolRoot,
      from: req.from,
      to: req.to,
      net: req.net,
    };

    const allowed = this.provider.availableModels().map((m) => m.id);
    // The pre-market briefing may pin its own model: it runs once a day, is pure writing
    // quality, and the everyday default has produced visibly garbled prose here. The UI
    // sends no model picker for this scope, so the override is the only way in.
    const pinned = scope === 'preflight' ? this.config.aiModelPreflight : '';
    const model =
      pinned && allowed.includes(pinned)
        ? pinned
        : req.model && allowed.includes(req.model)
          ? req.model
          : this.provider.defaultModel();

    let ctx: BuiltContext;
    let system: string;
    let inputHash: string;
    try {
      ctx = await this.context.build(scope, { scopeKey: req.scopeKey, query, accountIds });
      const settings = await this.settings.get();
      const locale = settings.locale;
      system = systemPrompt(scope, locale, this.tzContext(settings.displayTimezone));
      inputHash = this.hash(scope, ctx.scopeKey, system, ctx, locale, model);
    } catch (err) {
      yield { type: 'error', code: err instanceof AppException ? err.apiError.code : 'error.internal', data: {} };
      return;
    }

    // Cache: replay an unchanged analysis without a model call.
    if (!req.force) {
      const cached = await this.prisma.aiAnalysis.findFirst({
        where: { scopeType: scope, scopeKey: ctx.scopeKey, inputHash },
        orderBy: { createdAt: 'desc' },
      });
      if (cached) {
        yield { type: 'delta', text: cached.content ?? cached.summary ?? '' };
        yield this.doneEvent(cached.id, cached.model, {
          inputTokens: cached.tokensIn ?? 0,
          outputTokens: cached.tokensOut ?? 0,
          costUsd: cached.costUsd === null ? null : Number(cached.costUsd),
        });
        return;
      }
    }

    let acc = '';
    let usage: AiUsage = { inputTokens: 0, outputTokens: 0, costUsd: null };
    let finalModel = model;
    try {
      for await (const ev of this.provider.streamText({
        system,
        messages: [{ role: 'user', content: ctx.text }],
        images: ctx.images,
        model,
      })) {
        if (ev.type === 'delta') {
          acc += ev.text;
          yield ev;
        } else {
          usage = ev.usage;
          finalModel = ev.model;
        }
      }
    } catch (err) {
      yield { type: 'error', code: err instanceof AppException ? err.apiError.code : 'error.ai.failed', data: err instanceof AppException ? err.apiError.data : {} };
      return;
    }

    // A model can finish "successfully" having emitted nothing — a reasoning model that
    // spends its whole output budget thinking is the common case. Persisting that blank
    // would cache it under this inputHash and serve an empty analysis all day, so fail
    // loudly instead and let the caller retry.
    if (acc.trim() === '') {
      yield { type: 'error', code: 'error.ai.failed', data: {} };
      return;
    }

    const row = await this.prisma.aiAnalysis.create({
      data: {
        scopeType: scope,
        scopeKey: ctx.scopeKey,
        inputHash,
        provider: this.provider.name,
        model: finalModel,
        content: acc,
        tokensIn: usage.inputTokens,
        tokensOut: usage.outputTokens,
        costUsd: usage.costUsd === null ? null : new Prisma.Decimal(usage.costUsd),
        tradeId: scope === 'trade' ? ctx.scopeKey : null,
      },
    });
    yield this.doneEvent(row.id, row.model, usage);
  }

  /** Non-streaming convenience: run the stream to completion, return the persisted DTO. */
  async analyze(req: AiAnalyzeRequest): Promise<AiAnalysisDto> {
    let id: string | null = null;
    for await (const ev of this.analyzeStream(req)) {
      if (ev.type === 'done') id = ev.id;
      else if (ev.type === 'error') {
        if (ev.code === 'error.ai.notConfigured') throw AppException.of('error.ai.notConfigured', {}, 422);
        throw AppException.of('error.ai.failed', { reason: ev.code.replace('error.ai.', '') }, 502);
      }
    }
    if (!id) throw AppException.of('error.ai.failed', { reason: 'no_result' }, 502);
    const row = await this.prisma.aiAnalysis.findUniqueOrThrow({ where: { id } });
    return toDto(row);
  }

  /** The active provider's selectable models + default, plus per-provider catalog for Settings → AI. */
  models(): AiModelsDto {
    const catalog = this.provider.catalog?.() as AiModelsDto['catalog'];
    return {
      provider: this.provider.name,
      defaultModel: this.provider.defaultModel(),
      models: this.provider.availableModels(),
      ...(catalog ? { catalog } : {}),
    };
  }

  /** History for a scope, newest first. */
  async list(scopeType: AiScopeType, scopeKey: string): Promise<AiAnalysisDto[]> {
    const rows = await this.prisma.aiAnalysis.findMany({
      where: { scopeType, scopeKey },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toDto);
  }

  /**
   * Stream a scoped chat reply, grounded in the scope's curated context, and persist
   * both the user message and the assistant reply. Resumes `conversationId` or starts
   * a new thread. Terminal `done.id` is the conversation id.
   */
  async *chatStream(req: AiChatRequest): AsyncIterable<AiStreamEvent> {
    if (!this.provider.isConfigured()) {
      yield { type: 'error', code: 'error.ai.notConfigured', data: {} };
      return;
    }

    const scope = req.scopeType;
    const accountIds = req.accountIds ?? [];
    const query: AnalyticsQuery = {
      accountIds,
      symbolRoot: req.symbolRoot,
      from: req.from,
      to: req.to,
      net: req.net,
    };
    const allowed = this.provider.availableModels().map((m) => m.id);
    const model = req.model && allowed.includes(req.model) ? req.model : this.provider.defaultModel();

    let convo = req.conversationId
      ? await this.prisma.aiConversation.findUnique({
          where: { id: req.conversationId },
          include: { messages: { orderBy: { ordinal: 'asc' } } },
        })
      : null;

    const settings = await this.settings.get();
    const locale = settings.locale;
    const tz = this.tzContext(settings.displayTimezone);
    let system: string;
    let scopeKey: string;
    let images: AiImage[] = [];
    let tools: ReturnType<AiToolsService['definitions']> | undefined;
    let executeTool: AiToolExecutor | undefined;

    if (scope === 'global') {
      // Global "ask anything" — no pre-built context; the model calls tools for facts.
      system = globalSystemPrompt(locale, tradingDateInTz(Date.now(), tz.display), tz);
      scopeKey = 'global';
      tools = this.tools.definitions();
      executeTool = (name, args) => this.tools.execute(name, args);
    } else {
      try {
        const ctx: BuiltContext = await this.context.build(scope, {
          scopeKey: convo?.scopeKey ?? req.scopeKey,
          query,
          accountIds,
        });
        system = `${chatSystemPrompt(scope, locale, tz)}\n\n--- DATA FOR THIS ${scope.toUpperCase()} ---\n${ctx.text}`;
        scopeKey = ctx.scopeKey;
        images = ctx.images;
      } catch (err) {
        yield { type: 'error', code: err instanceof AppException ? err.apiError.code : 'error.internal', data: {} };
        return;
      }
    }

    if (!convo) {
      convo = await this.prisma.aiConversation.create({
        data: {
          scopeType: scope,
          scopeKey,
          provider: this.provider.name,
          model,
          tradeId: scope === 'trade' ? scopeKey : null,
        },
        include: { messages: { orderBy: { ordinal: 'asc' } } },
      });
    }

    const prior = convo.messages.map((m) => ({ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), content: m.content }));
    const baseOrdinal = convo.messages.length;
    await this.prisma.aiMessage.create({
      data: { conversationId: convo.id, role: 'user', content: req.message, ordinal: baseOrdinal },
    });

    let acc = '';
    let usage: AiUsage = { inputTokens: 0, outputTokens: 0, costUsd: null };
    let finalModel = model;
    try {
      for await (const ev of this.provider.streamText({
        system,
        messages: [...prior, { role: 'user', content: req.message }],
        // Send screenshots only on the first turn (later turns rely on the text context).
        images: prior.length === 0 ? images : undefined,
        model,
        tools,
        executeTool,
      })) {
        if (ev.type === 'delta') {
          acc += ev.text;
          yield ev;
        } else {
          usage = ev.usage;
          finalModel = ev.model;
        }
      }
    } catch (err) {
      yield {
        type: 'error',
        code: err instanceof AppException ? err.apiError.code : 'error.ai.failed',
        data: err instanceof AppException ? err.apiError.data : {},
      };
      return;
    }

    await this.prisma.aiMessage.create({
      data: {
        conversationId: convo.id,
        role: 'assistant',
        content: acc,
        tokensIn: usage.inputTokens,
        tokensOut: usage.outputTokens,
        costUsd: usage.costUsd === null ? null : new Prisma.Decimal(usage.costUsd),
        ordinal: baseOrdinal + 1,
      },
    });
    yield this.doneEvent(convo.id, finalModel, usage);
  }

  /** Conversations for a scope, newest first, each with its messages. */
  async listConversations(scopeType: AiScopeType, scopeKey: string): Promise<AiConversationDto[]> {
    const rows = await this.prisma.aiConversation.findMany({
      where: { scopeType, scopeKey },
      orderBy: { createdAt: 'desc' },
      include: { messages: { orderBy: { ordinal: 'asc' } } },
    });
    return rows.map(toConversationDto);
  }

  private doneEvent(id: string, model: string, usage: AiUsage): AiStreamEvent {
    return { type: 'done', id, model, tokensIn: usage.inputTokens, tokensOut: usage.outputTokens, costUsd: usage.costUsd };
  }

  private hash(
    scope: AiScopeType,
    scopeKey: string,
    system: string,
    ctx: { text: string; images: { dataBase64: string }[] },
    locale: string,
    model: string,
  ): string {
    const h = createHash('sha256');
    h.update(`${scope} ${scopeKey} ${model} ${locale} ${system} ${ctx.text}`);
    for (const img of ctx.images) h.update(' img ' + img.dataBase64);
    return h.digest('hex');
  }
}
