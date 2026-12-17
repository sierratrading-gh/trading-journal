import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AiTagSuggestionDto, TagDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { cx } from '../utils/cx';
import styles from './tagPicker.module.css';

/**
 * AI tag/setup suggestions (propose-and-confirm). Fetches the model's picks for a
 * trade and shows them as one-click chips — the trader accepts each; nothing is auto-applied.
 * Hidden when AI isn't configured. Applying a tag unions it into the trade's tags; applying the
 * setup assigns the playbook (no rule checks — the trader ticks those on the playbook card).
 */
export function SuggestTagsButton({
  tradeId,
  selectedTagIds,
  onApplied,
}: {
  tradeId: string;
  selectedTagIds: string[];
  onApplied?: () => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sug, setSug] = useState<AiTagSuggestionDto | null>(null);

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['trade', tradeId] });
    onApplied?.();
  };
  const onErr = (err: unknown): void =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const setTags = useMutation({
    mutationFn: (tagIds: string[]) => api.setTradeTags(tradeId, tagIds),
    onSuccess: refresh,
    onError: onErr,
  });
  const setPlaybook = useMutation({
    mutationFn: (playbookId: string) => api.setTradePlaybook(tradeId, { playbookId, checks: [] }),
    onSuccess: refresh,
    onError: onErr,
  });

  if (!settings.aiConfigured) return null;

  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      const s = await api.suggestTradeTags(tradeId);
      setSug(s);
      setOpen(true);
    } catch (err) {
      onErr(err);
    } finally {
      setBusy(false);
    }
  };

  const applyTag = (tag: TagDto): void => setTags.mutate([...new Set([...selectedTagIds, tag.id])]);
  const nothing = sug && !sug.strategyTags.length && !sug.emotionTags.length && !sug.playbook;

  const chip = (tag: TagDto, applied: boolean): JSX.Element => (
    <button
      key={tag.id}
      type="button"
      className={cx(styles.tagAddOption, applied && styles.on)}
      onClick={() => !applied && applyTag(tag)}
      disabled={applied || setTags.isPending}
      aria-pressed={applied}
    >
      <span className={styles.tagDot} style={{ backgroundColor: tag.color ?? 'var(--color-text-subtle)' }} />
      <span>{tag.name}</span>
      <span aria-hidden>{applied ? '✓' : '+'}</span>
    </button>
  );

  return (
    <div className={styles.tagAdd}>
      <button
        type="button"
        className={styles.tagAddBtn}
        onClick={() => (open ? setOpen(false) : void run())}
        disabled={busy}
        aria-label={t('detail.tags.suggest')}
        title={t('detail.tags.suggest')}
      >
        <span aria-hidden>{busy ? '…' : '✨'}</span>
      </button>
      {open && sug && (
        <div className={cx(styles.tagAddPanel, styles.tagAddPanelStart, 'card')}>
          {nothing ? (
            <span className={cx('subtle', styles.tagAddEmpty)}>{t('detail.tags.suggestNone')}</span>
          ) : (
            <>
              {sug.rationale && <p className={cx('subtle', styles.tagAddEmpty)}>{sug.rationale}</p>}
              {sug.strategyTags.map((tag) => chip(tag, selectedTagIds.includes(tag.id)))}
              {sug.emotionTags.map((tag) => chip(tag, selectedTagIds.includes(tag.id)))}
              {sug.playbook && (
                <button
                  type="button"
                  className={styles.tagAddOption}
                  onClick={() => setPlaybook.mutate(sug.playbook!.id)}
                  disabled={setPlaybook.isPending}
                >
                  <span className={styles.tagDot} style={{ backgroundColor: sug.playbook.color ?? 'var(--color-text-subtle)' }} />
                  <span>{t('detail.tags.suggestSetup', { name: sug.playbook.name })}</span>
                  <span aria-hidden>+</span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
