import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import { IsString } from 'class-validator';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TranscriptionResultDto } from '@trading-journal/shared';
import { TranscriptionService } from './transcription.service';
import { AppException } from '../common/app-error';

// @fastify/multipart augments the request with .parts(); narrow to what we use.
interface MultipartPart {
  type: 'file' | 'field';
  fieldname?: string;
  filename?: string;
  mimetype?: string;
  toBuffer?: () => Promise<Buffer>;
}

/** Read the single uploaded audio file from a multipart body. Malformed bodies
 *  (e.g. a missing boundary) yield an empty result → a clean 422, not a 500. */
async function readAudio(req: FastifyRequest): Promise<{ buffer?: Buffer; mimeType?: string }> {
  const parts = (req as unknown as { parts?: () => AsyncIterableIterator<MultipartPart> }).parts;
  if (!parts) return {};
  const out: { buffer?: Buffer; mimeType?: string } = {};
  try {
    for await (const part of parts.call(req)) {
      if (part.type === 'file' && part.toBuffer) {
        out.buffer = await part.toBuffer();
        out.mimeType = part.mimetype;
      }
    }
  } catch {
    return {};
  }
  return out;
}

/**
 * Voice-note transcription. Accepts a recorded audio blob and returns the
 * transcript — the audio is never stored. The caller saves the text as a normal
 * trade or day note, so there is no resource nesting here.
 */
@Controller('transcribe')
export class TranscriptionController {
  constructor(private readonly transcription: TranscriptionService) {}

  @Post()
  async transcribe(@Req() req: FastifyRequest): Promise<TranscriptionResultDto> {
    const { buffer, mimeType } = await readAudio(req);
    if (!buffer || !mimeType) throw AppException.of('error.validation', { field: 'audio' }, 422);
    return this.transcription.transcribe({ buffer, mimeType });
  }
}

class TtsBody {
  @IsString() text!: string;
}

/**
 * Text-to-speech ("Listen"). Synthesizes markdown text to a WAV with the local Kokoro-82M sidecar
 * and streams the audio back. The voice follows the UI locale; audio is never stored.
 */
@Controller('tts')
export class TtsController {
  constructor(private readonly transcription: TranscriptionService) {}

  @Post()
  async synthesize(@Body() body: TtsBody, @Res() reply: FastifyReply): Promise<void> {
    const { audio, contentType } = await this.transcription.synthesize(body.text ?? '');
    void reply
      .header('Content-Type', contentType)
      .header('Content-Length', String(audio.byteLength))
      .header('Cache-Control', 'no-store')
      .send(audio);
  }
}
