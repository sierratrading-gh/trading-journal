import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module';
import { DayTypeService } from './day-type.service';
import { DayTypeController } from './day-type.controller';

@Module({
  imports: [SettingsModule],
  providers: [DayTypeService],
  controllers: [DayTypeController],
  exports: [DayTypeService],
})
export class DayTypeModule {}
