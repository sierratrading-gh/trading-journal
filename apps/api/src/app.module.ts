import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppConfigModule } from './config/config.module';
import { PrismaModule } from './prisma/prisma.module';
import { JobsModule } from './jobs/jobs.module';
import { EventsModule } from './events/events.module';
import { InstrumentsModule } from './instruments/instruments.module';
import { MarketDataModule } from './market-data/market-data.module';
import { ReconstructionModule } from './reconstruction/reconstruction.module';
import { ImportModule } from './import/import.module';
import { TradesModule } from './trades/trades.module';
import { CalendarModule } from './calendar/calendar.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AccountsModule } from './accounts/accounts.module';
import { CommissionsModule } from './commissions/commissions.module';
import { SettingsModule } from './settings/settings.module';
import { SymbolsModule } from './symbols/symbols.module';
import { TagsModule } from './tags/tags.module';
import { ReadinessModule } from './readiness/readiness.module';
import { AnnotationsModule } from './annotations/annotations.module';
import { TranscriptionModule } from './transcription/transcription.module';
import { AiModule } from './ai/ai.module';
import { LiveModule } from './live/live.module';
import { CockpitModule } from './cockpit/cockpit.module';
import { ReconcileModule } from './reconcile/reconcile.module';
import { DecisionsModule } from './decisions/decisions.module';
import { LeaksModule } from './leaks/leaks.module';
import { EconCalendarModule } from './econ-calendar/econ-calendar.module';
import { DayTypeModule } from './day-type/day-type.module';
import { PlaybooksModule } from './playbooks/playbooks.module';
import { MissedTradesModule } from './missed-trades/missed-trades.module';
import { IngestModule } from './ingest/ingest.module';
import { BrokersModule } from './brokers/brokers.module';

@Module({
  imports: [
    AppConfigModule,
    ScheduleModule.forRoot(),
    PrismaModule,
    JobsModule,
    EventsModule,
    InstrumentsModule,
    MarketDataModule,
    ReconstructionModule,
    ImportModule,
    TradesModule,
    CalendarModule,
    AnalyticsModule,
    AccountsModule,
    CommissionsModule,
    SettingsModule,
    SymbolsModule,
    TagsModule,
    ReadinessModule,
    AnnotationsModule,
    TranscriptionModule,
    AiModule,
    LiveModule,
    CockpitModule,
    ReconcileModule,
    DecisionsModule,
    LeaksModule,
    EconCalendarModule,
    DayTypeModule,
    PlaybooksModule,
    MissedTradesModule,
    IngestModule,
    BrokersModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
