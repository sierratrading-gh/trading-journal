import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DecisionSiblingNoteDto, TradeNoteDto } from '@trading-journal/shared';
import { usePrivacy } from '../state/PrivacyContext';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { VoiceNoteButton } from './VoiceNoteButton';
import { cx } from '../utils/cx';
import styles from './notes.module.css';
import { AutoTextarea } from './AutoTextarea';

/**
 * Timestamped journal notes on a trade — a chronological log (oldest first) with
 * the composer pinned at the bottom, like a chat thread. Edit/delete per note.
 */
export function TradeNotesCard({
  tradeId,
  notes,
  siblingNotes = [],
}: {
  tradeId: string;
  notes: TradeNoteDto[];
  /** Read-only notes from other members of this trade's decision (copy-fleet read-through). */
  siblingNotes?: DecisionSiblingNoteDto[];
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount } = usePrivacy();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');

  // The API returns notes newest-first; show them oldest→newest so the log reads
  // top-to-bottom and the newest sits just above the composer.
  const ordered = [...notes].reverse();

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['trade', tradeId] });
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const add = useMutation({
    mutationFn: (body: string) => api.addNote(tradeId, body),
    onSuccess: () => {
      setDraft('');
      void invalidate();
    },
    onError: onErr,
  });
  const edit = useMutation({
    mutationFn: (v: { id: string; body: string }) => api.updateNote(tradeId, v.id, v.body),
    onSuccess: () => {
      setEditingId(null);
      void invalidate();
    },
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteNote(tradeId, id),
    onSuccess: () => void invalidate(),
    onError: onErr,
  });

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('detail.notes.title')}</h2>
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

        {siblingNotes.length > 0 && (
          <div className="stack">
            <span className="subtle">{t('detail.decision.annotations')}</span>
            <ul className={styles.noteList}>
              {[...siblingNotes].reverse().map((n) => (
                <li key={n.id} className={styles.noteItem}>
                  <div className={styles.noteMeta}>
                    <span className="subtle">
                      {maskAccount(n.accountIdentifier)} · {f.dateTime(n.createdAt)}
                    </span>
                  </div>
                  <p className={styles.noteBody}>{n.body}</p>
                </li>
              ))}
            </ul>
          </div>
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
            placeholder={t('detail.notes.placeholder')}
          />
          <div className={styles.noteAddActions}>
            <VoiceNoteButton onTranscribed={(text) => setDraft((d) => (d.trim() ? `${d.trim()} ${text}` : text))} />
            <div className="spacer" style={{ flex: 1 }} />
            <button className="btn btn-sm btn-primary" type="submit" disabled={!draft.trim() || add.isPending}>
              {t('detail.notes.add')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
