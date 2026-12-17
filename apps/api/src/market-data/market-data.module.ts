import { Module } from '@nestjs/common';
import { MarketDataController } from './market-data.controller';
import { MarketDataService } from './market-data.service';
import { MarketDataRefreshService } from './market-data-refresh.service';
import { ProviderRegistryService } from './provider-registry.service';

@Module({
  controllers: [MarketDataController],
  providers: [MarketDataService, MarketDataRefreshService, ProviderRegistryService],
  exports: [MarketDataService, MarketDataRefreshService, ProviderRegistryService],
})
export class MarketDataModule {}
