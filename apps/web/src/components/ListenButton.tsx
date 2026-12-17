import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError } from '../api/client';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';

/**
 * "Listen" — reads an AI analysis aloud via the local Kokoro-82M text-to-speech sidecar.
 * Fetches the synthesized WAV once, plays it, and toggles to Stop while
 * playing. Self-hides when TTS is disabled. Local + offline: the text never leaves the box.
 */
export function ListenButton({ text }: { text: string }): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const { push } = useToast();
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  const cleanup = (): void => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  };
  // Stop + free the audio on unmount.
  useEffect(() => cleanup, []);

  if (!settings.ttsEnabled) return null;

  const stop = (): void => {
    cleanup();
    setState('idle');
  };

  const pause = (): void => {
    audioRef.current?.pause();
    setState('paused');
  };

  const resume = (): void => {
    void audioRef.current?.play();
    setState('playing');
  };

  const rewind = (): void => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, audio.currentTime - 5);
  };

  const play = async (): Promise<void> => {
    setState('loading');
    try {
      const blob = await api.synthesizeTts(text);
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = stop;
      audio.onerror = () => {
        push('error', t('ai.tts.error'));
        stop();
      };
      await audio.play();
      setState('playing');
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('ai.tts.error'));
      stop();
    }
  };

  const isActive = state === 'playing' || state === 'paused';

  return (
    <span className="row" style={{ gap: 'var(--space-2)', display: 'inline-flex' }}>
      {isActive && (
        <>
          <button className="btn btn-sm" onClick={rewind} aria-label={t('ai.tts.rewind')}>
            {t('ai.tts.rewind')}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => (state === 'playing' ? pause() : resume())}
            aria-label={state === 'playing' ? t('ai.tts.pause') : t('ai.tts.resume')}
          >
            {state === 'playing' ? t('ai.tts.pause') : t('ai.tts.resume')}
          </button>
        </>
      )}
      <button
        className="btn btn-sm"
        onClick={() => (isActive ? stop() : void play())}
        disabled={state === 'loading' || !text.trim()}
        aria-label={isActive ? t('ai.tts.stop') : t('ai.tts.listen')}
      >
        {state === 'loading' ? t('ai.tts.loading') : isActive ? t('ai.tts.stop') : `▶ ${t('ai.tts.listen')}`}
      </button>
    </span>
  );
}
