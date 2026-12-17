import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AiAnalyzeRequest, AiScopeType } from '@trading-journal/shared';
import { streamAi, ApiRequestError } from '../api/client';
import { useAiConversations } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { Markdown } from './Markdown';
import { cx } from '../utils/cx';
import styles from './AiChatThread.module.css';
import { AutoTextarea } from './AutoTextarea';

type AnalyzeParams = Pick<AiAnalyzeRequest, 'accountIds' | 'symbolRoot' | 'from' | 'to' | 'net'>;
type Turn = { role: 'user' | 'assistant'; content: string };

/**
 * A persisted, streaming follow-up chat for a scope. Grounded in the same data as the
 * analysis (server-side), it resumes the scope's latest conversation and streams
 * assistant replies as markdown.
 */
export function AiChatThread({
  scopeType,
  scopeKey,
  params,
  model,
  showTitle = true,
  emptyText,
}: {
  scopeType: AiScopeType;
  scopeKey: string;
  params: AnalyzeParams;
  model?: string;
  showTitle?: boolean;
  emptyText?: string;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const convos = useAiConversations(scopeType, scopeKey);
  const latest = convos.data?.[0];

  const [convId, setConvId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Turn[]>([]);
  const [seeded, setSeeded] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState<string | null>(null);

  // Reset when the scope changes (e.g. navigating trades).
  useEffect(() => {
    setConvId(null);
    setMsgs([]);
    setSeeded(false);
  }, [scopeType, scopeKey]);

  // Seed from the latest saved conversation once it loads.
  useEffect(() => {
    if (!seeded && latest) {
      setConvId(latest.id);
      setMsgs(latest.messages.map((m) => ({ role: m.role, content: m.content })));
      setSeeded(true);
    }
  }, [latest, seeded]);

  const submit = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    setMsgs((m) => [...m, { role: 'user', content: text }]);
    setBusy(true);
    setStreaming('');

    let acc = '';
    try {
      await streamAi(
        '/ai/chat/stream',
        { scopeType, scopeKey, conversationId: convId ?? undefined, message: text, model, ...params },
        (ev) => {
          if (ev.type === 'delta') {
            acc += ev.text;
            setStreaming(acc);
          } else if (ev.type === 'done') {
            setConvId(ev.id);
          } else if (ev.type === 'error') {
            push('error', f.message({ code: ev.code, data: ev.data ?? {} }));
          }
        },
      );
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('ai.error'));
    } finally {
      if (acc) setMsgs((m) => [...m, { role: 'assistant', content: acc }]);
      setStreaming(null);
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['aiConversations', scopeType, scopeKey] });
    }
  };

  return (
    <div className="stack">
      {showTitle && <h3 className={styles.aiChatTitle}>{t('ai.chat.title')}</h3>}
      <div className={cx(styles.aiChatLog, 'stack')}>
        {msgs.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className={cx(styles.aiChatMsg, styles.aiChatUser)}>
              {m.content}
            </div>
          ) : (
            <div key={i} className={cx(styles.aiChatMsg, styles.aiChatAssistant)}>
              <Markdown>{m.content}</Markdown>
            </div>
          ),
        )}
        {streaming !== null && (
          <div className={cx(styles.aiChatMsg, styles.aiChatAssistant)}>
            {streaming ? <Markdown>{streaming}</Markdown> : <span className="subtle">{t('ai.chat.thinking')}</span>}
          </div>
        )}
      </div>
      <form
        className={cx(styles.aiChatCompose, 'row')}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <AutoTextarea
          className={cx('input', styles.aiChatInput)}
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={t('ai.chat.placeholder')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <button className="btn btn-sm btn-primary" type="submit" disabled={busy || !input.trim()}>
          {busy ? t('ai.chat.sending') : t('ai.chat.send')}
        </button>
      </form>
    </div>
  );
}
