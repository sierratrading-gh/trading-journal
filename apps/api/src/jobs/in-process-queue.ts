import { Injectable, Logger } from '@nestjs/common';

/**
 * A minimal in-process job queue: tasks run sequentially in the background so the
 * HTTP request that enqueues an import returns immediately. Upgrade path: swap this
 * for a BullMQ-on-Redis producer — the import pipeline is already job-shaped.
 */
@Injectable()
export class InProcessQueue {
  private readonly logger = new Logger(InProcessQueue.name);
  private chain: Promise<void> = Promise.resolve();

  enqueue(task: () => Promise<void>): void {
    this.chain = this.chain
      .then(() => task())
      .catch((err) => {
        this.logger.error(`Background task failed: ${err instanceof Error ? err.stack : String(err)}`);
      });
  }
}
