import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import styles from './DailyIntention.module.css';
import { AutoTextarea } from './AutoTextarea';

/**
 * The trader's single intention for the day — one skill / emotion / improvement to
 * work on (their "north star"). Stored on the day plan (`DayPlan.intention`) keyed by
 * the display-tz calendar day, shared across accounts. Set in the Cockpit pre-flight,
 * editable here, and surfaced as a persistent reminder.
 *
 * Two presentations off the same data + save path:
 *  - `card`   — a journal card on the Calendar Day view (fed by `CalendarDayDto.plan`).
 *  - `banner` — a sticky accent reminder pinned at the top of the live Cockpit
 *               (fed by `CockpitSessionDto.plan`).
 *
 * Saving writes only `intention` (a partial day-plan upsert), so it never clobbers the
 * bias / levels / cap the pre-flight set. Both day + session queries are invalidated so
 * the two surfaces stay in lock-step.
 */
export function DailyIntention({
  date,
  intention,
  variant,
  onMutated,
}: {
  date: string;
  intention: string | null;
  variant: 'card' | 'banner';
  /** Called after a successful save — lets a host refresh its own query (e.g. the Cockpit session). */
  onMutated?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(intention ?? '');

  // Re-seed when the server copy changes (another save, a session switch, etc.).
  useEffect(() => {
    setDraft(intention ?? '');
  }, [intention]);

  const hasValue = (intention ?? '').trim().length > 0;

  const save = useMutation({
    mutationFn: (value: string | null) => api.upsertDayPlan(date, { intention: value }),
    onSuccess: () => {
      setEditing(false);
      // The intention lives on the day plan, surfaced by both the Calendar-day and
      // Cockpit-session payloads — refresh both so the card and the banner agree.
      void queryClient.invalidateQueries({ queryKey: ['calendarDay', date] });
      void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
      push('success', t('cockpit.intention.saved'));
      onMutated?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (): void => save.mutate(draft.trim() ? draft.trim() : null);
  const cancel = (): void => {
    setDraft(intention ?? '');
    setEditing(false);
  };

  const editor = (
    <div className={styles.editor}>
      <AutoTextarea
        className={cx('input', styles.input)}
        rows={variant === 'banner' ? 2 : 3}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={t('cockpit.intention.placeholder')}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- focus the field the user just opened
        autoFocus
      />
      <div className="row">
        <button className="btn btn-sm btn-primary" type="button" onClick={submit} disabled={save.isPending}>
          {t('actions.save')}
        </button>
        <button className="btn btn-sm" type="button" onClick={cancel} disabled={save.isPending}>
          {t('actions.cancel')}
        </button>
      </div>
    </div>
  );

  // Right-aligned control that opens the editor; label depends on whether one is set.
  const editButton = !editing && (
    <button className="btn btn-sm" type="button" onClick={() => setEditing(true)}>
      {hasValue ? t('actions.edit') : t('cockpit.intention.prompt')}
    </button>
  );

  if (variant === 'banner') {
    return (
      <div className={cx('card', styles.bar)} aria-label={t('cockpit.intention.title')}>
        <span className={styles.icon} aria-hidden>
          🎯
        </span>
        <div className={styles.barMain}>
          <span className={styles.eyebrow}>{t('cockpit.intention.title')}</span>
          {editing ? (
            editor
          ) : hasValue ? (
            <p className={styles.text}>{intention}</p>
          ) : (
            <span className={styles.empty}>{t('cockpit.intention.empty')}</span>
          )}
        </div>
        {editButton}
      </div>
    );
  }

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.intention.title')}</h2>
        <span className="spacer" style={{ flex: 1 }} />
        {editButton}
      </div>
      <div className="card-body">
        {editing ? (
          editor
        ) : hasValue ? (
          <p className={styles.text}>{intention}</p>
        ) : (
          <p className="subtle">{t('cockpit.intention.empty')}</p>
        )}
      </div>
    </div>
  );
}
