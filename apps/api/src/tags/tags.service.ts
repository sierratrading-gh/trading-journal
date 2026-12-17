import { Injectable } from '@nestjs/common';
import { Prisma, type Tag } from '@prisma/client';
import type { CreateTagDto, TagDto, TagType, UpdateTagDto } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';

function toTagDto(tag: Tag): TagDto {
  return {
    id: tag.id,
    type: tag.type,
    name: tag.name,
    color: tag.color,
    valence: tag.valence,
    sortOrder: tag.sortOrder,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

@Injectable()
export class TagsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * All tags, or one set, ordered for display (by set, then valence, then sortOrder,
   * then name). Valence sorts positive → negative → unclassified (Postgres orders
   * enums by declaration order and puts NULLs last on ASC), which is the order every
   * emotion picker in the UI renders.
   */
  async list(type?: TagType): Promise<TagDto[]> {
    const tags = await this.prisma.tag.findMany({
      where: type ? { type } : undefined,
      orderBy: [{ type: 'asc' }, { valence: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    return tags.map(toTagDto);
  }

  async create(dto: CreateTagDto): Promise<TagDto> {
    const name = dto.name.trim();
    if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
    try {
      const tag = await this.prisma.tag.create({
        data: {
          type: dto.type,
          name,
          color: dto.color ?? null,
          // Valence only means anything for emotions; ignore it on the other sets.
          valence: dto.type === 'emotion' ? dto.valence ?? null : null,
        },
      });
      return toTagDto(tag);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.tag.duplicate', { name }, 409);
      throw e;
    }
  }

  async update(id: string, dto: UpdateTagDto): Promise<TagDto> {
    await this.ensureExists(id);
    const data: Prisma.TagUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
      data.name = name;
    }
    if (dto.color !== undefined) data.color = dto.color;
    if (dto.valence !== undefined) data.valence = dto.valence;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    try {
      const tag = await this.prisma.tag.update({ where: { id }, data });
      return toTagDto(tag);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.tag.duplicate', { name: dto.name?.trim() ?? '' }, 409);
      throw e;
    }
  }

  async remove(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.tag.delete({ where: { id } }); // cascades trade_tag links
  }

  /**
   * Replace a trade's full tag set; validates the trade and every tag id.
   * A trade counts as reviewed once it carries both a strategy and an emotion
   * tag, so reaching that state auto-sets reviewedAt (never cleared here —
   * un-reviewing stays a deliberate action on the Cockpit feed).
   */
  async setTradeTags(tradeId: string, tagIds: string[]): Promise<TagDto[]> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      select: { id: true, reviewedAt: true },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);

    const unique = [...new Set(tagIds)];
    if (unique.length > 0) {
      const found = await this.prisma.tag.count({ where: { id: { in: unique } } });
      if (found !== unique.length) throw AppException.of('error.notFound', { resource: 'tag' }, 404);
    }

    await this.prisma.$transaction([
      this.prisma.tradeTag.deleteMany({ where: { tradeId } }),
      ...(unique.length > 0
        ? [this.prisma.tradeTag.createMany({ data: unique.map((tagId) => ({ tradeId, tagId })) })]
        : []),
    ]);

    const links = await this.prisma.tradeTag.findMany({ where: { tradeId }, include: { tag: true } });

    if (trade.reviewedAt == null) {
      const types = new Set(links.map((l) => l.tag.type));
      if (types.has('strategy') && types.has('emotion')) {
        await this.prisma.trade.update({ where: { id: tradeId }, data: { reviewedAt: new Date() } });
      }
    }

    return links
      .map((l) => toTagDto(l.tag))
      .sort(
        (a, b) =>
          a.type.localeCompare(b.type) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      );
  }

  private async ensureExists(id: string): Promise<void> {
    const tag = await this.prisma.tag.findUnique({ where: { id }, select: { id: true } });
    if (!tag) throw AppException.of('error.notFound', { resource: 'tag' }, 404);
  }
}
