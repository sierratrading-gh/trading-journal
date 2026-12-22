import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DecisionSiblingScreenshotDto, TradeScreenshotDto } from '@trading-journal/shared';
import { usePrivacy } from '../state/PrivacyContext';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import styles from './TradeScreenshotsCard.module.css';

/**
 * A trade's chart screenshots. The whole body is a dropzone — drag & drop, paste
 * from the clipboard, or click to browse (no explicit upload button). Images can
 * be captioned, opened in a lightbox, and deleted.
 */
export function TradeScreenshotsCard({
  tradeId,
  screenshots,
  siblingScreenshots = [],
}: {
  tradeId: string;
  screenshots: TradeScreenshotDto[];
  /** Read-only screenshots from other members of this trade's decision. */
  siblingScreenshots?: DecisionSiblingScreenshotDto[];
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { maskAccount } = usePrivacy();
  const [siblingLightbox, setSiblingLightbox] = useState<DecisionSiblingScreenshotDto | null>(null);
  const queryClient = useQueryClient();
  const { push } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [lightbox, setLightbox] = useState<TradeScreenshotDto | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['trade', tradeId] });
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const upload = useMutation({
    mutationFn: (file: File) => api.uploadScreenshot(tradeId, file),
    onSuccess: () => void invalidate(),
    onError: onErr,
  });
  const caption = useMutation({
    mutationFn: (v: { id: string; caption: string | null }) =>
      api.updateScreenshotCaption(tradeId, v.id, v.caption),
    onSuccess: () => void invalidate(),
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteScreenshot(tradeId, id),
    onSuccess: () => void invalidate(),
    onError: onErr,
  });

  const uploadImages = (files: Iterable<File>) => {
    for (const file of files) if (file.type.startsWith('image/')) upload.mutate(file);
  };

  // Paste an image anywhere on the trade view to attach it as a screenshot. Text
  // pastes (e.g. into the notes field) carry no image items and are ignored.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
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
  }, [tradeId]);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    uploadImages(e.dataTransfer.files);
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('detail.screenshots.title')}</h2>
        {upload.isPending && <span className="subtle">{t('detail.screenshots.uploading')}</span>}
      </div>
      <div
        className={cx('card-body', styles.screenshotDropzone, dragOver && styles.over)}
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
        {screenshots.length > 0 && (
          <div className={styles.screenshotGrid}>
            {screenshots.map((s) => (
              <figure key={s.id} className={styles.screenshot} onClick={(e) => e.stopPropagation()}>
                <button className={styles.screenshotThumb} onClick={() => setLightbox(s)}>
                  <img src={api.screenshotUrl(tradeId, s.id)} alt={s.caption ?? s.originalName} loading="lazy" />
                </button>
                <figcaption>
                  <span className="subtle">{s.caption ?? s.originalName}</span>
                  <div className={styles.screenshotActions}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        const next = window.prompt(t('detail.screenshots.captionPrompt'), s.caption ?? '');
                        if (next !== null) caption.mutate({ id: s.id, caption: next.trim() || null });
                      }}
                    >
                      {t('detail.screenshots.caption')}
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => remove.mutate(s.id)}
                      disabled={remove.isPending}
                    >
                      {t('actions.delete')}
                    </button>
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        {siblingScreenshots.length > 0 && (
          <div className="stack" onClick={(e) => e.stopPropagation()}>
            <span className="subtle">{t('detail.decision.annotations')}</span>
            <div className={styles.screenshotGrid}>
              {siblingScreenshots.map((sc) => (
                <figure key={sc.id} className={styles.screenshot}>
                  <button className={styles.screenshotThumb} onClick={() => setSiblingLightbox(sc)}>
                    <img
                      src={api.screenshotUrl(sc.tradeId, sc.id)}
                      alt={sc.caption ?? sc.originalName}
                      loading="lazy"
                    />
                  </button>
                  <figcaption>
                    <span className="subtle">
                      {maskAccount(sc.accountIdentifier)}
                      {sc.caption ? ` · ${sc.caption}` : ''}
                    </span>
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        )}
        <div className={cx(styles.screenshotDrophint, 'subtle')}>{t('detail.screenshots.dropHint')}</div>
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
      {siblingLightbox && (
        <div className={styles.lightbox} onClick={() => setSiblingLightbox(null)} role="dialog" aria-modal="true">
          <img
            src={api.screenshotUrl(siblingLightbox.tradeId, siblingLightbox.id)}
            alt={siblingLightbox.caption ?? siblingLightbox.originalName}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
      {lightbox && (
        <div className={styles.lightbox} onClick={() => setLightbox(null)} role="dialog" aria-modal="true">
          <img
            src={api.screenshotUrl(tradeId, lightbox.id)}
            alt={lightbox.caption ?? lightbox.originalName}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
