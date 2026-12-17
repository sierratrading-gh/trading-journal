import { Module } from '@nestjs/common';
import { ImportService } from './import.service';
import { ImportController } from './import.controller';
import { ImportTemplatesService } from './import-templates.service';
import { InstrumentsModule } from '../instruments/instruments.module';
import { MarketDataModule } from '../market-data/market-data.module';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { AnnotationsModule } from '../annotations/annotations.module';
import { DecisionsModule } from '../decisions/decisions.module';

@Module({
  imports: [InstrumentsModule, MarketDataModule, ReconstructionModule, AnnotationsModule, DecisionsModule],
  providers: [ImportService, ImportTemplatesService],
  controllers: [ImportController],
  exports: [ImportService],
})
export class ImportModule {}
