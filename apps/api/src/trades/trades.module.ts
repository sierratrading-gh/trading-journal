import { Module } from '@nestjs/common';
import { TradesService } from './trades.service';
import { TradesController } from './trades.controller';
import { MarketDataModule } from '../market-data/market-data.module';
import { TagsModule } from '../tags/tags.module';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { PlaybooksModule } from '../playbooks/playbooks.module';
import { SettingsModule } from '../settings/settings.module';
import { LiveModule } from '../live/live.module';

@Module({
  imports: [MarketDataModule, TagsModule, ReconstructionModule, PlaybooksModule, SettingsModule, LiveModule],
  providers: [TradesService],
  controllers: [TradesController],
  exports: [TradesService],
})
export class TradesModule {}
