import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type CockpitAlertType,
  type LeakDto,
  type LeakStatus,
  type LeakSuggestionDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useFormat } from '../../hooks/useFormat';
import { useToast } from '../../state/ToastContext';
import { Pnl } from '../../components/values';
import { ErrorState, LoadingState } from '../../components/states';
import { cx } from '../../utils/cx';
import styles from './LeakRegisterPage.module.css';
import { InfoTip } from '../../components/InfoTip';
import { AutoTextarea } from '../../components/AutoTextarea';

const WINDOWS: Array<{ key: string; days: number | null }> = [
  { key: '30d', days: 30 },
  { key: '90d', days: 90 },
  { key: '1y', days: 365 },
  { key: 'all', days: null },
];

const STATUS_CLASS: Record<LeakStatus, string | undefined> = {
  open: styles.statusOpen,
  correcting: styles.statusCorrecting,
  fixed: styles.statusFixed,
  reopened: styles.statusReopened,
};

/** Localized short label for an alert type (or "Custom" for a manual leak). */
function useTypeLabel(): (type: CockpitAlertType | null) => string {
  const { t } = useTranslation();
  return (type) => t(`leaks.type.${type ?? 'custom'}`);
}

export function LeakRegisterPage(): JSX.Element {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [windowDays, setWindowDays] = useState<number | null>(90);
  const [newTitle, setNewTitle] = useState('');
  const { push } = useToast();
  const f = useFormat();

  const from = useMemo(
    () => (windowDays != null ? new Date(Date.now() - windowDays * 86_400_000).toISOString() : undefined),
    [windowDays],
  );

  const leaksQ = useQuery({ queryKey: ['leaks', windowDays], queryFn: () => api.getLeaks(from) });
  const suggQ = useQuery({ queryKey: ['leak-suggestions', windowDays], queryFn: () => api.getLeakSuggestions(from) });
  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ['leaks'] });
    void qc.invalidateQueries({ queryKey: ['leak-suggestions'] });
  };

  const adopt = useMutation({
    mutationFn: (body: { title: string; type?: CockpitAlertType | null }) => api.createLeak(body),
    onSuccess: () => {
      refresh();
      setNewTitle('');
    },
    onError: (err) => push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  if (leaksQ.isLoading) return <LoadingState />;
  if (leaksQ.isError || !leaksQ.data) return <ErrorState onRetry={() => leaksQ.refetch()} />;

  const leaks = leaksQ.data;
  const suggestions = suggQ.data ?? [];

  return (
    <div className="stack">
      {/* Window selector */}
      <div className={cx('card', styles.head)} data-tour="leaks-head">
        <span className={styles.headTitle}>
          {t('leaks.subtitle')} <InfoTip k="info.review.leaks.register" />
        </span>
        <span className="spacer" style={{ flex: 1 }} />
        <div className={styles.windowNav}>
          {WINDOWS.map((w) => (
            <button
              key={w.key}
              className={cx('btn', 'btn-sm', windowDays === w.days && 'btn-primary')}
              onClick={() => setWindowDays(w.days)}
            >
              {t(`leaks.window.${w.key}`)}
            </button>
          ))}
        </div>
      </div>

      {/* Suggestions — recurring patterns not yet tracked. */}
      {suggestions.length > 0 && (
        <div className={cx('card', styles.suggestions)} data-tour="leaks-suggestions">
          <div className="card-header">
            <h2>{t('leaks.suggestions.title')} <InfoTip k="info.review.leaks.suggestions" /></h2>
          </div>
          <div className="card-body stack">
            {suggestions.map((s) => (
              <SuggestionRow key={s.type} suggestion={s} onAdopt={adopt.mutate} pending={adopt.isPending} />
            ))}
          </div>
        </div>
      )}

      {/* Add a manual leak. */}
      <form
        data-tour="leaks-add"
        className={cx('card', styles.addRow)}
        onSubmit={(e) => {
          e.preventDefault();
          if (newTitle.trim()) adopt.mutate({ title: newTitle.trim() });
        }}
      >
        <input
          className="input"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder={t('leaks.add.placeholder')}
        />
        <button type="submit" className="btn btn-primary" disabled={!newTitle.trim() || adopt.isPending}>
          {t('leaks.add.button')}
        </button>
      </form>

      {/* The register. */}
      {leaks.length === 0 ? (
        <p className="subtle">{t('leaks.empty')}</p>
      ) : (
        leaks.map((leak) => <LeakCard key={leak.id} leak={leak} onChanged={refresh} />)
      )}
    </div>
  );
}

/** One recurring-pattern suggestion with its window cost + a one-click adopt. */
function SuggestionRow({
  suggestion,
  onAdopt,
  pending,
}: {
  suggestion: LeakSuggestionDto;
  onAdopt: (body: { title: string; type: CockpitAlertType }) => void;
  pending: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const typeLabel = useTypeLabel();
  const cur = suggestion.currency ?? 'USD';
  const label = typeLabel(suggestion.type);
  return (
    <div className={styles.suggestionRow}>
      <span className={styles.typeBadge}>{label}</span>
      <span className={styles.suggestionMeta}>
        <Pnl value={suggestion.costUsd} currency={cur} /> · {t('leaks.occurrences', { count: suggestion.occurrences })}
      </span>
      <span className="spacer" style={{ flex: 1 }} />
      <button className="btn btn-sm" disabled={pending} onClick={() => onAdopt({ title: label, type: suggestion.type })}>
        {t('leaks.suggestions.track')}
      </button>
    </div>
  );
}

/** One tracked leak: cost, lifecycle status, editable title + correction, and actions. */
function LeakCard({ leak, onChanged }: { leak: LeakDto; onChanged: () => void }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const typeLabel = useTypeLabel();
  const cur = leak.currency ?? 'USD';
  const [title, setTitle] = useState(leak.title);
  const [correction, setCorrection] = useState(leak.correction ?? '');

  useEffect(() => {
    setTitle(leak.title);
    setCorrection(leak.correction ?? '');
  }, [leak.id, leak.title, leak.correction]);

  const onError = (err: unknown): void =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));
  const save = useMutation({
    mutationFn: (body: Parameters<typeof api.updateLeak>[1]) => api.updateLeak(leak.id, body),
    onSuccess: onChanged,
    onError,
  });
  const del = useMutation({ mutationFn: () => api.deleteLeak(leak.id), onSuccess: onChanged, onError });

  return (
    <div className={cx('card', styles.leakCard)}>
      <div className={styles.leakHead}>
        <span className={styles.typeBadge}>{typeLabel(leak.type)}</span>
        <input
          className={cx('input', styles.titleInput)}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title.trim() !== leak.title && save.mutate({ title: title.trim() })}
          aria-label={t('leaks.title')}
        />
        <span className={cx(styles.statusPill, STATUS_CLASS[leak.status])}>{t(`leaks.status.${leak.status}`)}</span>
        <button className={styles.deleteBtn} aria-label={t('leaks.action.delete')} onClick={() => del.mutate()}>
          ×
        </button>
      </div>

      <div className={styles.leakMeta}>
        <span className={styles.cost}>
          <Pnl value={leak.costUsd} currency={cur} />
        </span>
        <span className="subtle">· {t('leaks.occurrences', { count: leak.occurrences })}</span>
        {leak.lastOccurrenceAt && (
          <span className="subtle">· {t('leaks.lastSeen', { date: f.dateTime(leak.lastOccurrenceAt) })}</span>
        )}
      </div>

      <AutoTextarea
        className="input"
        rows={2}
        value={correction}
        onChange={(e) => setCorrection(e.target.value)}
        onBlur={() => correction.trim() !== (leak.correction ?? '') && save.mutate({ correction: correction.trim() || null })}
        placeholder={t('leaks.correction.placeholder')}
      />

      <div className={styles.actions}>
        {leak.status !== 'fixed' && (
          <button className="btn btn-sm" disabled={save.isPending} onClick={() => save.mutate({ status: 'fixed' })}>
            {t('leaks.action.markFixed')}
          </button>
        )}
        {(leak.status === 'fixed' || leak.status === 'reopened') && (
          <button
            className="btn btn-sm"
            disabled={save.isPending}
            onClick={() => save.mutate({ status: leak.status === 'fixed' ? 'reopened' : 'correcting' })}
          >
            {leak.status === 'fixed' ? t('leaks.action.reopen') : t('leaks.action.rework')}
          </button>
        )}
        {leak.status === 'fixed' && leak.verifiedFixedAt && (
          <span className="subtle">{t('leaks.verifiedAt', { date: f.dateTime(leak.verifiedFixedAt) })}</span>
        )}
      </div>
    </div>
  );
}
