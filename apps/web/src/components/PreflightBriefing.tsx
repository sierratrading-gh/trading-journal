import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { streamAi, ApiRequestError } from '../api/client';
import { useAiAnalyses, useAiModels } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { Markdown } from './Markdown';
import { ListenButton } from './ListenButton';
import { LoadingState } from './states';

/**
 * The pre-market briefing, shown as the first pre-flight step. A forward-looking
 * game plan grounded in the trader's recent form, open leaks, recurring tilt patterns and
 * today's calendar — generated once per day (cached server-side) and auto-run on first open
 * when AI is configured. Deliberately lighter than the full insights panel: no chat, no history.
 */
export function PreflightBriefing({ tradingDate }: { tradingDate: string }): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const f = useFormat();
  const { push } = useToast();
  const queryClient = useQueryClient();

  const analyses = useAiAnalyses('preflight', tradingDate, settings.aiConfigured);
  const models = useAiModels(settings.aiConfigured);
  const [busy, setBusy] = useState(false);
  const [streamText, setStreamText] = useState<string | null>(null);
  const autoTried = useRef(false);

  const list = analyses.data ?? [];
  const latest = list[0];
  const defaultModel = models.data?.defaultModel ?? '';

  const run = async (force: boolean): Promise<void> => {
    if (!defaultModel) return;
    setBusy(true);
    setStreamText('');
    try {
      await streamAi(
        '/ai/analyze/stream',
        { scopeType: 'preflight', scopeKey: tradingDate, accountIds: [], model: defaultModel, force },
        (ev) => {
          if (ev.type === 'delta') setStreamText((prev) => (prev ?? '') + ev.text);
          else if (ev.type === 'done') void queryClient.invalidateQueries({ queryKey: ['aiAnalyses', 'preflight', tradingDate] });
          else if (ev.type === 'error') push('error', f.message({ code: ev.code, data: ev.data ?? {} }));
        },
      );
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('ai.error'));
    } finally {
      setBusy(false);
      setStreamText(null);
    }
  };

  // Auto-generate once per mount when configured and nothing is cached for today yet.
  useEffect(() => {
    if (settings.aiConfigured && !analyses.isLoading && list.length === 0 && !busy && defaultModel && !autoTried.current) {
      autoTried.current = true;
      void run(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.aiConfigured, analyses.isLoading, list.length, defaultModel]);

  if (!settings.aiConfigured) {
    return <p className="subtle">{t('cockpit.preflight.briefing.noAi')}</p>;
  }

  return (
    <div className="stack">
      {busy ? (
        streamText ? <Markdown>{streamText}</Markdown> : <LoadingState />
      ) : latest ? (
        <>
          <Markdown>{latest.content ?? latest.summary ?? ''}</Markdown>
          <div className="row" style={{ alignItems: 'center', gap: 'var(--space-2)' }}>
            <ListenButton text={latest.content ?? latest.summary ?? ''} />
            <button className="btn btn-sm" onClick={() => void run(true)} disabled={busy}>
              {t('cockpit.preflight.briefing.refresh')}
            </button>
          </div>
        </>
      ) : (
        <div className="stack">
          <p className="subtle">{t('cockpit.preflight.briefing.intro')}</p>
          <div className="row">
            <button className="btn btn-sm btn-primary" onClick={() => void run(false)} disabled={busy || !defaultModel}>
              {t('cockpit.preflight.briefing.generate')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
