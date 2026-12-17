import { Module } from '@nestjs/common';
import { ReconcileService } from './reconcile.service';
import { ReconcileController } from './reconcile.controller';
import { ReconstructionModule } from '../reconstruction/reconstruction.module';
import { TradesModule } from '../trades/trades.module';
import { DecisionsModule } from '../decisions/decisions.module';

@Module({
  imports: [ReconstructionModule, TradesModule, DecisionsModule],
  providers: [ReconcileService],
  controllers: [ReconcileController],
})
export class ReconcileModule {}
