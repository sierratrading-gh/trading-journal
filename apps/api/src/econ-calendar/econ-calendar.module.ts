import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { EconCalendarService } from './econ-calendar.service';
import { EconCalendarController } from './econ-calendar.controller';

@Module({
  imports: [SettingsModule],
  providers: [EconCalendarService],
  controllers: [EconCalendarController],
  exports: [EconCalendarService],
})
export class EconCalendarModule {}
