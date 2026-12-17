import { Module } from '@nestjs/common';
import { TranscriptionController, TtsController } from './transcription.controller';
import { TranscriptionService } from './transcription.service';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [SettingsModule],
  controllers: [TranscriptionController, TtsController],
  providers: [TranscriptionService],
  exports: [TranscriptionService],
})
export class TranscriptionModule {}
