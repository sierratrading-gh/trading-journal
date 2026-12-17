import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_CHART_COLORS,
  DEFAULT_CHART_INTERVAL,
  DEFAULT_COCKPIT_SETTINGS,
  DEFAULT_RISK_SETTINGS,
  DEFAULT_TOUR_SETTINGS,
  DEFAULT_DISPLAY_TIMEZONE,
  DEFAULT_LOCALE,
  mergeChartColors,
  mergeCockpitSettings,
  mergeRiskSettings,
  mergeTourSettings,
  type IngestKeyRevealDto,
  type Locale,
  type SettingsDto,
  type UpdateSettingsDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { ProviderRegistryService } from '../market-data/provider-registry.service';

const SCALAR_KEYS = [
  'theme',
  'locale',
  'displayTimezone',
  'chartInterval',
  'liveIngestPaused',
  'onboardingCompleted',
] as const;
const ALL_KEYS = [...SCALAR_KEYS, 'chartColors', 'cockpit', 'risk', 'tour'] as const;

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly reconstruction: ReconstructionService,
    @Optional() private readonly providers?: ProviderRegistryService,
  ) {}

  /** Settings = persisted overrides layered over code-level defaults. */
  async get(): Promise<SettingsDto> {
    const [rows, accountCount] = await Promise.all([
      this.prisma.appSetting.findMany({ where: { key: { in: [...ALL_KEYS] } } }),
      this.prisma.account.count(),
    ]);
    const map = new Map(rows.map((r) => [r.key, r.value as unknown]));
    const onboardingCompleted = (map.get('onboardingCompleted') as boolean) ?? false;
    const providersDto = this.config.getProvidersSettingsDto();
    const anyProviderEnabled =
      providersDto['databento-delayed'].enabled ||
      providersDto['databento-live'].enabled ||
      providersDto.yahoo.enabled ||
      providersDto['sierrachart-dtc'].enabled ||
      providersDto['csv-watcher'].enabled;
    const needsOnboarding =
      !onboardingCompleted &&
      accountCount === 0 &&
      !this.config.aiConfigured &&
      !anyProviderEnabled;

    return {
      theme: (map.get('theme') as 'light' | 'dark') ?? 'dark',
      locale: (map.get('locale') as Locale) ?? DEFAULT_LOCALE,
      displayTimezone: (map.get('displayTimezone') as string) ?? DEFAULT_DISPLAY_TIMEZONE,
      chartInterval: (map.get('chartInterval') as string) ?? DEFAULT_CHART_INTERVAL,
      chartColors: mergeChartColors(DEFAULT_CHART_COLORS, map.get('chartColors')),
      ingestConfigured: this.config.ingestConfigured,
      aiConfigured: this.config.aiConfigured,
      voiceTranscriptionEnabled: this.config.transcriptionEnabled,
      ttsEnabled: this.config.ttsEnabled,
      liveIngestPaused: (map.get('liveIngestPaused') as boolean) ?? false,
      cockpit: mergeCockpitSettings(DEFAULT_COCKPIT_SETTINGS, map.get('cockpit')),
      risk: mergeRiskSettings(DEFAULT_RISK_SETTINGS, map.get('risk')),
      ai: this.config.getAiSettingsDto(),
      voice: this.config.voiceConfig,
      marketData: this.config.marketDataConfig,
      providers: providersDto,
      onboardingCompleted,
      needsOnboarding,
      tour: mergeTourSettings(DEFAULT_TOUR_SETTINGS, map.get('tour')),
    };
  }

  /** Explicit on-demand reveal for Settings → Data & Onboarding (external provider setup). */
  getIngestKey(): IngestKeyRevealDto {
    return this.config.getIngestKeyReveal();
  }

  async update(dto: UpdateSettingsDto): Promise<SettingsDto> {
    for (const key of SCALAR_KEYS) {
      const value = dto[key];
      if (value === undefined) continue;
      await this.write(key, value as Prisma.InputJsonValue);
    }
    if (dto.chartColors !== undefined) {
      const current = await this.get();
      const merged = mergeChartColors(current.chartColors, dto.chartColors);
      await this.write('chartColors', merged as unknown as Prisma.InputJsonValue);
    }
    if (dto.cockpit !== undefined) {
      const current = await this.get();
      const merged = mergeCockpitSettings(current.cockpit, dto.cockpit);
      await this.write('cockpit', merged as unknown as Prisma.InputJsonValue);
    }
    if (dto.risk !== undefined) {
      const current = await this.get();
      const merged = mergeRiskSettings(current.risk, dto.risk);
      const changed =
        merged.estimateEnabled !== current.risk.estimateEnabled ||
        merged.referenceMinSamples !== current.risk.referenceMinSamples;
      await this.write('risk', merged as unknown as Prisma.InputJsonValue);
      if (changed) await this.reconstruction.estimateRiskFor({});
    }
    if (dto.tour !== undefined) {
      const current = await this.get();
      const merged = mergeTourSettings(current.tour, dto.tour);
      await this.write('tour', merged as unknown as Prisma.InputJsonValue);
    }
    if (dto.ai !== undefined) {
      await this.config.updateAiSettings(dto.ai);
    }
    if (dto.voice !== undefined) {
      await this.config.updateVoiceSettings(dto.voice);
    }
    if (dto.marketData !== undefined) {
      await this.config.updateMarketDataSettings(dto.marketData);
    }
    if (dto.providers !== undefined) {
      const changedIds = await this.config.updateProvidersSettings(dto.providers);
      if (changedIds.length > 0 && this.providers) {
        const manifest = this.config.getProviderManifest();
        for (const id of changedIds) {
          this.providers.notifyConfigUpdated(id, manifest.providers[id].configVersion, manifest.version);
        }
      }
    }
    return this.get();
  }

  private async write(key: string, value: Prisma.InputJsonValue): Promise<void> {
    await this.prisma.appSetting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
  }
}
