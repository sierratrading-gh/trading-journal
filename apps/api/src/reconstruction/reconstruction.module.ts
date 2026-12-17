import { Module } from '@nestjs/common';
import { ReconstructionService } from './reconstruction.service';
import { MarketDataModule } from '../market-data/market-data.module';

@Module({
  imports: [MarketDataModule],
  providers: [ReconstructionService],
  exports: [ReconstructionService],
})
export class ReconstructionModule {}
