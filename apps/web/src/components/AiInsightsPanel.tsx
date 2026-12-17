import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AiAnalyzeRequest, AiScopeType } from '@trading-journal/shared';
import { streamAi, ApiRequestError } from '../api/client';
import { useAiAnalyses, useAiModels } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { AiAnalysisCard } from './AiAnalysisCard';
import { AiChatThread } from './AiChatThread';
import { ModelSplitButton } from './ModelSplitButton';
import { Markdown } from './Markdown';
import { EmptyState, ErrorState, LoadingState } from './states';
import { cx } from '../utils/cx';
import styles from './AiInsightsPanel.module.css';

/** The filter fields an analyze request needs beyond scopeType/scopeKey. */
type AnalyzeParams = Pick<AiAnalyzeRequest, 'accountIds' | 'symbolRoot' | 'from' | 'to' | 'net'>;

/**
 * The "Analyze with AI" surface, reused across trade / day / account / report. Holds
 * the trigger (with an optional per-analysis model picker), streams the analysis live
 * as markdown, and shows the saved history. Hidden when no AI provider is configured.
 */
export function AiInsightsPanel({
  scopeType,
  scopeKey,
  params,
  screenshotCount,
}: {
  scopeType: AiScopeType;
  scopeKey: string;
  params: AnalyzeParams;
  /** Number of chart screenshots attached to this scope (used to warn on non-vision models). */
  screenshotCount?: number;
}): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const analyses = useAiAnalyses(scopeType, scopeKey, settings.aiConfigured);
  const modelsQuery = useAiModels(settings.aiConfigured);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [model, setModel] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState<string | null>(null);

  useEffect(() => setSelectedId(null), [scopeType, scopeKey]);

  if (!settings.aiConfigured) return null;

  const list = analyses.data ?? [];
  const selected = list.find((a) => a.id === selectedId) ?? list[0];
  const hasAny = list.length > 0;

  const modelOptions = modelsQuery.data?.models ?? [];
  const selectedModel = model ?? modelsQuery.data?.defaultModel ?? '';
  const selectedModelInfo = modelOptions.find((m) => m.id === selectedModel);
  const showNoVisionWarning =
    scopeType === 'trade' && selectedModelInfo !== undefined && !selectedModelInfo.vision;

  const runWith = async (useModel: string, force: boolean) => {
    setBusy(true);
    setStreamText('');
    try {
      await streamAi('/ai/analyze/stream', { scopeType, scopeKey, ...params, model: useModel, force }, (ev) => {
        if (ev.type === 'delta') setStreamText((prev) => (prev ?? '') + ev.text);
        else if (ev.type === 'done') {
          setSelectedId(ev.id);
          void queryClient.invalidateQueries({ queryKey: ['aiAnalyses', scopeType, scopeKey] });
        } else if (ev.type === 'error') {
          push('error', f.message({ code: ev.code, data: ev.data ?? {} }));
        }
      });
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('ai.error'));
    } finally {
      setBusy(false);
      setStreamText(null);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('ai.title')}</h2>
        <div className="spacer" style={{ flex: 1 }} />
        {modelOptions.length > 1 ? (
          <ModelSplitButton
            models={modelOptions}
            selectedModel={selectedModel}
            label={hasAny ? t('ai.reanalyze') : t('ai.analyze')}
            busy={busy}
            disabled={!scopeKey}
            onRun={() => void runWith(selectedModel, hasAny)}
            onPickModel={(id) => {
              setModel(id);
              void runWith(id, false);
            }}
          />
        ) : (
          <button
            className="btn btn-sm btn-primary"
            onClick={() => void runWith(selectedModel, hasAny)}
            disabled={busy || !scopeKey}
          >
            {busy ? t('ai.analyzing') : hasAny ? t('ai.reanalyze') : t('ai.analyze')}
          </button>
        )}
      </div>
      <div className="card-body stack">
        {showNoVisionWarning && (
          <p className="callout-warning" role="status">
            {screenshotCount && screenshotCount > 0
              ? t('ai.noVisionWarningWithCount', {
                  model: selectedModelInfo.label,
                  count: screenshotCount,
                })
              : t('ai.noVisionWarning', { model: selectedModelInfo.label })}
          </p>
        )}
        {busy ? (
          streamText ? (
            <div>
              <Markdown>{streamText}</Markdown>
            </div>
          ) : (
            <LoadingState />
          )
        ) : analyses.isError ? (
          <ErrorState onRetry={() => void analyses.refetch()} />
        ) : selected ? (
          <>
            {list.length > 1 && (
              <div className={cx(styles.aiHistory, 'row')}>
                <span className="subtle">{t('ai.history')}:</span>
                {list.map((a, i) => (
                  <button
                    key={a.id}
                    className={`btn btn-sm ${a.id === selected.id ? 'active' : ''}`}
                    onClick={() => setSelectedId(a.id)}
                  >
                    {i === 0 ? t('ai.latest') : f.dateTime(a.createdAt)}
                  </button>
                ))}
              </div>
            )}
            <AiAnalysisCard analysis={selected} />
          </>
        ) : (
          <EmptyState compact message={t('ai.empty')} />
        )}

        <div className={styles.aiDivider} />
        <AiChatThread scopeType={scopeType} scopeKey={scopeKey} params={params} model={selectedModel || undefined} />

        <p className={cx(styles.aiDisclaimer, 'subtle')}>{t('ai.disclaimer')}</p>
      </div>
    </div>
  );
}
