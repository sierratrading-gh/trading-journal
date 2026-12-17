import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { TradeNote, TradeScreenshot } from '@prisma/client';
import type { TradeNoteDto, TradeScreenshotDto } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { AppException } from '../common/app-error';

/** Accepted image types → file extension. Anything else is rejected on upload. */
const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

function toNoteDto(n: TradeNote): TradeNoteDto {
  return { id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), updatedAt: n.updatedAt.toISOString() };
}

function toShotDto(s: TradeScreenshot): TradeScreenshotDto {
  return {
    id: s.id,
    originalName: s.originalName,
    mimeType: s.mimeType,
    sizeBytes: s.sizeBytes,
    caption: s.caption,
    createdAt: s.createdAt.toISOString(),
  };
}

/**
 * Trade annotations: a timestamped notes log + uploaded chart screenshots. Note/
 * screenshot rows cascade-delete with the trade; screenshot *files* live on disk
 * (SCREENSHOTS_DIR) and are cleaned up on explicit delete and via {@link sweepOrphans}.
 */
@Injectable()
export class AnnotationsService {
  private readonly logger = new Logger(AnnotationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  // --- Notes ---------------------------------------------------------------

  /**
   * The trade's notes log, newest first. Read on its own (rather than via the trade
   * detail) by surfaces that want only the notes — the close wizard's worst-trade step
   * pulls what the trader wrote in the moment into the lesson they write at the close.
   */
  async listNotes(tradeId: string): Promise<TradeNoteDto[]> {
    await this.ensureTrade(tradeId);
    const notes = await this.prisma.tradeNote.findMany({
      where: { tradeId },
      orderBy: { createdAt: 'desc' },
    });
    return notes.map(toNoteDto);
  }

  async addNote(tradeId: string, body: string): Promise<TradeNoteDto> {
    await this.ensureTrade(tradeId);
    const text = body.trim();
    if (!text) throw AppException.of('error.validation', { field: 'body' }, 422);
    const note = await this.prisma.tradeNote.create({ data: { tradeId, body: text } });
    return toNoteDto(note);
  }

  async updateNote(tradeId: string, noteId: string, body: string): Promise<TradeNoteDto> {
    const note = await this.prisma.tradeNote.findUnique({ where: { id: noteId } });
    if (!note || note.tradeId !== tradeId) throw AppException.of('error.notFound', { resource: 'note' }, 404);
    const text = body.trim();
    if (!text) throw AppException.of('error.validation', { field: 'body' }, 422);
    const updated = await this.prisma.tradeNote.update({ where: { id: noteId }, data: { body: text } });
    return toNoteDto(updated);
  }

  async deleteNote(tradeId: string, noteId: string): Promise<void> {
    const note = await this.prisma.tradeNote.findUnique({ where: { id: noteId } });
    if (!note || note.tradeId !== tradeId) throw AppException.of('error.notFound', { resource: 'note' }, 404);
    await this.prisma.tradeNote.delete({ where: { id: noteId } });
  }

  // --- Screenshots ---------------------------------------------------------

  async addScreenshot(
    tradeId: string,
    file: { buffer: Buffer; filename: string; mimeType: string },
    caption: string | null,
  ): Promise<TradeScreenshotDto> {
    await this.ensureTrade(tradeId);
    const ext = MIME_EXT[file.mimeType];
    if (!ext || file.buffer.byteLength === 0) throw AppException.of('error.validation', { field: 'image' }, 422);

    const dir = join(this.config.screenshotsDir, tradeId);
    await mkdir(dir, { recursive: true });
    const filePath = join(dir, `${randomUUID()}.${ext}`);
    await writeFile(filePath, file.buffer);

    try {
      const shot = await this.prisma.tradeScreenshot.create({
        data: {
          tradeId,
          filePath,
          originalName: file.filename || `image.${ext}`,
          mimeType: file.mimeType,
          sizeBytes: file.buffer.byteLength,
          caption: caption?.trim() || null,
        },
      });
      return toShotDto(shot);
    } catch (e) {
      await unlink(filePath).catch(() => undefined); // don't leave an orphaned file if the row failed
      throw e;
    }
  }

  async readScreenshot(tradeId: string, id: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const shot = await this.prisma.tradeScreenshot.findUnique({ where: { id } });
    if (!shot || shot.tradeId !== tradeId) throw AppException.of('error.notFound', { resource: 'file' }, 404);
    // Path-safety: the stored path must resolve under the configured screenshots dir.
    const root = resolve(this.config.screenshotsDir);
    const full = resolve(shot.filePath);
    if (full !== root && !full.startsWith(root + sep)) {
      throw AppException.of('error.notFound', { resource: 'file' }, 404);
    }
    try {
      return { buffer: await readFile(full), mimeType: shot.mimeType };
    } catch {
      throw AppException.of('error.notFound', { resource: 'file' }, 404);
    }
  }

  async updateCaption(tradeId: string, id: string, caption: string | null): Promise<TradeScreenshotDto> {
    const shot = await this.prisma.tradeScreenshot.findUnique({ where: { id } });
    if (!shot || shot.tradeId !== tradeId) throw AppException.of('error.notFound', { resource: 'screenshot' }, 404);
    const updated = await this.prisma.tradeScreenshot.update({
      where: { id },
      data: { caption: caption?.trim() || null },
    });
    return toShotDto(updated);
  }

  async deleteScreenshot(tradeId: string, id: string): Promise<void> {
    const shot = await this.prisma.tradeScreenshot.findUnique({ where: { id } });
    if (!shot || shot.tradeId !== tradeId) throw AppException.of('error.notFound', { resource: 'screenshot' }, 404);
    await this.prisma.tradeScreenshot.delete({ where: { id } });
    await unlink(shot.filePath).catch(() => undefined);
  }

  /**
   * Remove screenshot files for trades that no longer exist. Trade deletion cascades
   * the DB rows but not the on-disk files, so callers run this after any operation
   * that can delete trades (imports, batch/account data removal). Best-effort.
   */
  async sweepOrphans(): Promise<void> {
    try {
      const root = this.config.screenshotsDir;
      const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
      const dirIds = entries.filter((e) => e.isDirectory()).map((e) => e.name);
      if (dirIds.length === 0) return;
      const existing = await this.prisma.trade.findMany({
        where: { id: { in: dirIds } },
        select: { id: true },
      });
      const keep = new Set(existing.map((t) => t.id));
      for (const id of dirIds) {
        if (!keep.has(id)) await rm(join(root, id), { recursive: true, force: true }).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(`Screenshot orphan sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async ensureTrade(tradeId: string): Promise<void> {
    const trade = await this.prisma.trade.findUnique({ where: { id: tradeId }, select: { id: true } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
  }
}
