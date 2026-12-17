import { Module } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { SettingsController } from './settings.controller';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { MarketDataModule } from '../market-data/market-data.module';

@Module({
  // One-way: settings re-derives R estimates when its risk knobs change and notifies
  // connected providers when DB provider configs change. Neither imports SettingsModule back.
  imports: [ReconstructionModule, MarketDataModule],
  providers: [SettingsService],
  controllers: [SettingsController],
  exports: [SettingsService],
})
export class SettingsModule {}
