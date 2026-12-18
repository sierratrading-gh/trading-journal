import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AI_PROVIDERS, LOCALES, type AiProviderId, type Locale, type UpdateSettingsDto } from '@trading-journal/shared';
import { api } from '../api/client';
import { useSettings } from '../state/SettingsContext';
import { useToast } from '../state/ToastContext';
import { BRAND_DOMAIN, BRAND_URL, SierraMark } from './BrandMark';
import { cx } from '../utils/cx';
import styles from './OnboardingWizard.module.css';

const COMMON_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Madrid',
  'UTC',
];

type MarketDataPreset = 'databento+yahoo' | 'databento-delayed' | 'yahoo' | 'databento-live' | 'custom';
type TradeActivityPreset = 'manual' | 'sierrachart-dtc' | 'csv-watcher' | 'custom';
type AiChoice = AiProviderId | 'none';

export function OnboardingWizard(): JSX.Element | null {
  const { t } = useTranslation();
  const { settings, loaded, onboardingOpen, closeOnboarding, update } = useSettings();
  const { push } = useToast();

  const visible = onboardingOpen || (loaded && settings.needsOnboarding);

  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);

  // Step 1 — Preferences
  const [theme, setTheme] = useState<'light' | 'dark'>(settings.theme);
  const [locale, setLocale] = useState<Locale>(settings.locale);
  const [timezone, setTimezone] = useState(settings.displayTimezone);

  // Step 2 — Market data
  const [mdPreset, setMdPreset] = useState<MarketDataPreset>('databento+yahoo');
  const [databentoKey, setDatabentoKey] = useState('');

  // Step 3 — Trade activity
  const [taPreset, setTaPreset] = useState<TradeActivityPreset>('manual');
  const [dtcPort, setDtcPort] = useState(String(settings.providers['sierrachart-dtc'].dtcPort));
  const [dtcBackfill, setDtcBackfill] = useState(String(settings.providers['sierrachart-dtc'].backfillDays));
  const [csvTz, setCsvTz] = useState(settings.providers['csv-watcher'].sourceTz);
  const [ingestKey, setIngestKey] = useState<string | null>(null);

  // Step 4 — AI assistant
  const [aiChoice, setAiChoice] = useState<AiChoice>('openrouter');
  const [aiKey, setAiKey] = useState('');

  useEffect(() => {
    if (!visible) return;
    setStep(0);
    setTheme(settings.theme);
    setLocale(settings.locale);
    setTimezone(settings.displayTimezone);

    const p = settings.providers;
    if (p['databento-live'].enabled) setMdPreset('databento-live');
    else if (p['databento-delayed'].enabled && p.yahoo.enabled) setMdPreset('databento+yahoo');
    else if (p['databento-delayed'].enabled) setMdPreset('databento-delayed');
    else if (p.yahoo.enabled) setMdPreset('yahoo');

    if (p['sierrachart-dtc'].enabled) setTaPreset('sierrachart-dtc');
    else if (p['csv-watcher'].enabled) setTaPreset('csv-watcher');

    setDtcPort(String(p['sierrachart-dtc'].dtcPort));
    setDtcBackfill(String(p['sierrachart-dtc'].backfillDays));
    setCsvTz(p['csv-watcher'].sourceTz);
    setAiChoice(settings.aiConfigured ? settings.ai.provider : 'openrouter');
  }, [visible]);

  useEffect(() => {
    if (visible && (taPreset === 'custom' || mdPreset === 'custom') && ingestKey === null) {
      void api
        .getIngestKey()
        .then((res) => setIngestKey(res.ingestApiKey))
        .catch(() => undefined);
    }
  }, [visible, taPreset, mdPreset, ingestKey]);

  if (!visible) return null;

  const timezones = COMMON_TIMEZONES.includes(timezone) ? COMMON_TIMEZONES : [timezone, ...COMMON_TIMEZONES];
  const needsDatabento = mdPreset.includes('databento');

  const skip = async (): Promise<void> => {
    setSaving(true);
    try {
      await update({ onboardingCompleted: true });
      closeOnboarding();
    } catch {
      push('error', t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  const finish = async (): Promise<void> => {
    setSaving(true);
    try {
      const patch: UpdateSettingsDto = {
        theme,
        locale,
        displayTimezone: timezone,
        onboardingCompleted: true,
        providers: {
          'databento-delayed': {
            enabled: mdPreset === 'databento+yahoo' || mdPreset === 'databento-delayed',
          },
          'databento-live': { enabled: mdPreset === 'databento-live' },
          yahoo: { enabled: mdPreset === 'databento+yahoo' || mdPreset === 'yahoo' },
          'sierrachart-dtc': {
            enabled: taPreset === 'sierrachart-dtc',
            dtcPort: Math.min(65535, Math.max(1, Number.parseInt(dtcPort, 10) || 11099)),
            backfillDays: Math.min(365, Math.max(0, Number.parseInt(dtcBackfill, 10) || 7)),
          },
          'csv-watcher': {
            enabled: taPreset === 'csv-watcher',
            sourceTz: csvTz.trim() || 'UTC',
          },
          ...(needsDatabento && databentoKey.trim() ? { databentoApiKey: databentoKey.trim() } : {}),
        },
      };

      if (aiChoice !== 'none') {
        patch.ai = {
          provider: aiChoice,
          ...(aiChoice === 'openrouter' && aiKey.trim() ? { openRouterApiKey: aiKey.trim() } : {}),
          ...(aiChoice === 'anthropic' && aiKey.trim() ? { anthropicApiKey: aiKey.trim() } : {}),
          ...(aiChoice === 'openai' && aiKey.trim() ? { openAiApiKey: aiKey.trim() } : {}),
        };
      }

      await update(patch);
      push('success', t('onboarding.completed'));
      closeOnboarding();
    } catch {
      push('error', t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  const stepLabels = [
    t('onboarding.step.preferences'),
    t('onboarding.step.marketData'),
    t('onboarding.step.tradeActivity'),
    t('onboarding.step.ai'),
  ];

  const copyIngestKey = async (): Promise<void> => {
    if (!ingestKey) return;
    try {
      await navigator.clipboard.writeText(ingestKey);
      push('success', t('settings.providers.ingestKeyCopied'));
    } catch {
      push('error', t('common.error'));
    }
  };

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={t('onboarding.title')}>
      <div className={styles.modal}>
        <div className={styles.header}>
          <div className={styles.brandHeader}>
            <SierraMark size={24} className={styles.brandMark} />
            <div className={styles.brandText}>
              <h2>{t('onboarding.title')}</h2>
              <a
                href={BRAND_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.brandSub}
                title={t('brand.visitWebsite')}
              >
                {t('brand.byDomain', { domain: BRAND_DOMAIN })}
              </a>
            </div>
          </div>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" disabled={saving} onClick={() => void skip()}>
            {t('onboarding.skip')}
          </button>
        </div>

        <div className={styles.steps}>
          {stepLabels.map((label, idx) => (
            <span
              key={label}
              className={cx(styles.stepPill, idx === step && styles.stepPillActive)}
            >
              {idx + 1}. {label}
            </span>
          ))}
        </div>

        <div className={styles.body}>
          {step === 0 && (
            <>
              <p className="subtle">{t('onboarding.preferences.subtitle')}</p>
              <div className="field">
                <label>{t('settings.theme')}</label>
                <div className="segmented">
                  <button
                    type="button"
                    className={theme === 'light' ? 'active' : ''}
                    onClick={() => {
                      setTheme('light');
                      void update({ theme: 'light' });
                    }}
                  >
                    {t('settings.theme.light')}
                  </button>
                  <button
                    type="button"
                    className={theme === 'dark' ? 'active' : ''}
                    onClick={() => {
                      setTheme('dark');
                      void update({ theme: 'dark' });
                    }}
                  >
                    {t('settings.theme.dark')}
                  </button>
                </div>
              </div>
              <div className={styles.inlineGrid}>
                <div className="field">
                  <label htmlFor="ob-lang">{t('settings.language')}</label>
                  <select
                    id="ob-lang"
                    className="input"
                    value={locale}
                    onChange={(e) => {
                      const next = e.target.value as Locale;
                      setLocale(next);
                      void update({ locale: next });
                    }}
                  >
                    {LOCALES.map((l) => (
                      <option key={l} value={l}>
                        {t(`settings.lang.${l}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ob-tz">{t('settings.timezone')}</label>
                  <select
                    id="ob-tz"
                    className="input"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                  >
                    {timezones.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="subtle">{t('onboarding.marketData.subtitle')}</p>
              <div className={styles.choiceGrid}>
                {(
                  [
                    'databento+yahoo',
                    'databento-delayed',
                    'yahoo',
                    'databento-live',
                    'custom',
                  ] as const
                ).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={cx(styles.choice, mdPreset === id && styles.choiceActive)}
                    onClick={() => setMdPreset(id)}
                  >
                    <span className={styles.choiceTitle}>{t(`onboarding.md.${id}.title`)}</span>
                    <span className={styles.choiceDesc}>{t(`onboarding.md.${id}.desc`)}</span>
                  </button>
                ))}
              </div>

              {needsDatabento && (
                <div className="field">
                  <label htmlFor="ob-db-key">{t('settings.providers.databento.apiKey')}</label>
                  <input
                    id="ob-db-key"
                    type="password"
                    autoComplete="off"
                    className="input"
                    value={databentoKey}
                    onChange={(e) => setDatabentoKey(e.target.value)}
                    placeholder={
                      settings.providers.databentoApiKey.configured
                        ? t('settings.secret.replacePlaceholder')
                        : 'db-...'
                    }
                  />
                  <p className="subtle">{t('settings.providers.databento.apiKeyHint')}</p>
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <p className="subtle">{t('onboarding.tradeActivity.subtitle')}</p>
              <div className={styles.choiceGrid}>
                {(['manual', 'sierrachart-dtc', 'csv-watcher', 'custom'] as const).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={cx(styles.choice, taPreset === id && styles.choiceActive)}
                    onClick={() => setTaPreset(id)}
                  >
                    <span className={styles.choiceTitle}>{t(`onboarding.ta.${id}.title`)}</span>
                    <span className={styles.choiceDesc}>{t(`onboarding.ta.${id}.desc`)}</span>
                  </button>
                ))}
              </div>

              {taPreset === 'sierrachart-dtc' && (
                <div className={styles.inlineGrid}>
                  <div className="field">
                    <label htmlFor="ob-dtc-port">{t('settings.providers.dtc.port')}</label>
                    <input
                      id="ob-dtc-port"
                      type="number"
                      className="input"
                      value={dtcPort}
                      onChange={(e) => setDtcPort(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="ob-dtc-backfill">{t('settings.providers.dtc.backfillDays')}</label>
                    <input
                      id="ob-dtc-backfill"
                      type="number"
                      className="input"
                      value={dtcBackfill}
                      onChange={(e) => setDtcBackfill(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {taPreset === 'csv-watcher' && (
                <div className="field">
                  <label htmlFor="ob-csv-tz">{t('settings.providers.csv.sourceTz')}</label>
                  <input
                    id="ob-csv-tz"
                    className="input"
                    value={csvTz}
                    onChange={(e) => setCsvTz(e.target.value)}
                  />
                </div>
              )}

              {taPreset === 'custom' && ingestKey && (
                <div className="field">
                  <label>{t('settings.providers.externalKeyTitle')}</label>
                  <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                    <code style={{ flex: 1, wordBreak: 'break-all', fontSize: '0.8rem' }}>
                      INGEST_API_KEY=&quot;{ingestKey}&quot;
                    </code>
                    <button type="button" className="btn btn-sm" onClick={() => void copyIngestKey()}>
                      {t('settings.providers.copyKey')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <p className="subtle">{t('onboarding.ai.subtitle')}</p>
              <div className={styles.choiceGrid}>
                {([...AI_PROVIDERS, 'none'] as const).map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={cx(styles.choice, aiChoice === id && styles.choiceActive)}
                    onClick={() => {
                      setAiChoice(id);
                      setAiKey('');
                    }}
                  >
                    <span className={styles.choiceTitle}>{t(`onboarding.ai.${id}.title`)}</span>
                    <span className={styles.choiceDesc}>{t(`onboarding.ai.${id}.desc`)}</span>
                  </button>
                ))}
              </div>

              {aiChoice !== 'none' && (
                <div className="field">
                  <label htmlFor="ob-ai-key">
                    {aiChoice === 'openrouter'
                      ? t('settings.ai.openrouterKey')
                      : aiChoice === 'openai'
                        ? t('settings.ai.openaiKey')
                        : t('settings.ai.anthropicKey')}
                  </label>
                  <input
                    id="ob-ai-key"
                    type="password"
                    autoComplete="off"
                    className="input"
                    value={aiKey}
                    onChange={(e) => setAiKey(e.target.value)}
                    placeholder={
                      aiChoice === 'openrouter'
                        ? 'sk-or-v1-...'
                        : aiChoice === 'openai'
                          ? 'sk-...'
                          : 'sk-ant-...'
                    }
                  />
                  <p className="subtle">{t('onboarding.ai.keyOptionalHint')}</p>
                </div>
              )}
            </>
          )}
        </div>

        <div className={styles.footer}>
          {step > 0 && (
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => setStep((s) => s - 1)}>
              {t('onboarding.back')}
            </button>
          )}
          <span className="spacer" />
          {step < stepLabels.length - 1 ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={() => setStep((s) => s + 1)}
            >
              {t('onboarding.next')}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={() => void finish()}
            >
              {t('onboarding.finish')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
