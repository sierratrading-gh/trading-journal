import { useCallback, useEffect, useRef, useState } from 'react';

/** A finished recording: the encoded blob plus a suggested filename for upload. */
export interface Recording {
  blob: Blob;
  mimeType: string;
  filename: string;
}

/** Candidate container/codec MIME types, best first. Chrome/Firefox do webm/opus;
 *  Safari (18.4+) does too, older Safari/iOS fall back to mp4 (AAC). */
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const type of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      // isTypeSupported can throw on some engines — ignore and keep trying.
    }
  }
  return '';
}

function extFor(mimeType: string): string {
  const base = mimeType.split(';')[0]?.trim() ?? '';
  if (base === 'audio/mp4') return 'm4a';
  if (base === 'audio/ogg') return 'ogg';
  return 'webm';
}

export type RecorderError = 'denied' | 'unsupported' | 'failed';

export interface UseMediaRecorder {
  /** Whether the browser exposes getUserMedia + MediaRecorder. */
  isSupported: boolean;
  isRecording: boolean;
  /** Elapsed seconds of the current recording (for a live timer). */
  seconds: number;
  error: RecorderError | null;
  /** Request the mic and begin recording. Sets `error` on failure. */
  start: () => Promise<void>;
  /** Stop and resolve the finished recording, or null if nothing was captured. */
  stop: () => Promise<Recording | null>;
  /** Abort without producing a recording (e.g. on unmount). */
  cancel: () => void;
}

/**
 * Thin wrapper over the native MediaRecorder API for short voice notes: one
 * `start()` → `stop()` cycle yields a single Blob (no chunking — avoids the iOS
 * Safari single-`dataavailable` quirk). Tracks are always stopped so the mic
 * indicator clears. The blob is handed to the caller to upload for transcription;
 * it is never persisted.
 */
export function useMediaRecorder(): UseMediaRecorder {
  const isSupported =
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined';

  const [isRecording, setIsRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<RecorderError | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const cleanup = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (!isSupported) {
      setError('unsupported');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = pickMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setSeconds(0);
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
    } catch (err) {
      cleanup();
      setIsRecording(false);
      const name = (err as DOMException)?.name;
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'failed');
    }
  }, [isSupported, cleanup]);

  const stop = useCallback((): Promise<Recording | null> => {
    const recorder = recorderRef.current;
    if (!recorder) return Promise.resolve(null);
    return new Promise<Recording | null>((resolve) => {
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mimeType });
        cleanup();
        setIsRecording(false);
        resolve(blob.size > 0 ? { blob, mimeType, filename: `voice-note.${extFor(mimeType)}` } : null);
      };
      try {
        recorder.stop();
      } catch {
        cleanup();
        setIsRecording(false);
        resolve(null);
      }
    });
  }, [cleanup]);

  const cancel = useCallback(() => {
    try {
      recorderRef.current?.stop();
    } catch {
      // already stopped
    }
    cleanup();
    setIsRecording(false);
  }, [cleanup]);

  // Release the mic if the component unmounts mid-recording.
  useEffect(() => cleanup, [cleanup]);

  return { isSupported, isRecording, seconds, error, start, stop, cancel };
}
