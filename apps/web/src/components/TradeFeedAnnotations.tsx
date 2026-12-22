import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TradeScreenshotDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { VoiceNoteButton } from './VoiceNoteButton';
import { cx } from '../utils/cx';
import styles from './TradeFeedAnnotations.module.css';
import { AutoTextarea } from './AutoTextarea';

/**
 * Inline per-trade annotations for the Cockpit live feed — without leaving the page:
 *  • a mic button that records → transcribes → opens a confirm modal to save a note,
 *  • an image attach control (paste ⌘V / drag-drop / browse) that uploads a screenshot,
 *  • a thumbnail strip of attached screenshots (click to expand in a lightbox).
 * All writes reuse the trade annotation endpoints; `onSaved` refreshes the session.
 */
export type FeedScreenshot = TradeScreenshotDto & { tradeId?: string };

export function TradeFeedAnnotations({
  tradeId,
  screenshots,
  noteCount,
  onSaved,
}: {
  tradeId: string;
  screenshots: FeedScreenshot[];
  noteCount: number;
  onSaved: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  // Voice-note confirm modal: null = closed, else the (editable) transcript draft.
  const [draft, setDraft] = useState<string | null>(null);
  const [imageOpen, setImageOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<FeedScreenshot | null>(null);

  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const addNote = useMutation({
    mutationFn: (body: string) => api.addNote(tradeId, body),
    onSuccess: () => {
      setDraft(null);
      push('success', t('cockpit.feed.noteSaved'));
      onSaved();
    },
    onError: onErr,
  });
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadScreenshot(tradeId, file),
    onSuccess: () => onSaved(),
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (shot: FeedScreenshot) => api.deleteScreenshot(shot.tradeId ?? tradeId, shot.id),
    onSuccess: () => onSaved(),
    onError: onErr,
  });

  const uploadImages = (files: Iterable<File>): void => {
    for (const file of files) if (file.type.startsWith('image/')) upload.mutate(file);
  };

  // While THIS row's image zone is open, capture pasted images. Scoping the listener
  // to the open zone keeps paste unambiguous across the many rows in the feed.
  useEffect(() => {
    if (!imageOpen) return;
    const onPaste = (e: ClipboardEvent): void => {
      const files = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter((file): file is File => file !== null);
      if (files.length === 0) return;
      e.preventDefault();
      uploadImages(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageOpen, tradeId]);

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setDragOver(false);
    uploadImages(e.dataTransfer.files);
  };

  return (
    <div className={styles.annotations}>
      <div className={styles.actions}>
        <VoiceNoteButton onTranscribed={(text) => setDraft(text)} />
        <button
          type="button"
          className={cx('btn', 'btn-sm', styles.imgBtn, imageOpen && styles.imgBtnOn)}
          onClick={() => setImageOpen((o) => !o)}
          aria-expanded={imageOpen}
        >
          <span aria-hidden>📎</span>
          {t('cockpit.feed.addImage')}
        </button>
        {noteCount > 0 && (
          <span className={cx('subtle', styles.noteCount)} title={t('cockpit.feed.noteCount', { count: noteCount })}>
            <span aria-hidden>📝</span> {noteCount}
          </span>
        )}
      </div>

      {imageOpen && (
        <div
          className={cx(styles.dropzone, dragOver && styles.over)}
          data-dropzone="image"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={onDrop}
        >
          {upload.isPending ? t('detail.screenshots.uploading') : t('cockpit.feed.imageDropHint')}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) uploadImages(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      )}

      {screenshots.length > 0 && (
        <div className={styles.thumbs}>
          {screenshots.map((s) => (
            <button
              key={s.id}
              type="button"
              className={styles.thumb}
              onClick={() => setLightbox(s)}
              title={s.caption ?? s.originalName}
              aria-label={s.caption ?? s.originalName}
            >
              <img src={api.screenshotUrl(s.tradeId ?? tradeId, s.id)} alt={s.caption ?? s.originalName} loading="lazy" />
            </button>
          ))}
        </div>
      )}

      {draft !== null && (
        <NoteConfirmModal
          text={draft}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => {
            const body = draft.trim();
            if (body) addNote.mutate(body);
          }}
          saving={addNote.isPending}
        />
      )}

      {lightbox && (
        <div className={styles.lightbox} onClick={() => setLightbox(null)} role="dialog" aria-modal="true">
          <div className={styles.lightboxInner} onClick={(e) => e.stopPropagation()}>
            <img src={api.screenshotUrl(lightbox.tradeId ?? tradeId, lightbox.id)} alt={lightbox.caption ?? lightbox.originalName} />
            <div className={styles.lightboxBar}>
              <span className="subtle">{lightbox.caption ?? lightbox.originalName}</span>
              <span className="spacer" style={{ flex: 1 }} />
              <button
                className="btn btn-sm btn-danger"
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate(lightbox);
                  setLightbox(null);
                }}
              >
                {t('actions.delete')}
              </button>
              <button className="btn btn-sm" onClick={() => setLightbox(null)}>
                {t('actions.close')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Confirm/edit a transcribed voice note before saving it to the trade. */
function NoteConfirmModal({
  text,
  onChange,
  onCancel,
  onSave,
  saving,
}: {
  text: string;
  onChange: (text: string) => void;
  onCancel: () => void;
  onSave: () => void;
  saving: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const ref = useRef<HTMLTextAreaElement>(null);

  // Focus the field (cursor at end) and let Escape cancel / ⌘↵ save.
  useEffect(() => {
    const el = ref.current;
    if (el) {
      el.focus();
      el.selectionStart = el.selectionEnd = el.value.length;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className={styles.modalOverlay} role="dialog" aria-modal="true" onClick={onCancel}>
      <div className={cx('card', styles.modalCard)} onClick={(e) => e.stopPropagation()}>
        <div className="card-header">
          <h2>{t('cockpit.feed.confirmNote')}</h2>
        </div>
        <div className="card-body stack">
          <AutoTextarea
            ref={ref}
            className="input"
            rows={5}
            value={text}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t('detail.notes.placeholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim() && !saving) onSave();
            }}
          />
          <div className="row">
            <span className="spacer" style={{ flex: 1 }} />
            <button className="btn btn-sm" onClick={onCancel}>
              {t('actions.cancel')}
            </button>
            <button className="btn btn-sm btn-primary" disabled={!text.trim() || saving} onClick={onSave}>
              {t('detail.notes.add')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
