import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_STT_MODEL,
  applySttReplacements,
  type TranscriptionResultDto,
} from '@trading-journal/shared';
import { AppConfigService } from '../config/app-config.service';
import { SettingsService } from '../settings/settings.service';
import { AppException } from '../common/app-error';
import { runTranscriber } from './python-transcriber';
import { runSynthesizer } from './python-synthesizer';

/** Max characters synthesized in one Listen request (keeps latency + audio size bounded). */
const TTS_MAX_CHARS = 6000;

/**
 * Reduce markdown to plain, speakable prose: drop headings/emphasis/code markers, turn
 * list bullets into sentences, collapse links to their text. Not a full parser — just
 * enough that the voice reads content, not syntax ("hash Verdict", "star star").
 */
export function markdownToSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ') // fenced code blocks
    .replace(/`([^`]+)`/g, '$1') // inline code
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → text
    .replace(/^\s{0,3}#{1,6}\s+/gm, '') // headings
    .replace(/^\s*[-*+]\s+/gm, '') // list bullets
    .replace(/^\s*\d+\.\s+/gm, '') // ordered list markers
    .replace(/[*_]{1,3}([^*_]+)[*_]{1,3}/g, '$1') // bold/italic
    .replace(/^\s*>\s?/gm, '') // blockquotes
    .replace(/\|/g, ' ') // table pipes
    .replace(/\n{2,}/g, '. ') // paragraph breaks → sentence stops
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Accepted audio container types → temp-file extension. Anything else is rejected. */
const AUDIO_EXT: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
};

/** Strip codec params: "audio/webm;codecs=opus" → "audio/webm". */
function baseMime(mimeType: string): string {
  return mimeType.split(';')[0]!.trim().toLowerCase();
}

/**
 * Local voice-note transcription. Writes the uploaded audio to a temp file, runs
 * the Parakeet TDT 0.6B v3 sidecar (onnx-asr) once, applies the configured
 * trading-jargon replacements map, and returns the text — the audio is never stored.
 */
@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly settings: SettingsService,
  ) {}

  async transcribe(file: { buffer: Buffer; mimeType: string }): Promise<TranscriptionResultDto> {
    if (!this.config.transcriptionEnabled) {
      throw AppException.of('error.transcription.disabled', {}, 503);
    }
    const ext = AUDIO_EXT[baseMime(file.mimeType)];
    if (!ext || file.buffer.byteLength === 0) {
      throw AppException.of('error.validation', { field: 'audio' }, 422);
    }

    const settings = await this.settings.get();

    // Audio is transient: temp file in, deleted in `finally`. Cache the model
    // weights in a persistent dir so first-run downloads survive restarts.
    await mkdir(this.config.sttModelsDir, { recursive: true }).catch(() => undefined);
    const audioPath = join(tmpdir(), `voice-${randomUUID()}.${ext}`);
    await writeFile(audioPath, file.buffer);

    try {
      const result = await runTranscriber(this.config.voicePythonBin, this.config.transcriberDir, {
        audioPath,
        model: DEFAULT_STT_MODEL,
        language: settings.locale,
        device: this.config.sttDevice,
        computeType: this.config.sttComputeType,
        downloadRoot: this.config.sttModelsDir,
      });

      if (result.status !== 'ready' || result.text === null) {
        const reason = (result.error ?? 'unknown').slice(0, 200);
        this.logger.warn(`Transcription failed: ${reason}`);
        throw AppException.of('error.transcription.failed', { reason }, 502);
      }

      const text = applySttReplacements(result.text, this.config.sttReplacements);
      return {
        text,
        language: result.language,
        durationSeconds: result.durationSeconds,
      };
    } finally {
      await unlink(audioPath).catch(() => undefined);
    }
  }

  /**
   * Synthesize markdown text to speech with the local Kokoro-82M sidecar. The text is
   * reduced to speakable prose first; the voice follows the UI locale (e.g. `af_heart`
   * for English, `ef_dora` for Spanish). Returns the WAV bytes; temp files never persist.
   */
  async synthesize(text: string): Promise<{ audio: Buffer; contentType: string; durationSeconds: number }> {
    if (!this.config.ttsEnabled) {
      throw AppException.of('error.tts.disabled', {}, 503);
    }
    const speech = markdownToSpeech(text).slice(0, TTS_MAX_CHARS);
    if (!speech) {
      throw AppException.of('error.validation', { field: 'text' }, 422);
    }
    const settings = await this.settings.get();
    const voice = this.config.ttsVoice(settings.locale);

    await mkdir(this.config.ttsModelsDir, { recursive: true }).catch(() => undefined);
    const textPath = join(tmpdir(), `tts-${randomUUID()}.txt`);
    const outputPath = join(tmpdir(), `tts-${randomUUID()}.wav`);
    await writeFile(textPath, speech, 'utf8');

    try {
      const result = await runSynthesizer(this.config.voicePythonBin, this.config.transcriberDir, {
        textPath,
        voice,
        outputPath,
        downloadDir: this.config.ttsModelsDir,
        speed: this.config.ttsSpeed,
        device: this.config.sttDevice,
      });
      if (result.status !== 'ready' || !result.outputPath) {
        const reason = (result.error ?? 'unknown').slice(0, 200);
        this.logger.warn(`TTS failed: ${reason}`);
        throw AppException.of('error.tts.failed', { reason }, 502);
      }
      const audio = await readFile(result.outputPath);
      return { audio, contentType: 'audio/wav', durationSeconds: result.durationSeconds };
    } finally {
      await unlink(textPath).catch(() => undefined);
      await unlink(outputPath).catch(() => undefined);
    }
  }
}
