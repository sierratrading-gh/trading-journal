import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EventsModule } from '../events/events.module';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { InstrumentsModule } from '../instruments/instruments.module';
import { MarketDataModule } from '../market-data/market-data.module';
import { AppConfigModule } from '../config/config.module';
import { CockpitModule } from '../cockpit/cockpit.module';
import { DecisionsModule } from '../decisions/decisions.module';
import { ApiKeyGuard } from '../common/api-key.guard';
import { LiveIngestService } from './live-ingest.service';
import { LiveController } from './live.controller';

@Module({
  imports: [
    PrismaModule,
    EventsModule,
    ReconstructionModule,
    InstrumentsModule,
    MarketDataModule,
    AppConfigModule,
    CockpitModule,
    DecisionsModule,
  ],
  controllers: [LiveController],
  providers: [LiveIngestService, ApiKeyGuard],
  exports: [LiveIngestService],
})
export class LiveModule {}
