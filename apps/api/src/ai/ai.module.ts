import { Module } from '@nestjs/common';
import { TradesModule } from '../trades/trades.module';
import { CalendarModule } from '../calendar/calendar.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { AnnotationsModule } from '../annotations/annotations.module';
import { ReadinessModule } from '../readiness/readiness.module';
import { SettingsModule } from '../settings/settings.module';
import { CockpitModule } from '../cockpit/cockpit.module';
import { LeaksModule } from '../leaks/leaks.module';
import { TagsModule } from '../tags/tags.module';
import { PlaybooksModule } from '../playbooks/playbooks.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiContextService } from './context/ai-context.service';
import { AiToolsService } from './tools/ai-tools.service';
import { AnthropicProvider } from './providers/anthropic.provider';
import { LocalOpenAiProvider } from './providers/local.provider';
import { OpenAiProvider } from './providers/openai.provider';
import { OpenRouterProvider } from './providers/openrouter.provider';
import { AiProviderRouter } from './providers/ai-provider-router';
import { AI_PROVIDER } from './providers/ai-provider.interface';

/**
 * AI analysis feature. The active {@link AiProvider} is resolved dynamically per call via
 * {@link AiProviderRouter} from DB-backed settings (`ai.provider`): OpenRouter, Anthropic, or OpenAI.
 */
@Module({
  imports: [TradesModule, CalendarModule, AnalyticsModule, AnnotationsModule, ReadinessModule, SettingsModule, CockpitModule, LeaksModule, TagsModule, PlaybooksModule],
  controllers: [AiController],
  providers: [
    AnthropicProvider,
    OpenRouterProvider,
    OpenAiProvider,
    LocalOpenAiProvider,
    AiProviderRouter,
    {
      provide: AI_PROVIDER,
      useExisting: AiProviderRouter,
    },
    AiContextService,
    AiToolsService,
    AiService,
  ],
})
export class AiModule {}
