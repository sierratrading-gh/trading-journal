import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CHART_COLOR_ROLES,
  DEFAULT_CHART_COLORS,
  DEFAULT_STT_REPLACEMENTS,
  KOKORO_VOICES_EN,
  KOKORO_VOICES_ES,
  LOCALES,
  STT_COMPUTE_TYPES,
  STT_DEVICES,
  formatSttReplacements,
  parseSttReplacements,
  type ChartColorRole,
  type Locale,
  type PostExitCutoffMode,
  type PostExitCutoffRule,
  type RiskSettings,
  type SttComputeType,
  type SttDevice,
  type VoiceRuntimeConfig,
} from '@trading-journal/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import { useTour } from '../../tour/TourContext';
import styles from './PreferencesTab.module.css';
import { InfoTip } from '../../components/InfoTip';

const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Madrid',
  'UTC',
];

const CHART_THEMES: Array<'light' | 'dark'> = ['light', 'dark'];

export function PreferencesTab(): JSX.Element {
  return (
    <div className="stack">
      <div className="settings-cols">
        <AppearanceSection />
        <VoiceNotesSection />
      </div>
      <RiskEstimateSection />
      <PostExitCutoffSection />
      <ChartColorsSection />
    </div>
  );
}

function PostExitCutoffSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const md = settings.marketData;

  const [rthRule, setRthRule] = useState<PostExitCutoffRule>(md.postExitCutoffRth);
  const [globexRule, setGlobexRule] = useState<PostExitCutoffRule>(md.postExitCutoffGlobex);

  useEffect(() => {
    setRthRule(md.postExitCutoffRth);
    setGlobexRule(md.postExitCutoffGlobex);
  }, [md.postExitCutoffRth, md.postExitCutoffGlobex]);

  const saveRule = async (
    key: 'postExitCutoffRth' | 'postExitCutoffGlobex',
    next: PostExitCutoffRule,
  ) => {
    try {
      await update({ marketData: { ...md, [key]: next } });
      push('success', t('settings.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const recompute = useMutation({
    mutationFn: () => api.recomputeExcursions(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['trade'] });
      void queryClient.invalidateQueries({ queryKey: ['analyticsSummary'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
      void queryClient.invalidateQueries({ queryKey: ['calendarDay'] });
      push('success', t('settings.postExit.recomputedToast', { count: res.count }));
    },
    onError: () => push('error', t('common.error')),
  });

  const renderRule = (
    id: string,
    label: string,
    rule: PostExitCutoffRule,
    onChange: (next: PostExitCutoffRule) => void,
  ) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
        <select
          id={id}
          className="input"
          style={{ width: 'auto', minWidth: '220px' }}
          value={rule.mode}
          onChange={(e) => {
            const mode = e.target.value as PostExitCutoffMode;
            const next: PostExitCutoffRule =
              mode === 'custom' ? { mode, customTime: rule.customTime ?? '16:00' } : { mode };
            onChange(next);
          }}
        >
          <option value="rth_close">{t('settings.postExit.mode.rth_close')}</option>
          <option value="globex_close">{t('settings.postExit.mode.globex_close')}</option>
          <option value="custom">{t('settings.postExit.mode.custom')}</option>
        </select>
        {rule.mode === 'custom' && (
          <input
            type="time"
            className="input"
            style={{ width: 'auto' }}
            value={rule.customTime ?? '16:00'}
            onChange={(e) => onChange({ mode: 'custom', customTime: e.target.value })}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.postExit.title')}</h2>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm"
          disabled={recompute.isPending}
          onClick={() => recompute.mutate()}
        >
          {recompute.isPending ? t('common.working') : t('settings.postExit.recomputeBtn')}
        </button>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.postExit.subtitle')}</p>
        <div className="row" style={{ gap: '20px', flexWrap: 'wrap' }}>
          {renderRule('post-exit-rth', t('settings.postExit.rthLabel'), rthRule, (next) => {
            setRthRule(next);
            void saveRule('postExitCutoffRth', next);
          })}
          {renderRule('post-exit-globex', t('settings.postExit.globexLabel'), globexRule, (next) => {
            setGlobexRule(next);
            void saveRule('postExitCutoffGlobex', next);
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * R-estimation: how much of the journal's R coverage comes from a modelled
 * implicit stop rather than a real one. Lives here rather than under Cockpit because it
 * shapes R everywhere it's reported — calendar, trades table, reports — not the live session.
 */
function RiskEstimateSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const r = settings.risk;
  const set = (patch: Partial<RiskSettings>): void => void update({ risk: { ...r, ...patch } });

  return (
    <div className="card">
      <div className="card-header">
        <h2>
          {t('settings.risk.title')} <InfoTip k="info.settings.risk" />
        </h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.risk.subtitle')}</p>

        <div className="field field-inline">
          <label htmlFor="risk-enabled">
            <input
              id="risk-enabled"
              type="checkbox"
              checked={r.estimateEnabled}
              onChange={(e) => set({ estimateEnabled: e.target.checked })}
            />{' '}
            {t('settings.risk.enabled')}
          </label>
          <p className="subtle">{t('settings.risk.enabled.hint')}</p>
        </div>

        <div className="field">
          <label htmlFor="risk-min-samples">{t('settings.risk.referenceMinSamples')}</label>
          <input
            id="risk-min-samples"
            type="number"
            min="1"
            step="1"
            className="input"
            disabled={!r.estimateEnabled}
            value={r.referenceMinSamples}
            onChange={(e) => set({ referenceMinSamples: Math.max(1, Number(e.target.value)) })}
          />
          <p className="subtle">{t('settings.risk.referenceMinSamples.hint')}</p>
        </div>
      </div>
    </div>
  );
}

function AppearanceSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update, openOnboarding } = useSettings();
  const { push } = useToast();
  const { resetAllTours } = useTour();

  const timezones = COMMON_TIMEZONES.includes(settings.displayTimezone)
    ? COMMON_TIMEZONES
    : [settings.displayTimezone, ...COMMON_TIMEZONES];

  const handleResetTours = (): void => {
    void resetAllTours()
      .then(() => push('success', t('tour.toast.reset')))
      .catch(() => push('error', t('common.error')));
  };

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <h2>{t('settings.appearance')} <InfoTip k="info.settings.appearance" /></h2>
        <span className="spacer" />
        <div className="row" style={{ gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-sm" onClick={handleResetTours}>
            {t('settings.tour.reset')}
          </button>
          <button type="button" className="btn btn-sm" onClick={openOnboarding}>
            {t('settings.onboarding.rerun')}
          </button>
        </div>
      </div>
      <div className="card-body stack">
        <div className="field">
          <label>{t('settings.theme')}</label>
          <div className="segmented">
            <button
              className={settings.theme === 'light' ? 'active' : ''}
              onClick={() => void update({ theme: 'light' })}
            >
              {t('settings.theme.light')}
            </button>
            <button
              className={settings.theme === 'dark' ? 'active' : ''}
              onClick={() => void update({ theme: 'dark' })}
            >
              {t('settings.theme.dark')}
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="set-lang">{t('settings.language')}</label>
          <select
            id="set-lang"
            className="input"
            value={settings.locale}
            onChange={(e) => void update({ locale: e.target.value as Locale })}
          >
            {LOCALES.map((l) => (
              <option key={l} value={l}>
                {t(`settings.lang.${l}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="set-tz">{t('settings.timezone')}</label>
          <select
            id="set-tz"
            className="input"
            value={settings.displayTimezone}
            onChange={(e) => void update({ displayTimezone: e.target.value })}
          >
            {timezones.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

/**
 * Voice notes (Parakeet TDT 0.6B v3 STT) and text-to-speech (Kokoro-82M TTS), all DB-managed.
 */
function VoiceNotesSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const { push } = useToast();
  const v = settings.voice;
  const formattedDefaults = formatSttReplacements(v.sttReplacements);
  const [replacementsText, setReplacementsText] = useState(formattedDefaults);

  useEffect(() => {
    setReplacementsText(formatSttReplacements(v.sttReplacements));
  }, [v.sttReplacements]);

  const setVoice = (patch: Partial<VoiceRuntimeConfig>): void => {
    void update({ voice: patch });
  };

  const saveReplacements = async (): Promise<void> => {
    try {
      const parsed = parseSttReplacements(replacementsText);
      await update({ voice: { sttReplacements: parsed } });
      push('success', t('settings.voice.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const resetReplacements = async (): Promise<void> => {
    try {
      await update({ voice: { sttReplacements: { ...DEFAULT_STT_REPLACEMENTS } } });
      push('success', t('settings.voice.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const replacementsDirty =
    formatSttReplacements(parseSttReplacements(replacementsText)) !== formattedDefaults;

  const enVoices = (KOKORO_VOICES_EN as readonly string[]).includes(v.ttsVoiceEn)
    ? KOKORO_VOICES_EN
    : ([v.ttsVoiceEn, ...KOKORO_VOICES_EN] as const);
  const esVoices = (KOKORO_VOICES_ES as readonly string[]).includes(v.ttsVoiceEs)
    ? KOKORO_VOICES_ES
    : ([v.ttsVoiceEs, ...KOKORO_VOICES_ES] as const);

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.voice.title')} <InfoTip k="info.settings.voice" /></h2>
      </div>
      <div className="card-body stack">
        <div className="field field-inline">
          <label htmlFor="stt-enabled">
            <input
              id="stt-enabled"
              type="checkbox"
              checked={v.sttEnabled}
              onChange={(e) => setVoice({ sttEnabled: e.target.checked })}
            />{' '}
            {t('settings.voice.sttEnabled')}
          </label>
        </div>

        {v.sttEnabled && (
          <>
            <div className="field">
              <div className="row" style={{ gap: '12px', flexWrap: 'wrap' }}>
                <div className="field" style={{ flex: 1, minWidth: '120px' }}>
                  <label htmlFor="stt-device">{t('settings.voice.device')}</label>
                  <select
                    id="stt-device"
                    className="input"
                    value={v.sttDevice}
                    onChange={(e) => setVoice({ sttDevice: e.target.value as SttDevice })}
                  >
                    {STT_DEVICES.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ flex: 1, minWidth: '120px' }}>
                  <label htmlFor="stt-compute">{t('settings.voice.computeType')}</label>
                  <select
                    id="stt-compute"
                    className="input"
                    value={v.sttComputeType}
                    onChange={(e) => setVoice({ sttComputeType: e.target.value as SttComputeType })}
                  >
                    {STT_COMPUTE_TYPES.map((ct) => (
                      <option key={ct} value={ct}>
                        {ct}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="subtle">{t('settings.voice.languageHint')}</p>
            </div>

            <details className="field">
              <summary style={{ cursor: 'pointer', fontWeight: 500 }}>
                {t('settings.voice.replacements')} ({Object.keys(v.sttReplacements).length})
              </summary>
              <div className="stack" style={{ marginTop: '8px' }}>
                <textarea
                  id="stt-replacements"
                  className="input"
                  rows={8}
                  spellCheck={false}
                  style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '12px' }}
                  value={replacementsText}
                  onChange={(e) => setReplacementsText(e.target.value)}
                />
                <p className="subtle">{t('settings.voice.replacementsHint')}</p>
                <div className="row" style={{ gap: '8px' }}>
                  {replacementsDirty && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void saveReplacements()}
                    >
                      {t('common.save')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void resetReplacements()}
                  >
                    {t('settings.voice.replacementsReset')}
                  </button>
                </div>
              </div>
            </details>
          </>
        )}

        <hr />

        <div className="field field-inline">
          <label htmlFor="tts-enabled">
            <input
              id="tts-enabled"
              type="checkbox"
              checked={v.ttsEnabled}
              onChange={(e) => setVoice({ ttsEnabled: e.target.checked })}
            />{' '}
            {t('settings.voice.ttsEnabled')}
          </label>
        </div>

        {v.ttsEnabled && (
          <div className="row" style={{ gap: '12px', flexWrap: 'wrap' }}>
            <div className="field" style={{ flex: 1, minWidth: '140px' }}>
              <label htmlFor="tts-voice-en">{t('settings.voice.ttsVoiceEn')}</label>
              <select
                id="tts-voice-en"
                className="input"
                value={v.ttsVoiceEn}
                onChange={(e) => setVoice({ ttsVoiceEn: e.target.value })}
              >
                {enVoices.map((voice) => (
                  <option key={voice} value={voice}>
                    {voice}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ flex: 1, minWidth: '140px' }}>
              <label htmlFor="tts-voice-es">{t('settings.voice.ttsVoiceEs')}</label>
              <select
                id="tts-voice-es"
                className="input"
                value={v.ttsVoiceEs}
                onChange={(e) => setVoice({ ttsVoiceEs: e.target.value })}
              >
                {esVoices.map((voice) => (
                  <option key={voice} value={voice}>
                    {voice}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ width: '96px' }}>
              <label htmlFor="tts-speed">{t('settings.voice.ttsSpeed')}</label>
              <input
                id="tts-speed"
                type="number"
                min="0.5"
                max="2.0"
                step="0.05"
                className="input"
                value={v.ttsSpeed}
                onChange={(e) =>
                  setVoice({
                    ttsSpeed: Math.round(Math.min(2.0, Math.max(0.5, Number(e.target.value) || 1.0)) * 20) / 20,
                  })
                }
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ChartColorsSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();

  const setColor = (theme: 'light' | 'dark', role: ChartColorRole, value: string) =>
    void update({
      chartColors: {
        ...settings.chartColors,
        [theme]: { ...settings.chartColors[theme], [role]: value },
      },
    });

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.chartColors.title')} <InfoTip k="info.settings.chartColors" /></h2>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => void update({ chartColors: DEFAULT_CHART_COLORS })}>
          {t('settings.chartColors.reset')}
        </button>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.chartColors.subtitle')}</p>
        <div className={styles.chartColorsGrid}>
          <span />
          {CHART_THEMES.map((theme) => (
            <span key={theme} className={styles.chartColorsHead}>
              {t(`settings.theme.${theme}`)}
            </span>
          ))}
          <span />
          {CHART_COLOR_ROLES.map((role) => (
            <Fragment key={role}>
              <span className={styles.chartColorsRole}>{t(`settings.chartColors.${role}`)}</span>
              {CHART_THEMES.map((theme) => (
                <input
                  key={theme}
                  type="color"
                  className="tag-color"
                  value={settings.chartColors[theme][role]}
                  onChange={(e) => setColor(theme, role, e.target.value)}
                  aria-label={`${t(`settings.chartColors.${role}`)} — ${t(`settings.theme.${theme}`)}`}
                />
              ))}
              <button
                className={`btn btn-sm ${styles.chartColorsCopy}`}
                onClick={() => setColor('dark', role, settings.chartColors.light[role])}
                title={t('settings.chartColors.copyToDark')}
                aria-label={`${t('settings.chartColors.copyToDark')} — ${t(`settings.chartColors.${role}`)}`}
              >
                ⇥
              </button>
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}
