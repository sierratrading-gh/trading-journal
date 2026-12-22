import { Module } from '@nestjs/common';
import { AppConfigModule } from '../config/config.module';
import { PrismaModule } from '../prisma/prisma.module';
import { EventsModule } from '../events/events.module';
import { MarketDataModule } from '../market-data/market-data.module';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { DayTypeModule } from '../day-type/day-type.module';
import { LiveModule } from '../live/live.module';
import { BrokersModule } from '../brokers/brokers.module';
import { ApiKeyGuard } from '../common/api-key.guard';
import { IngestController } from './ingest.controller';
import { MarketDataUploadController } from './market-data-upload.controller';
import { IngestService } from './ingest.service';

@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    EventsModule,
    MarketDataModule,
    ReconstructionModule,
    DayTypeModule,
    LiveModule,
    BrokersModule,
  ],
  controllers: [IngestController, MarketDataUploadController],
  providers: [IngestService, ApiKeyGuard],
  exports: [IngestService],
})
export class IngestModule {}
