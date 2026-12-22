import { Module } from '@nestjs/common';
import { MarketDataModule } from '../market-data/market-data.module';
import { BrokersController } from './brokers.controller';
import { BrokersService } from './brokers.service';

@Module({
  imports: [MarketDataModule],
  controllers: [BrokersController],
  providers: [BrokersService],
  exports: [BrokersService],
})
export class BrokersModule {}
