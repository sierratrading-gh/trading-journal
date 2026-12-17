import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DayNoteDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { VoiceNoteButton } from './VoiceNoteButton';
import { cx } from '../utils/cx';
import styles from './notes.module.css';
import { AutoTextarea } from './AutoTextarea';

/**
 * Per-day journal notes on the Calendar Day view — a chronological log with the
 * composer pinned at the bottom, mirroring {@link TradeNotesCard}. Day notes are
 * logged per calendar day (shared across accounts), independent of trades, so this
 * renders even on a no-trade day. The mic dictates straight into the composer.
 */
export function DayNotesCard({
  date,
  notes,
  onMutated,
}: {
  date: string;
  notes: DayNoteDto[];
  /** Called after a successful add/edit/delete — lets a host (e.g. the Cockpit) refresh its own query. */
  onMutated?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');

  // The API returns notes newest-first; show oldest→newest so the newest sits
  // just above the composer (same convention as the trade notes log).
  const ordered = [...notes].reverse();

  // Day query key is ['calendarDay', date, accounts]; prefix-invalidate all of them, then
  // let the host refresh whatever query feeds `notes` here (the Cockpit session, say).
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['calendarDay', date] });
    onMutated?.();
  };
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const add = useMutation({
    mutationFn: (body: string) => api.addDayNote(date, body),
    onSuccess: () => {
      setDraft('');
      void invalidate();
    },
    onError: onErr,
  });
  const edit = useMutation({
    mutationFn: (v: { id: string; body: string }) => api.updateDayNote(date, v.id, v.body),
    onSuccess: () => {
      setEditingId(null);
      void invalidate();
    },
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDayNote(date, id),
    onSuccess: () => void invalidate(),
    onError: onErr,
  });

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('calendar.day.notes')}</h2>
      </div>
      <div className="card-body stack">
        {ordered.length > 0 && (
          <ul className={styles.noteList}>
            {ordered.map((n) => (
              <li key={n.id} className={styles.noteItem}>
                <div className={styles.noteMeta}>
                  <span className="subtle">{f.dateTime(n.createdAt)}</span>
                  <div className="spacer" style={{ flex: 1 }} />
                  {editingId !== n.id && (
                    <>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          setEditingId(n.id);
                          setEditBody(n.body);
                        }}
                      >
                        {t('actions.edit')}
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => remove.mutate(n.id)}
                        disabled={remove.isPending}
                      >
                        {t('actions.delete')}
                      </button>
                    </>
                  )}
                </div>
                {editingId === n.id ? (
                  <div className="stack">
                    <AutoTextarea
                      className={cx('input', styles.noteInput)}
                      rows={3}
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                    />
                    <div className="row">
                      <button
                        className="btn btn-sm btn-primary"
                        onClick={() => editBody.trim() && edit.mutate({ id: n.id, body: editBody.trim() })}
                        disabled={!editBody.trim() || edit.isPending}
                      >
                        {t('actions.save')}
                      </button>
                      <button className="btn btn-sm" onClick={() => setEditingId(null)}>
                        {t('actions.cancel')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className={styles.noteBody}>{n.body}</p>
                )}
              </li>
            ))}
          </ul>
        )}

        <form
          className={styles.noteAdd}
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) add.mutate(draft.trim());
          }}
        >
          <AutoTextarea
            className={cx('input', styles.noteInput)}
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('calendar.day.notes.placeholder')}
          />
          <div className={styles.noteAddActions}>
            <VoiceNoteButton onTranscribed={(text) => setDraft((d) => (d.trim() ? `${d.trim()} ${text}` : text))} />
            <div className="spacer" style={{ flex: 1 }} />
            <button className="btn btn-sm btn-primary" type="submit" disabled={!draft.trim() || add.isPending}>
              {t('calendar.day.notes.add')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
