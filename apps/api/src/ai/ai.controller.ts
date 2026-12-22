import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';
import type { FastifyReply } from 'fastify';
import {
  AI_SCOPE_TYPES,
  type AiAnalysisDto,
  type AiConversationDto,
  type AiModelsDto,
  type AiScopeType,
  type AiStreamEvent,
  type AiTagSuggestionDto,
  type LocalLlmCheckDto,
} from '@trading-journal/shared';
import { AiService } from './ai.service';
import { LocalOpenAiProvider } from './providers/local.provider';
import { AppException } from '../common/app-error';

const SCOPE_VALUES = [...AI_SCOPE_TYPES];

class AnalyzeBody {
  @IsIn(SCOPE_VALUES) scopeType!: AiScopeType;
  @IsOptional() @IsString() scopeKey?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) accountIds?: string[];
  @IsOptional() @IsString() symbolRoot?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsBoolean() net?: boolean;
  @IsOptional() @IsBoolean() force?: boolean;
  @IsOptional() @IsString() model?: string;
}

class ChatBody {
  @IsIn(SCOPE_VALUES) scopeType!: AiScopeType;
  @IsOptional() @IsString() scopeKey?: string;
  @IsOptional() @IsString() conversationId?: string;
  @IsString() message!: string;
  @IsOptional() @IsString() model?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) accountIds?: string[];
  @IsOptional() @IsString() symbolRoot?: string;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
  @IsOptional() @IsBoolean() net?: boolean;
}

class ScopeQuery {
  @IsIn(SCOPE_VALUES) scopeType!: AiScopeType;
  @IsString() scopeKey!: string;
}

class SuggestTagsBody {
  @IsString() tradeId!: string;
}

@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly localProvider: LocalOpenAiProvider,
  ) {}

  /** The active provider's selectable models + default (for the model picker). */
  @Get('models')
  models(): AiModelsDto {
    return this.ai.models();
  }

  /** Hardware, Docker-networking, and server-reachability preflight check for local LLMs. */
  @Get('local/check')
  checkLocal(@Query('baseUrl') baseUrl?: string): Promise<LocalLlmCheckDto> {
    return this.localProvider.checkEnvironment(baseUrl);
  }

  /** Run (or return the latest cached) analysis for a scope; `force` re-runs. */
  @Post('analyze')
  analyze(@Body() body: AnalyzeBody): Promise<AiAnalysisDto> {
    return this.ai.analyze(body);
  }

  /** Streaming analysis as server-sent `delta`/`done`/`error` events. */
  @Post('analyze/stream')
  analyzeStream(@Body() body: AnalyzeBody, @Res() reply: FastifyReply): Promise<void> {
    return this.pipe(reply, () => this.ai.analyzeStream(body));
  }

  /** Propose tags + a setup for one trade; the trader confirms in the UI. */
  @Post('suggest-tags')
  suggestTags(@Body() body: SuggestTagsBody): Promise<AiTagSuggestionDto> {
    return this.ai.suggestTags(body.tradeId);
  }

  /** Prior analyses for a scope, newest first. */
  @Get('analyses')
  list(@Query() query: ScopeQuery): Promise<AiAnalysisDto[]> {
    return this.ai.list(query.scopeType, query.scopeKey);
  }

  /** Streaming chat reply (persisted) as server-sent events. */
  @Post('chat/stream')
  chatStream(@Body() body: ChatBody, @Res() reply: FastifyReply): Promise<void> {
    return this.pipe(reply, () => this.ai.chatStream(body));
  }

  /** Conversations for a scope, newest first, each with its messages. */
  @Get('conversations')
  conversations(@Query() query: ScopeQuery): Promise<AiConversationDto[]> {
    return this.ai.listConversations(query.scopeType, query.scopeKey);
  }

  /**
   * Stream an AI event generator to the client as SSE. The not-configured check runs
   * before hijacking so it serializes as a normal 422.
   */
  private async pipe(reply: FastifyReply, gen: () => AsyncIterable<AiStreamEvent>): Promise<void> {
    if (!this.ai.configured) throw AppException.of('error.ai.notConfigured', {}, 422);
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    try {
      for await (const ev of gen()) {
        reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
    } catch {
      reply.raw.write(`data: ${JSON.stringify({ type: 'error', code: 'error.ai.failed', data: {} })}\n\n`);
    } finally {
      reply.raw.end();
    }
  }
}
