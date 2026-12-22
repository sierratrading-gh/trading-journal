import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useToast } from '../state/ToastContext';
import { ImportWizard } from './ImportWizard';
import styles from './GlobalCsvDropOverlay.module.css';

const CSV_EXTENSION_RE = /\.(csv|txt|tsv|xml|html|htm|xlsx)$/i;
const HAS_EXTENSION_RE = /\.[^./\\]+$/;
const CSV_MIME_TYPES = new Set([
  'text/csv',
  'text/plain',
  'text/tab-separated-values',
  'text/xml',
  'application/xml',
  'text/html',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

/**
 * Decide on `dragenter`/`dragover` whether the dragged payload could be a CSV/text
 * trade export. Browsers often omit MIME types until `drop`, so we accept any file
 * drag unless every file item is explicitly an image (preserving screenshot dropzones
 * on Trade Detail and Cockpit).
 */
export function isCsvLikeDrag(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (!types.includes('Files')) return false;

  const items = dt.items ? Array.from(dt.items).filter((item) => item.kind === 'file') : [];
  if (items.length > 0 && items.every((item) => item.type.startsWith('image/'))) {
    return false;
  }
  return true;
}

export function isSupportedCsvFile(file: File): boolean {
  if (CSV_EXTENSION_RE.test(file.name)) return true;
  // Only fall back to MIME type when the file has no unrecognized extension (e.g. rejects
  // binary .xls files that Windows reports as application/vnd.ms-excel, or .png/.pdf).
  if (HAS_EXTENSION_RE.test(file.name)) return false;
  return CSV_MIME_TYPES.has(file.type);
}

function isInsideImageDropzone(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-dropzone="image"]') !== null;
}

/**
 * Invisible-at-rest global CSV drag-and-drop overlay. Dragging a broker export file
 * onto any page (outside Settings → Data, which has its own inline dropzone) reveals
 * a subtle drop overlay and opens the ImportWizard modal pre-loaded with that file.
 */
export function GlobalCsvDropOverlay(): JSX.Element | null {
  const { t } = useTranslation();
  const { push } = useToast();
  const location = useLocation();

  const [dragOver, setDragOver] = useState(false);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const dragDepthRef = useRef(0);

  // Settings → Data already renders the inline ImportWizard dropzone.
  const disabledOnRoute = location.pathname === '/settings/data';

  const closeModal = useCallback(() => setDroppedFile(null), []);

  useEffect(() => {
    if (disabledOnRoute || droppedFile !== null) {
      dragDepthRef.current = 0;
      setDragOver(false);
      return;
    }

    const hasOtherModal = (): boolean =>
      document.querySelector('[role="dialog"][aria-modal="true"]') !== null;

    const resetDrag = () => {
      dragDepthRef.current = 0;
      setDragOver(false);
    };

    const onDragEnter = (e: DragEvent) => {
      if (hasOtherModal() || isInsideImageDropzone(e.target) || !isCsvLikeDrag(e.dataTransfer)) {
        if (isInsideImageDropzone(e.target)) resetDrag();
        return;
      }
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragOver(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (isInsideImageDropzone(e.target)) {
        if (dragDepthRef.current > 0) resetDrag();
        return;
      }
      if (hasOtherModal() || !isCsvLikeDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (dragDepthRef.current <= 0) return;
      // Ignore leaves when still inside the viewport unless counter reaches zero.
      if (e.relatedTarget === null) {
        resetDrag();
        return;
      }
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragOver(false);
    };

    const onDrop = (e: DragEvent) => {
      const wasActive = dragDepthRef.current > 0;
      resetDrag();
      if (e.defaultPrevented || hasOtherModal() || isInsideImageDropzone(e.target)) return;
      if (!wasActive && !isCsvLikeDrag(e.dataTransfer)) return;

      const file = e.dataTransfer?.files?.[0];
      if (!file) return;

      if (isSupportedCsvFile(file)) {
        e.preventDefault();
        setDroppedFile(file);
      } else if (wasActive) {
        e.preventDefault();
        push('error', t('imports.unsupportedFile'));
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, [disabledOnRoute, droppedFile, push, t]);

  useEffect(() => {
    if (!droppedFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [droppedFile, closeModal]);

  if (droppedFile) {
    return (
      <div
        className={styles.modalBackdrop}
        role="dialog"
        aria-modal="true"
        aria-label={t('imports.modal.title')}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeModal();
        }}
      >
        <div className={styles.modal}>
          <div className={styles.modalHeader}>
            <h2>{t('imports.modal.title')}</h2>
            <span className="spacer" />
            <button
              type="button"
              className="btn btn-sm"
              onClick={closeModal}
              aria-label={t('actions.cancel')}
            >
              ✕
            </button>
          </div>
          <div className={styles.modalBody}>
            <ImportWizard
              initialFile={droppedFile}
              embedded
              onImported={closeModal}
              onCancel={closeModal}
            />
          </div>
        </div>
      </div>
    );
  }

  if (!dragOver) return null;

  return (
    <div className={styles.dropOverlay} aria-live="polite">
      <div className={styles.dropFrame}>
        <div className={styles.dropIcon} aria-hidden="true">
          <svg
            width="36"
            height="36"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
        </div>
        <div className={styles.dropTitle}>{t('imports.globalDrop.title')}</div>
        <div className={styles.dropHint}>{t('imports.globalDrop.hint')}</div>
      </div>
    </div>
  );
}
