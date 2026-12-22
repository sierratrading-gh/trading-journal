import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  AI_PROVIDERS,
  DESKTOP_PLATFORM_CATALOG,
  LOCALES,
  getBrokerDescriptor,
  type AiProviderId,
  type CreateBrokerConnectionDto,
  type DesktopPlatformId,
  type Locale,
  type UpdateSettingsDto,
} from '@trading-journal/shared';
import { api } from '../api/client';
import { useSettings } from '../state/SettingsContext';
import { useToast } from '../state/ToastContext';
import { BRAND_DOMAIN, BRAND_URL, SierraMark } from './BrandMark';
import { BrokerConnectForm } from './BrokerConnectForm';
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
type TradeActivityPreset =
  | 'broker-sync'
  | 'sierrachart-dtc'
  | 'desktop-platform'
  | 'manual'
  | 'csv-watcher'
  | 'custom';
type AiChoice = AiProviderId | 'none';

export function OnboardingWizard(): JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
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
  const [stagedBrokers, setStagedBrokers] = useState<CreateBrokerConnectionDto[]>([]);
  const [desktopPlatform, setDesktopPlatform] = useState<DesktopPlatformId>('ninjatrader');
  const [dtcHost, setDtcHost] = useState(settings.providers['sierrachart-dtc'].dtcHost);
  const [dtcPort, setDtcPort] = useState(String(settings.providers['sierrachart-dtc'].dtcPort));
  const [dtcBackfill, setDtcBackfill] = useState(String(settings.providers['sierrachart-dtc'].backfillDays));
  const [dtcUsername, setDtcUsername] = useState(settings.providers['sierrachart-dtc'].username);
  const [dtcPassword, setDtcPassword] = useState('');
  const [dtcTls, setDtcTls] = useState(settings.providers['sierrachart-dtc'].tls);
  const [showDtcAdv, setShowDtcAdv] = useState(false);
  const [csvTz, setCsvTz] = useState(settings.providers['csv-watcher'].sourceTz);
  const [ingestKey, setIngestKey] = useState<string | null>(null);

  // Step 4 — AI assistant
  const [aiChoice, setAiChoice] = useState<AiChoice>('openrouter');
  const [aiKey, setAiKey] = useState('');
  const [localBaseUrl, setLocalBaseUrl] = useState(settings.ai.localBaseUrl || 'http://127.0.0.1:11434/v1');

  // Step 5 — Journaling & discipline defaults
  const [requireStrategyTag, setRequireStrategyTag] = useState(settings.cockpit.requireStrategyTag);
  const [dailyMaxLoss, setDailyMaxLoss] = useState(
    settings.cockpit.defaultDailyMaxLossUsd !== null ? String(settings.cockpit.defaultDailyMaxLossUsd) : '',
  );
  const [postExitCutoff, setPostExitCutoff] = useState<'rth_close' | 'globex_close'>(
    settings.marketData.postExitCutoffRth.mode === 'globex_close' ? 'globex_close' : 'rth_close',
  );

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

    if (p['broker-sync'].enabled) setTaPreset('broker-sync');
    else if (p['sierrachart-dtc'].enabled) setTaPreset('sierrachart-dtc');
    else if (p['csv-watcher'].enabled) setTaPreset('csv-watcher');
    setStagedBrokers([]);

    setDtcHost(p['sierrachart-dtc'].dtcHost);
    setDtcPort(String(p['sierrachart-dtc'].dtcPort));
    setDtcBackfill(String(p['sierrachart-dtc'].backfillDays));
    setDtcUsername(p['sierrachart-dtc'].username);
    setDtcPassword('');
    setDtcTls(p['sierrachart-dtc'].tls);
    setShowDtcAdv(false);
    setCsvTz(p['csv-watcher'].sourceTz);
    setAiChoice(settings.aiConfigured ? settings.ai.provider : 'openrouter');
    setRequireStrategyTag(settings.cockpit.requireStrategyTag);
    setDailyMaxLoss(
      settings.cockpit.defaultDailyMaxLossUsd !== null ? String(settings.cockpit.defaultDailyMaxLossUsd) : '',
    );
    setPostExitCutoff(
      settings.marketData.postExitCutoffRth.mode === 'globex_close' ? 'globex_close' : 'rth_close',
    );
  }, [visible]);

  useEffect(() => {
    if (visible && (taPreset === 'custom' || taPreset === 'desktop-platform' || mdPreset === 'custom') && ingestKey === null) {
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
            dtcHost: dtcHost.trim(),
            dtcPort: Math.min(65535, Math.max(1, Number.parseInt(dtcPort, 10) || 11099)),
            backfillDays: Math.min(365, Math.max(0, Number.parseInt(dtcBackfill, 10) || 7)),
            username: dtcUsername.trim(),
            tls: dtcTls,
          },
          'csv-watcher': {
            enabled: taPreset === 'csv-watcher',
            sourceTz: csvTz.trim() || 'UTC',
          },
          'broker-sync': {
            enabled: taPreset === 'broker-sync' || stagedBrokers.length > 0,
          },
          ...(needsDatabento && databentoKey.trim() ? { databentoApiKey: databentoKey.trim() } : {}),
          ...(taPreset === 'sierrachart-dtc' && dtcPassword.trim()
            ? { sierrachartDtcPassword: dtcPassword.trim() }
            : {}),
        },
        cockpit: {
          ...settings.cockpit,
          requireStrategyTag,
          defaultDailyMaxLossUsd:
            dailyMaxLoss.trim() === ''
              ? null
              : Math.max(0, Number.parseFloat(dailyMaxLoss) || 0),
        },
        marketData: {
          ...settings.marketData,
          postExitCutoffRth: { mode: postExitCutoff },
          postExitCutoffGlobex: { mode: postExitCutoff },
        },
      };

      if (aiChoice !== 'none') {
        patch.ai = {
          provider: aiChoice,
          ...(aiChoice === 'openrouter' && aiKey.trim() ? { openRouterApiKey: aiKey.trim() } : {}),
          ...(aiChoice === 'anthropic' && aiKey.trim() ? { anthropicApiKey: aiKey.trim() } : {}),
          ...(aiChoice === 'openai' && aiKey.trim() ? { openAiApiKey: aiKey.trim() } : {}),
          ...(aiChoice === 'local'
            ? {
                localBaseUrl: localBaseUrl.trim() || 'http://127.0.0.1:11434/v1',
                ...(aiKey.trim() ? { localApiKey: aiKey.trim() } : {}),
              }
            : {}),
        };
      }

      await update(patch);
      for (const staged of stagedBrokers) {
        await api.createBrokerConnection(staged);
      }
      if (stagedBrokers.length > 0) {
        await queryClient.invalidateQueries({ queryKey: ['brokerConnections'] });
      }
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
    t('onboarding.step.workflow'),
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
                  <label htmlFor="ob-db-key">
                    {t('settings.providers.databento.apiKey')}{' '}
                    {settings.providers.databentoApiKey.configured && (
                      <span className="badge">{t('settings.secret.configured')}</span>
                    )}
                  </label>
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

              {mdPreset === 'custom' && ingestKey && (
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

          {step === 2 && (
            <>
              <p className="subtle">{t('onboarding.tradeActivity.subtitle')}</p>
              <div className={styles.choiceGrid}>
                {(
                  [
                    'broker-sync',
                    'sierrachart-dtc',
                    'desktop-platform',
                    'manual',
                    'csv-watcher',
                    'custom',
                  ] as const
                ).map((id) => (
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

              {taPreset === 'broker-sync' && (
                <div className="stack" style={{ gap: '10px' }}>
                  {stagedBrokers.length > 0 && (
                    <div className="stack" style={{ gap: '6px' }}>
                      <strong style={{ fontSize: '0.85rem' }}>{t('onboarding.ta.brokerSync.stagedTitle')}</strong>
                      {stagedBrokers.map((b, idx) => (
                        <div key={`${b.brokerId}-${idx}`} className="row" style={{ gap: '8px', alignItems: 'center' }}>
                          <span className="badge badge-success">
                            {b.label || getBrokerDescriptor(b.brokerId)?.name || b.brokerId}
                          </span>
                          <span className="subtle" style={{ fontSize: '0.8rem' }}>
                            {(b.environment || 'live').toUpperCase()}
                          </span>
                          <span className="spacer" />
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setStagedBrokers((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            {t('actions.delete')}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <BrokerConnectForm
                    defaultTimezone={timezone}
                    submitLabel={t('onboarding.ta.brokerSync.stageButton')}
                    onSubmit={(dto) => {
                      setStagedBrokers((prev) => [...prev, dto]);
                      push('success', t('onboarding.ta.brokerSync.stagedToast', { name: dto.label || dto.brokerId }));
                    }}
                  />
                </div>
              )}

              {taPreset === 'desktop-platform' && (
                <div className="stack" style={{ gap: '10px' }}>
                  <div className="field">
                    <label htmlFor="ob-desktop-plat">{t('onboarding.ta.desktop.selectPlatform')}</label>
                    <select
                      id="ob-desktop-plat"
                      className="input"
                      value={desktopPlatform}
                      onChange={(e) => setDesktopPlatform(e.target.value as DesktopPlatformId)}
                    >
                      {DESKTOP_PLATFORM_CATALOG.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.language})
                        </option>
                      ))}
                    </select>
                  </div>
                  {(() => {
                    const plat = DESKTOP_PLATFORM_CATALOG.find((p) => p.id === desktopPlatform)!;
                    return (
                      <ol className="subtle" style={{ margin: 0, paddingLeft: '18px', fontSize: '0.84rem' }}>
                        {plat.steps.map((s) => (
                          <li key={s} style={{ marginBottom: '4px' }}>
                            {s}
                          </li>
                        ))}
                      </ol>
                    );
                  })()}
                  {ingestKey && (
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
                </div>
              )}

              {taPreset === 'sierrachart-dtc' && (
                <>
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
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => setShowDtcAdv((v) => !v)}
                  >
                    {showDtcAdv ? t('onboarding.dtc.hideAdvanced') : t('onboarding.dtc.showAdvanced')}
                  </button>
                  {showDtcAdv && (
                    <div className={styles.inlineGrid}>
                      <div className="field">
                        <label htmlFor="ob-dtc-host">{t('settings.providers.dtc.host')}</label>
                        <input
                          id="ob-dtc-host"
                          className="input"
                          value={dtcHost}
                          onChange={(e) => setDtcHost(e.target.value)}
                          placeholder="127.0.0.1"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="ob-dtc-user">{t('settings.providers.dtc.username')}</label>
                        <input
                          id="ob-dtc-user"
                          className="input"
                          value={dtcUsername}
                          onChange={(e) => setDtcUsername(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="ob-dtc-pass">{t('settings.providers.dtc.password')}</label>
                        <input
                          id="ob-dtc-pass"
                          type="password"
                          autoComplete="off"
                          className="input"
                          value={dtcPassword}
                          onChange={(e) => setDtcPassword(e.target.value)}
                          placeholder={
                            settings.providers.sierrachartDtcPassword.configured
                              ? t('settings.secret.replacePlaceholder')
                              : ''
                          }
                        />
                      </div>
                      <label className="row" style={{ gap: '8px', alignItems: 'center', marginTop: '20px' }}>
                        <input
                          type="checkbox"
                          checked={dtcTls}
                          onChange={(e) => setDtcTls(e.target.checked)}
                        />
                        <span>{t('settings.providers.dtc.tls')}</span>
                      </label>
                    </div>
                  )}
                </>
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

              {aiChoice === 'local' ? (
                <div className="stack" style={{ gap: '8px' }}>
                  <p className="subtle" style={{ fontSize: '0.82rem' }}>
                    {t('settings.ai.local.disclaimer')}
                  </p>
                  <div className="field">
                    <label htmlFor="ob-local-url">{t('settings.ai.local.baseUrl')}</label>
                    <input
                      id="ob-local-url"
                      className="input"
                      value={localBaseUrl}
                      onChange={(e) => setLocalBaseUrl(e.target.value)}
                      placeholder="http://127.0.0.1:11434/v1"
                    />
                    <p className="subtle">{t('settings.ai.local.dockerHint')}</p>
                  </div>
                </div>
              ) : aiChoice !== 'none' && (
                <div className="field">
                  <label htmlFor="ob-ai-key">
                    {aiChoice === 'openrouter'
                      ? t('settings.ai.openrouterKey')
                      : aiChoice === 'openai'
                        ? t('settings.ai.openaiKey')
                        : t('settings.ai.anthropicKey')}{' '}
                    {((aiChoice === 'openrouter' && settings.ai.openRouterApiKey.configured) ||
                      (aiChoice === 'openai' && settings.ai.openAiApiKey.configured) ||
                      (aiChoice === 'anthropic' && settings.ai.anthropicApiKey.configured)) && (
                      <span className="badge">{t('settings.secret.configured')}</span>
                    )}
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

          {step === 4 && (
            <>
              <p className="subtle">{t('onboarding.workflow.subtitle')}</p>
              <label className="row" style={{ gap: '10px', alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  checked={requireStrategyTag}
                  onChange={(e) => setRequireStrategyTag(e.target.checked)}
                  style={{ marginTop: '3px' }}
                />
                <span>
                  <strong>{t('settings.mandatorySetup.label')}</strong>
                  <div className="subtle">{t('settings.mandatorySetup.hint')}</div>
                </span>
              </label>

              <div className={styles.inlineGrid}>
                <div className="field">
                  <label htmlFor="ob-daily-stop">{t('onboarding.workflow.dailyMaxLoss')}</label>
                  <input
                    id="ob-daily-stop"
                    type="number"
                    min="0"
                    step="50"
                    className="input"
                    value={dailyMaxLoss}
                    onChange={(e) => setDailyMaxLoss(e.target.value)}
                    placeholder={t('onboarding.workflow.dailyMaxLossPlaceholder')}
                  />
                </div>
                <div className="field">
                  <label htmlFor="ob-post-cutoff">{t('onboarding.workflow.postExitCutoff')}</label>
                  <select
                    id="ob-post-cutoff"
                    className="input"
                    value={postExitCutoff}
                    onChange={(e) => setPostExitCutoff(e.target.value as 'rth_close' | 'globex_close')}
                  >
                    <option value="rth_close">{t('settings.postExit.mode.rth_close')}</option>
                    <option value="globex_close">{t('settings.postExit.mode.globex_close')}</option>
                  </select>
                </div>
              </div>
              <p className="subtle">{t('onboarding.workflow.revisitHint')}</p>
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
