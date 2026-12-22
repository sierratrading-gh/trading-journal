import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AI_PROVIDERS,
  DEFAULT_LOCAL_AI_URL,
  type AiProviderId,
  type LocalLlmCheckDto,
  type SecretStateDto,
} from '@trading-journal/shared';
import { api } from '../../api/client';
import { useAiModels } from '../../hooks/queries';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import styles from './AiTab.module.css';

const CUSTOM_SENTINEL = '__custom__';

const FALLBACK_DEFAULT: Record<AiProviderId, string> = {
  openrouter: 'google/gemini-4-hydrogen',
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol',
  local: 'qwen3:8b',
};

function isModelValidForProvider(
  model: string,
  provider: AiProviderId,
  catalogModels?: ReadonlyArray<{ id: string }>,
): boolean {
  const m = model.trim();
  if (!m) return true;
  if (provider === 'local') return true;
  if (provider === 'openrouter') return m.includes('/');
  if (catalogModels && catalogModels.length > 0) {
    return catalogModels.some((entry) => entry.id === m);
  }
  if (provider === 'anthropic') return m.startsWith('claude-');
  return !m.includes('/') && !m.startsWith('claude-');
}

export function AiTab(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const { push } = useToast();
  const modelsQuery = useAiModels(true);

  const ai = settings.ai;
  const catalog = modelsQuery.data?.catalog?.[ai.provider];
  const knownModels = catalog?.models ?? modelsQuery.data?.models ?? [];
  const providerDefault = catalog?.defaultModel ?? FALLBACK_DEFAULT[ai.provider];
  const knownIds = new Set(knownModels.map((m) => m.id));
  const allowCustom = ai.provider === 'openrouter' || ai.provider === 'local';

  // Effective selected default model: empty DB override displays as provider's built-in default.
  const effectiveModel =
    ai.model && isModelValidForProvider(ai.model, ai.provider, catalog?.models) ? ai.model : providerDefault;
  const effectivePreflight =
    ai.modelPreflight && isModelValidForProvider(ai.modelPreflight, ai.provider, catalog?.models)
      ? ai.modelPreflight
      : '';

  const [modelSelect, setModelSelect] = useState<string>(effectiveModel);
  const [customModel, setCustomModel] = useState<string>('');
  const [preflightSelect, setPreflightSelect] = useState<string>(effectivePreflight);
  const [customPreflight, setCustomPreflight] = useState<string>('');
  const [maxShots, setMaxShots] = useState(String(ai.maxScreenshots));
  const [savingModels, setSavingModels] = useState(false);

  useEffect(() => {
    const isKnownModel = knownIds.size === 0 || knownIds.has(effectiveModel);
    if (allowCustom && !isKnownModel) {
      setModelSelect(CUSTOM_SENTINEL);
      setCustomModel(effectiveModel);
    } else {
      setModelSelect(isKnownModel ? effectiveModel : providerDefault);
      setCustomModel('');
    }

    const isKnownPre = !effectivePreflight || knownIds.size === 0 || knownIds.has(effectivePreflight);
    if (allowCustom && effectivePreflight && !isKnownPre) {
      setPreflightSelect(CUSTOM_SENTINEL);
      setCustomPreflight(effectivePreflight);
    } else {
      setPreflightSelect(isKnownPre ? effectivePreflight : '');
      setCustomPreflight('');
    }

    setMaxShots(String(ai.maxScreenshots));
  }, [ai.provider, effectiveModel, effectivePreflight, ai.maxScreenshots, providerDefault, knownModels.length]);

  const handleProviderChange = async (provider: AiProviderId): Promise<void> => {
    if (provider === ai.provider) return;
    try {
      // Clear model overrides that belong to the other provider so switching never leaves an invalid model.
      const targetModels = modelsQuery.data?.catalog?.[provider]?.models;
      const nextModel = isModelValidForProvider(ai.model, provider, targetModels) ? ai.model : '';
      const nextPreflight = isModelValidForProvider(ai.modelPreflight, provider, targetModels) ? ai.modelPreflight : '';
      await update({
        ai: {
          provider,
          model: nextModel,
          modelPreflight: nextPreflight,
        },
      });
      push('success', t('settings.ai.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  const handleSaveModels = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSavingModels(true);
    try {
      const resolvedModel =
        modelSelect === CUSTOM_SENTINEL ? customModel.trim() : modelSelect.trim();
      const resolvedPreflight =
        preflightSelect === CUSTOM_SENTINEL ? customPreflight.trim() : preflightSelect.trim();
      const parsedShots = Number.parseInt(maxShots, 10);
      await update({
        ai: {
          // Store empty string when equal to built-in default so future default bumps work cleanly.
          model: resolvedModel === providerDefault ? '' : resolvedModel,
          modelPreflight: resolvedPreflight,
          maxScreenshots: Number.isFinite(parsedShots) ? Math.min(20, Math.max(0, parsedShots)) : 6,
        },
      });
      push('success', t('settings.ai.saved'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setSavingModels(false);
    }
  };

  const otherConfiguredProviders = AI_PROVIDERS.filter((p) => {
    if (p === ai.provider) return false;
    if (p === 'openrouter') return ai.openRouterApiKey.configured;
    if (p === 'openai') return ai.openAiApiKey.configured;
    if (p === 'local') return Boolean(ai.localBaseUrl.trim());
    return ai.anthropicApiKey.configured;
  });

  const isCustomDefault = allowCustom && modelSelect === CUSTOM_SENTINEL;
  const selectedDefaultInfo = isCustomDefault
    ? undefined
    : knownModels.find((m) => m.id === modelSelect);
  const defaultHasVision = isCustomDefault ? false : (selectedDefaultInfo?.vision ?? true);
  const showDefaultNoVisionWarning =
    isCustomDefault || (selectedDefaultInfo !== undefined && !selectedDefaultInfo.vision);

  const formatModelOptionLabel = (
    m: { id: string; label: string; vision: boolean },
    markDefault: boolean,
  ): string => {
    const defTag = markDefault && m.id === providerDefault ? ` (${t('settings.ai.recommended')})` : '';
    const capTag = m.vision ? t('ai.model.vision') : t('ai.model.textOnly');
    return `${m.label}${defTag} · ${capTag}`;
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <h2>{t('settings.ai.providerTitle')}</h2>
          <span className="spacer" />
          <span className={`badge ${settings.aiConfigured ? 'badge-success' : 'badge-warning'}`}>
            {settings.aiConfigured ? t('settings.ai.statusReady') : t('settings.ai.statusNotConfigured')}
          </span>
        </div>
        <div className="card-body stack">
          <p className="subtle">{t('settings.ai.subtitle')}</p>

          <div className="field">
            <label>{t('settings.ai.activeProvider')}</label>
            <div className="segmented">
              {AI_PROVIDERS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={ai.provider === p ? 'active' : ''}
                  onClick={() => void handleProviderChange(p)}
                >
                  {t(`settings.ai.provider.${p}`)}
                </button>
              ))}
            </div>
          </div>

          {ai.provider === 'openrouter' ? (
            <SecretKeyField
              id="ai-openrouter-key"
              label={t('settings.ai.openrouterKey')}
              hintText={t('settings.ai.openrouterKeyHint')}
              state={ai.openRouterApiKey}
              placeholder="sk-or-v1-..."
              onSave={async (val) => {
                await update({ ai: { openRouterApiKey: val } });
                push('success', t('settings.ai.keySaved'));
              }}
              onClear={async () => {
                await update({ ai: { openRouterApiKey: null } });
                push('info', t('settings.ai.keyCleared'));
              }}
            />
          ) : ai.provider === 'openai' ? (
            <SecretKeyField
              id="ai-openai-key"
              label={t('settings.ai.openaiKey')}
              hintText={t('settings.ai.openaiKeyHint')}
              state={ai.openAiApiKey}
              placeholder="sk-..."
              onSave={async (val) => {
                await update({ ai: { openAiApiKey: val } });
                push('success', t('settings.ai.keySaved'));
              }}
              onClear={async () => {
                await update({ ai: { openAiApiKey: null } });
                push('info', t('settings.ai.keyCleared'));
              }}
            />
          ) : ai.provider === 'local' ? (
            <LocalLlmConfigSection
              baseUrl={ai.localBaseUrl || DEFAULT_LOCAL_AI_URL}
              vision={ai.localVision}
              apiKeyState={ai.localApiKey}
              onPickModel={async (modelId) => {
                await update({ ai: { model: modelId } });
                push('success', t('settings.ai.saved'));
              }}
            />
          ) : (
            <SecretKeyField
              id="ai-anthropic-key"
              label={t('settings.ai.anthropicKey')}
              hintText={t('settings.ai.anthropicKeyHint')}
              state={ai.anthropicApiKey}
              placeholder="sk-ant-..."
              onSave={async (val) => {
                await update({ ai: { anthropicApiKey: val } });
                push('success', t('settings.ai.keySaved'));
              }}
              onClear={async () => {
                await update({ ai: { anthropicApiKey: null } });
                push('info', t('settings.ai.keyCleared'));
              }}
            />
          )}

          {otherConfiguredProviders.length > 0 && (
            <p className="subtle">
              {t('settings.ai.otherKeySaved', {
                provider: otherConfiguredProviders.map((p) => t(`settings.ai.provider.${p}`)).join(', '),
              })}
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>{t('settings.ai.modelsTitle')}</h2>
          <span className="spacer" />
          <span className="badge badge-status">{t(`settings.ai.provider.${ai.provider}`)}</span>
        </div>
        <form className="card-body stack" onSubmit={(e) => void handleSaveModels(e)}>
          <div className={styles.modelRow}>
            <div className="field">
              <div className={styles.keyMeta}>
                <label htmlFor="ai-default-model">{t('settings.ai.defaultModel')}</label>
                {(isCustomDefault || selectedDefaultInfo) && (
                  <span className={`badge ${defaultHasVision ? 'badge-status' : 'badge-warning'}`}>
                    {defaultHasVision ? t('ai.model.vision') : t('ai.model.textOnly')}
                  </span>
                )}
              </div>
              <select
                id="ai-default-model"
                className="input"
                value={modelSelect}
                onChange={(e) => setModelSelect(e.target.value)}
              >
                {knownModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatModelOptionLabel(m, true)}
                  </option>
                ))}
                {allowCustom && (
                  <option value={CUSTOM_SENTINEL}>{t('settings.ai.customModelOption')}</option>
                )}
              </select>
              {allowCustom && modelSelect === CUSTOM_SENTINEL && (
                <input
                  className="input"
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="vendor/model-slug"
                />
              )}
              {showDefaultNoVisionWarning && (
                <p className="callout-warning" role="status">
                  {isCustomDefault
                    ? t('settings.ai.customNoVisionWarning')
                    : t('settings.ai.noVisionWarning', {
                        model: selectedDefaultInfo?.label ?? modelSelect,
                      })}
                </p>
              )}
              <p className="subtle">
                {ai.provider === 'anthropic'
                  ? t('settings.ai.anthropicModelsOnlyHint')
                  : ai.provider === 'openai'
                    ? t('settings.ai.openaiModelsOnlyHint')
                    : t('settings.ai.defaultModelHint')}
              </p>
            </div>

            <div className="field">
              <div className={styles.keyMeta}>
                <label htmlFor="ai-preflight-model">{t('settings.ai.preflightModel')}</label>
              </div>
              <select
                id="ai-preflight-model"
                className="input"
                value={preflightSelect}
                onChange={(e) => setPreflightSelect(e.target.value)}
              >
                <option value="">{t('settings.ai.preflightModelPlaceholder')}</option>
                {knownModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatModelOptionLabel(m, false)}
                  </option>
                ))}
                {allowCustom && (
                  <option value={CUSTOM_SENTINEL}>{t('settings.ai.customModelOption')}</option>
                )}
              </select>
              {allowCustom && preflightSelect === CUSTOM_SENTINEL && (
                <input
                  className="input"
                  value={customPreflight}
                  onChange={(e) => setCustomPreflight(e.target.value)}
                  placeholder="vendor/model-slug"
                />
              )}
              <p className="subtle">{t('settings.ai.preflightModelHint')}</p>
            </div>
          </div>

          <div className="field">
            <label htmlFor="ai-max-screenshots">{t('settings.ai.maxScreenshots')}</label>
            <input
              id="ai-max-screenshots"
              type="number"
              min="0"
              max="20"
              step="1"
              className="input"
              value={maxShots}
              onChange={(e) => setMaxShots(e.target.value)}
            />
            <p className="subtle">{t('settings.ai.maxScreenshotsHint')}</p>
          </div>

          <div className="row">
            <button type="submit" className="btn btn-primary btn-sm" disabled={savingModels}>
              {t('common.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface SecretKeyFieldProps {
  id: string;
  label: string;
  hintText: string;
  state: SecretStateDto;
  placeholder: string;
  onSave: (value: string) => Promise<void>;
  onClear: () => Promise<void>;
}

function SecretKeyField({
  id,
  label,
  hintText,
  state,
  placeholder,
  onSave,
  onClear,
}: SecretKeyFieldProps): JSX.Element {
  const { t } = useTranslation();
  const { push } = useToast();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (): Promise<void> => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onSave(trimmed);
      setDraft('');
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  const clear = async (): Promise<void> => {
    setBusy(true);
    try {
      await onClear();
      setDraft('');
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <div className={styles.keyMeta}>
        <label htmlFor={id}>{label}</label>
        {state.configured ? (
          <span className="badge badge-success">
            {t('settings.secret.saved')} {state.hint ?? ''}
          </span>
        ) : (
          <span className="badge badge-status">{t('settings.secret.notSet')}</span>
        )}
      </div>
      <div className={styles.keyRow}>
        <input
          id={id}
          type="password"
          autoComplete="off"
          className={`input ${styles.keyInput}`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={state.configured ? t('settings.secret.replacePlaceholder') : placeholder}
        />
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy || !draft.trim()}
          onClick={() => void save()}
        >
          {t('common.save')}
        </button>
        {state.configured && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => void clear()}
          >
            {t('settings.secret.clear')}
          </button>
        )}
      </div>
      <p className="subtle">{hintText}</p>
    </div>
  );
}

function LocalLlmConfigSection({
  baseUrl,
  vision,
  apiKeyState,
  onPickModel,
}: {
  baseUrl: string;
  vision: boolean;
  apiKeyState: SecretStateDto;
  onPickModel: (modelId: string) => Promise<void>;
}): JSX.Element {
  const { t } = useTranslation();
  const { update } = useSettings();
  const { push } = useToast();

  const [urlDraft, setUrlDraft] = useState(baseUrl);
  const [visionDraft, setVisionDraft] = useState(vision);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<LocalLlmCheckDto | null>(null);

  useEffect(() => {
    setUrlDraft(baseUrl);
    setVisionDraft(vision);
  }, [baseUrl, vision]);

  const runCheck = async (targetUrl?: string): Promise<void> => {
    setChecking(true);
    try {
      const res = await api.checkLocalLlm((targetUrl ?? urlDraft).trim() || undefined);
      setCheck(res);
    } catch {
      push('error', t('common.error'));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void runCheck(baseUrl);
    // Run an automatic non-destructive preflight check once when opening Local LLM settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveLocalSettings = async (): Promise<void> => {
    setSaving(true);
    try {
      const cleaned = urlDraft.trim() || DEFAULT_LOCAL_AI_URL;
      await update({ ai: { localBaseUrl: cleaned, localVision: visionDraft } });
      push('success', t('settings.ai.saved'));
      await runCheck(cleaned);
    } catch {
      push('error', t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  const tierBadge =
    check?.hardwareTier === 'insufficient'
      ? 'badge-danger'
      : check?.hardwareTier === 'lightweight'
        ? 'badge-warning'
        : 'badge-success';

  return (
    <div className="stack" style={{ gap: '12px' }}>
      {/* Hardware Requirements & Docker Disclaimer */}
      <div
        style={{
          padding: '10px 12px',
          borderRadius: '8px',
          border: '1px solid var(--color-border)',
          background: 'var(--color-surface-subtle, rgba(128,128,128,0.06))',
          fontSize: '0.84rem',
        }}
        className="stack"
      >
        <strong>{t('settings.ai.local.hardwareTitle')}</strong>
        <p className="subtle" style={{ margin: 0 }}>
          {t('settings.ai.local.disclaimer')}
        </p>
        <ul className="subtle" style={{ margin: 0, paddingLeft: '18px' }}>
          <li>{t('settings.ai.local.tierLight')}</li>
          <li>{t('settings.ai.local.tierMid')}</li>
          <li>{t('settings.ai.local.tierHigh')}</li>
        </ul>
      </div>

      {/* Live System & Docker Preflight Check */}
      {check && (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            border: '1px solid var(--color-border)',
            fontSize: '0.83rem',
          }}
          className="stack"
        >
          <div className="row" style={{ gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <strong>{t('settings.ai.local.preflightTitle')}</strong>
            <span className={`badge ${tierBadge}`}>
              {t(`settings.ai.local.tier.${check.hardwareTier}`)}
            </span>
            <span className={`badge ${check.reachable ? 'badge-success' : 'badge-warning'}`}>
              {check.reachable ? t('settings.ai.local.serverOnline') : t('settings.ai.local.serverOffline')}
            </span>
            {check.inDocker && <span className="badge badge-status">Docker</span>}
            <span className="spacer" />
            <span className="subtle">
              {check.totalRamGb} GB RAM ({check.freeRamGb} GB free) · {check.cpuCores} CPU
              {check.gpuName ? ` · ${check.gpuName} (${check.gpuVramGb} GB VRAM)` : ''}
            </span>
          </div>

          {check.warnings.map((w) => (
            <p key={w} style={{ margin: 0, color: 'var(--color-warning, #d97706)' }}>
              ⚠ {w}
            </p>
          ))}

          {!check.reachable && check.probeError && (
            <p className="subtle" style={{ margin: 0 }}>
              {check.probeError}
            </p>
          )}

          {check.inDocker && check.recommendedBaseUrl !== urlDraft.trim() && (
            <div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setUrlDraft(check.recommendedBaseUrl)}
              >
                {t('settings.ai.local.useDockerUrl', { url: check.recommendedBaseUrl })}
              </button>
            </div>
          )}

          {check.discoveredModels.length > 0 && (
            <div className="stack" style={{ gap: '6px' }}>
              <span className="subtle">{t('settings.ai.local.discoveredTitle')}</span>
              <div className="row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                {check.discoveredModels.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void onPickModel(id)}
                  >
                    {id}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Base URL & Vision Config */}
      <div className="field">
        <label htmlFor="ai-local-url">{t('settings.ai.local.baseUrl')}</label>
        <div className="row" style={{ gap: '8px', flexWrap: 'wrap' }}>
          <input
            id="ai-local-url"
            className="input"
            style={{ flex: 1, minWidth: '240px' }}
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder={DEFAULT_LOCAL_AI_URL}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={checking}
            onClick={() => void runCheck()}
          >
            {checking ? t('common.loading') : t('settings.ai.local.runCheck')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={saving}
            onClick={() => void saveLocalSettings()}
          >
            {t('common.save')}
          </button>
        </div>
        <p className="subtle">{t('settings.ai.local.dockerHint')}</p>
      </div>

      <label className="row" style={{ gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>
        <input
          type="checkbox"
          checked={visionDraft}
          onChange={(e) => setVisionDraft(e.target.checked)}
        />
        <span>{t('settings.ai.local.visionToggle')}</span>
      </label>

      <SecretKeyField
        id="ai-local-key"
        label={t('settings.ai.local.apiKeyOptional')}
        hintText={t('settings.ai.local.apiKeyHint')}
        state={apiKeyState}
        placeholder="optional-token"
        onSave={async (val) => {
          await update({ ai: { localApiKey: val } });
          push('success', t('settings.ai.keySaved'));
        }}
        onClear={async () => {
          await update({ ai: { localApiKey: null } });
          push('info', t('settings.ai.keyCleared'));
        }}
      />
    </div>
  );
}
