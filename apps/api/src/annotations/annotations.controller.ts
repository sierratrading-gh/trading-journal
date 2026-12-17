import { Body, Controller, Delete, Get, Param, Patch, Post, Req, Res } from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TradeNoteDto, TradeScreenshotDto } from '@trading-journal/shared';
import { AnnotationsService } from './annotations.service';
import { AppException } from '../common/app-error';

class NoteBody {
  @IsString() body!: string;
}

class CaptionBody {
  @IsOptional() @IsString() caption?: string | null;
}

// @fastify/multipart augments the request with .parts(); narrow to what we use.
interface MultipartPart {
  type: 'file' | 'field';
  fieldname?: string;
  filename?: string;
  mimetype?: string;
  value?: unknown;
  toBuffer?: () => Promise<Buffer>;
}

/** Read the uploaded image and an optional `caption` field from a multipart body. */
async function readUpload(
  req: FastifyRequest,
): Promise<{ fileBuffer?: Buffer; filename?: string; mimeType?: string; caption?: string }> {
  const parts = (req as unknown as { parts?: () => AsyncIterableIterator<MultipartPart> }).parts;
  if (!parts) return {};
  const out: { fileBuffer?: Buffer; filename?: string; mimeType?: string; caption?: string } = {};
  for await (const part of parts.call(req)) {
    if (part.type === 'file' && part.toBuffer) {
      out.fileBuffer = await part.toBuffer();
      out.filename = part.filename;
      out.mimeType = part.mimetype;
    } else if (part.type === 'field' && part.fieldname === 'caption' && typeof part.value === 'string') {
      out.caption = part.value;
    }
  }
  return out;
}

/** Trade annotations — notes log + screenshots. Nested under a trade id. */
@Controller('trades/:tradeId')
export class AnnotationsController {
  constructor(private readonly annotations: AnnotationsService) {}

  @Get('notes')
  listNotes(@Param('tradeId') tradeId: string): Promise<TradeNoteDto[]> {
    return this.annotations.listNotes(tradeId);
  }

  @Post('notes')
  addNote(@Param('tradeId') tradeId: string, @Body() body: NoteBody): Promise<TradeNoteDto> {
    return this.annotations.addNote(tradeId, body.body);
  }

  @Patch('notes/:noteId')
  updateNote(
    @Param('tradeId') tradeId: string,
    @Param('noteId') noteId: string,
    @Body() body: NoteBody,
  ): Promise<TradeNoteDto> {
    return this.annotations.updateNote(tradeId, noteId, body.body);
  }

  @Delete('notes/:noteId')
  async deleteNote(@Param('tradeId') tradeId: string, @Param('noteId') noteId: string): Promise<{ ok: true }> {
    await this.annotations.deleteNote(tradeId, noteId);
    return { ok: true };
  }

  @Post('screenshots')
  async addScreenshot(@Param('tradeId') tradeId: string, @Req() req: FastifyRequest): Promise<TradeScreenshotDto> {
    const { fileBuffer, filename, mimeType, caption } = await readUpload(req);
    if (!fileBuffer || !mimeType) throw AppException.of('error.validation', { field: 'image' }, 422);
    return this.annotations.addScreenshot(
      tradeId,
      { buffer: fileBuffer, filename: filename ?? 'image', mimeType },
      caption ?? null,
    );
  }

  @Get('screenshots/:id/file')
  async getScreenshot(
    @Param('tradeId') tradeId: string,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const { buffer, mimeType } = await this.annotations.readScreenshot(tradeId, id);
    void reply.header('Content-Type', mimeType).header('Cache-Control', 'private, max-age=3600').send(buffer);
  }

  @Patch('screenshots/:id')
  updateCaption(
    @Param('tradeId') tradeId: string,
    @Param('id') id: string,
    @Body() body: CaptionBody,
  ): Promise<TradeScreenshotDto> {
    return this.annotations.updateCaption(tradeId, id, body.caption ?? null);
  }

  @Delete('screenshots/:id')
  async deleteScreenshot(@Param('tradeId') tradeId: string, @Param('id') id: string): Promise<{ ok: true }> {
    await this.annotations.deleteScreenshot(tradeId, id);
    return { ok: true };
  }
}
