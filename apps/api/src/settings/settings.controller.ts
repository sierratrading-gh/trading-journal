import { Body, Controller, Get, Patch, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString } from 'class-validator';
import {
  CHART_INTERVALS,
  LOCALES,
  type ChartColors,
  type CockpitSettings,
  type IngestKeyRevealDto,
  type Locale,
  type RiskSettings,
  type SettingsDto,
  type TourSettings,
  type UpdateAiSettingsDto,
  type UpdateMarketDataSettingsDto,
  type UpdateProvidersSettingsDto,
  type UpdateVoiceSettingsDto,
} from '@trading-journal/shared';
import { SettingsService } from './settings.service';

const INTERVAL_KEYS = CHART_INTERVALS.map((i) => i.key);

export class UpdateSettingsBody {
  @IsOptional() @IsIn(['light', 'dark']) theme?: 'light' | 'dark';
  @IsOptional() @IsIn([...LOCALES]) locale?: Locale;
  @IsOptional() @IsString() displayTimezone?: string;
  @IsOptional() @IsIn(INTERVAL_KEYS) chartInterval?: string;
  @IsOptional() @IsObject() chartColors?: ChartColors;
  @IsOptional() @IsBoolean() liveIngestPaused?: boolean;
  @IsOptional() @IsObject() cockpit?: CockpitSettings;
  @IsOptional() @IsObject() risk?: RiskSettings;
  @IsOptional() @IsObject() ai?: UpdateAiSettingsDto;
  @IsOptional() @IsObject() voice?: UpdateVoiceSettingsDto;
  @IsOptional() @IsObject() marketData?: UpdateMarketDataSettingsDto;
  @IsOptional() @IsObject() providers?: UpdateProvidersSettingsDto;
  @IsOptional() @IsBoolean() onboardingCompleted?: boolean;
  @IsOptional() @IsObject() tour?: Partial<TourSettings>;
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  get(): Promise<SettingsDto> {
    return this.settings.get();
  }

  /** Explicit on-demand reveal of `INGEST_API_KEY` for wiring external providers / repos. */
  @Get('ingest-key')
  ingestKey(): IngestKeyRevealDto {
    return this.settings.getIngestKey();
  }

  /** Download a full, secret-free JSON backup of the journal database. */
  @Get('export/json')
  async exportJson(@Res() reply: FastifyReply): Promise<void> {
    const payload = await this.settings.exportFullBackup();
    const today = new Date().toISOString().slice(0, 10);
    reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="trading-journal-backup-${today}.json"`)
      .header('Cache-Control', 'no-store')
      .send(JSON.stringify(payload, null, 2));
  }

  @Patch()
  update(@Body() body: UpdateSettingsBody): Promise<SettingsDto> {
    return this.settings.update(body);
  }
}
