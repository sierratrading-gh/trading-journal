import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { useMediaRecorder } from '../hooks/useMediaRecorder';
import { cx } from '../utils/cx';
import styles from './VoiceNoteButton.module.css';

/**
 * Mic button for the note composers: record a voice note, transcribe it locally
 * (Parakeet TDT v3 sidecar), and hand the text back via `onTranscribed` for the
 * user to review/edit before saving. The audio is never stored. Hidden when
 * transcription is disabled server-side (settings.voiceTranscriptionEnabled).
 */
export function VoiceNoteButton({
  onTranscribed,
  disabled,
}: {
  onTranscribed: (text: string) => void;
  disabled?: boolean;
}): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const { settings } = useSettings();
  const { isSupported, isRecording, seconds, error, start, stop } = useMediaRecorder();
  const [transcribing, setTranscribing] = useState(false);

  // Surface mic-permission / capture failures as a toast.
  useEffect(() => {
    if (error === 'denied') push('error', t('voice.micDenied'));
    else if (error === 'failed') push('error', t('voice.error'));
  }, [error, push, t]);

  // Hidden entirely when the feature is off or the browser can't record.
  if (!settings.voiceTranscriptionEnabled || !isSupported) return null;

  const onStart = async () => {
    await start();
  };

  const onStop = async () => {
    const recording = await stop();
    if (!recording) return;
    setTranscribing(true);
    try {
      const result = await api.transcribeAudio(recording.blob, recording.filename);
      const text = result.text.trim();
      if (text) onTranscribed(text);
      else push('info', t('voice.empty'));
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('voice.error'));
    } finally {
      setTranscribing(false);
    }
  };

  const mmss = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  if (transcribing) {
    return (
      <button type="button" className={cx('btn', 'btn-sm', styles.voiceBtn)} disabled>
        <span className={styles.voiceSpinner} aria-hidden />
        {t('voice.transcribing')}
      </button>
    );
  }

  if (isRecording) {
    return (
      <button
        type="button"
        className={cx('btn', 'btn-sm', 'btn-danger', styles.voiceBtn)}
        onClick={() => void onStop()}
        title={t('voice.stop')}
      >
        <span className={styles.voiceRecDot} aria-hidden />
        {t('voice.stop')} · {mmss}
      </button>
    );
  }

  return (
    <button
      type="button"
      className={cx('btn', 'btn-sm', styles.voiceBtn)}
      onClick={() => void onStart()}
      disabled={disabled}
      title={t('voice.record')}
      aria-label={t('voice.record')}
    >
      <span aria-hidden>🎙</span>
      {t('voice.record')}
    </button>
  );
}
