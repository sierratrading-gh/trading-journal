import { Module } from '@nestjs/common';
import { MissedTradesController } from './missed-trades.controller';
import { MissedTradesService } from './missed-trades.service';
import { MarketDataModule } from '../market-data/market-data.module';

@Module({
  imports: [MarketDataModule],
  controllers: [MissedTradesController],
  providers: [MissedTradesService],
  exports: [MissedTradesService],
})
export class MissedTradesModule {}
