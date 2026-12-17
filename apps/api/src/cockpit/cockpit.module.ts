import { Module } from '@nestjs/common';
import { CockpitService } from './cockpit.service';
import { WeeklyReviewService } from './weekly-review.service';
import { IfThenService } from './if-then.service';
import { ExceptionService } from './exception.service';
import { EnforcementGateway } from './enforcement.gateway';
import { CockpitController } from './cockpit.controller';
import { SettingsModule } from '../settings/settings.module';
import { AnalyticsModule } from '../analytics/analytics.module';

@Module({
  imports: [SettingsModule, AnalyticsModule],
  providers: [CockpitService, WeeklyReviewService, IfThenService, ExceptionService, EnforcementGateway],
  controllers: [CockpitController],
  exports: [CockpitService, WeeklyReviewService, IfThenService, ExceptionService],
})
export class CockpitModule {}
