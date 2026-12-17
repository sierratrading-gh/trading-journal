import { Injectable } from '@nestjs/common';
import { Prisma, type Job } from '@prisma/client';
import type { JobStatus, JobSummaryDto, JobType, TranslatableMessage } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class JobsService {
  constructor(private readonly prisma: PrismaService) {}

  create(type: JobType, payload?: Prisma.InputJsonValue): Promise<Job> {
    return this.prisma.job.create({
      data: { type, status: 'queued', progress: 0, ...(payload ? { payload } : {}) },
    });
  }

  setStatus(id: string, status: JobStatus, progress?: number): Promise<Job> {
    return this.prisma.job.update({
      where: { id },
      data: { status, ...(progress !== undefined ? { progress } : {}) },
    });
  }

  setProgress(id: string, progress: number): Promise<Job> {
    return this.prisma.job.update({
      where: { id },
      data: { progress: Math.max(0, Math.min(100, Math.round(progress))) },
    });
  }

  complete(id: string): Promise<Job> {
    return this.prisma.job.update({ where: { id }, data: { status: 'completed', progress: 100 } });
  }

  fail(id: string, error: TranslatableMessage): Promise<Job> {
    return this.prisma.job.update({
      where: { id },
      data: { status: 'failed', error: error as unknown as Prisma.InputJsonValue },
    });
  }

  toSummary(job: Job): JobSummaryDto {
    return {
      id: job.id,
      type: job.type as JobType,
      status: job.status as JobStatus,
      progress: job.progress,
      error: (job.error as TranslatableMessage | null) ?? null,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    };
  }
}
