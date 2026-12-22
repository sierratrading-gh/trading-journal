import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CHART_COLOR_CSS_VARS,
  CHART_COLOR_ROLES,
  DEFAULT_AI_CONFIG,
  DEFAULT_CHART_COLORS,
  DEFAULT_CHART_INTERVAL,
  DEFAULT_COCKPIT_SETTINGS,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_PROVIDERS_CONFIG,
  DEFAULT_RISK_SETTINGS,
  DEFAULT_TOUR_SETTINGS,
  DEFAULT_VOICE_CONFIG,
  EMPTY_SECRET_STATE,
  type ChartColors,
  type Locale,
  type SettingsDto,
  type UpdateSettingsDto,
} from '@trading-journal/shared';
import { api } from '../api/client';
import i18n from '../i18n';

/**
 * Build a per-theme stylesheet that overrides the chart colour tokens. We target
 * `[data-theme="light"|"dark"]` (data-theme is always set) rather than `:root`, so
 * the light override never bleeds into dark mode and vice-versa — both blocks have
 * equal specificity to tokens.css and win purely by being injected later.
 */
function chartColorsCss(colors: ChartColors): string {
  const block = (theme: 'light' | 'dark'): string =>
    `[data-theme="${theme}"]{` +
    CHART_COLOR_ROLES.map((role) => `${CHART_COLOR_CSS_VARS[role]}:${colors[theme][role]};`).join('') +
    '}';
  return block('light') + block('dark');
}

interface SettingsContextValue {
  settings: SettingsDto;
  loaded: boolean;
  onboardingOpen: boolean;
  openOnboarding: () => void;
  closeOnboarding: () => void;
  update: (patch: UpdateSettingsDto) => Promise<SettingsDto>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  } catch {
    return 'America/New_York';
  }
}

/** Seed from localStorage so theme/locale paint instantly, before the API responds. */
function initialSettings(): SettingsDto {
  const theme = (localStorage.getItem('tj.theme') as 'light' | 'dark') || 'dark';
  const locale = (localStorage.getItem('tj.locale') as Locale) || 'en';
  return {
    theme,
    locale,
    displayTimezone: localStorage.getItem('tj.tz') || browserTimezone(),
    chartInterval: localStorage.getItem('tj.chartInterval') || DEFAULT_CHART_INTERVAL,
    chartColors: DEFAULT_CHART_COLORS,
    ingestConfigured: false,
    aiConfigured: false,
    // Conservative until the API confirms — keeps the mic/wizard hidden on first paint.
    voiceTranscriptionEnabled: false,
    ttsEnabled: false,
    liveIngestPaused: false,
    cockpit: DEFAULT_COCKPIT_SETTINGS,
    risk: DEFAULT_RISK_SETTINGS,
    ai: {
      ...DEFAULT_AI_CONFIG,
      anthropicApiKey: EMPTY_SECRET_STATE,
      openRouterApiKey: EMPTY_SECRET_STATE,
      openAiApiKey: EMPTY_SECRET_STATE,
      localApiKey: EMPTY_SECRET_STATE,
    },
    voice: DEFAULT_VOICE_CONFIG,
    marketData: DEFAULT_MARKET_DATA_CONFIG,
    providers: {
      ...DEFAULT_PROVIDERS_CONFIG,
      databentoApiKey: EMPTY_SECRET_STATE,
      sierrachartDtcPassword: EMPTY_SECRET_STATE,
    },
    onboardingCompleted: true,
    needsOnboarding: false,
    tour: DEFAULT_TOUR_SETTINGS,
  };
}

export function SettingsProvider({ children }: { children: ReactNode }): JSX.Element {
  const queryClient = useQueryClient();
  const [fallbackSettings] = useState<SettingsDto>(initialSettings);
  const [onboardingOpen, setOnboardingOpen] = useState(false);

  const query = useQuery({ queryKey: ['settings'], queryFn: api.getSettings });
  // Derive settings directly from query.data so `loaded` and `settings` update in
  // the exact same render — eliminating the 1-frame window where `loaded === true`
  // still carried `initialSettings()` (`needsOnboarding: false`).
  const settings = query.data ?? fallbackSettings;
  const loaded = query.isSuccess && query.data != null;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    localStorage.setItem('tj.theme', settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    void i18n.changeLanguage(settings.locale);
    document.documentElement.lang = settings.locale;
    localStorage.setItem('tj.locale', settings.locale);
  }, [settings.locale]);

  useEffect(() => {
    localStorage.setItem('tj.tz', settings.displayTimezone);
  }, [settings.displayTimezone]);

  useEffect(() => {
    localStorage.setItem('tj.chartInterval', settings.chartInterval);
  }, [settings.chartInterval]);

  useLayoutEffect(() => {
    let el = document.getElementById('tj-chart-colors') as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement('style');
      el.id = 'tj-chart-colors';
      document.head.appendChild(el);
    }
    el.textContent = chartColorsCss(settings.chartColors);
  }, [settings.chartColors]);

  const value = useMemo<SettingsContextValue>(
    () => ({
      settings,
      loaded,
      onboardingOpen,
      openOnboarding: () => setOnboardingOpen(true),
      closeOnboarding: () => setOnboardingOpen(false),
      update: async (patch) => {
        const updated = await api.updateSettings(patch);
        queryClient.setQueryData(['settings'], updated);
        if (patch.ai !== undefined) {
          void queryClient.invalidateQueries({ queryKey: ['aiModels'] });
        }
        if (patch.providers !== undefined) {
          void queryClient.invalidateQueries({ queryKey: ['dataProviders'] });
        }
        return updated;
      },
    }),
    [settings, loaded, onboardingOpen, queryClient],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider');
  return ctx;
}
