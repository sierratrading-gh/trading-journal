/**
 * One-off / cron-friendly day-type backfill.
 *
 * The API classifies days nightly (`@Cron`) and on demand (Settings → Data). This is the
 * headless equivalent — populate every ET day that has ready 1s bars immediately after a
 * bulk import or a fresh install, in ascending order so each day's prior-close + ATR
 * history are in place. Idempotent.
 *   native (dev):   npm run day-type:backfill -w @trading-journal/api
 *   docker:         docker compose exec app npm run day-type:backfill:prod
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { DayTypeService } from '../day-type/day-type.service';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const { computed, skipped } = await app.get(DayTypeService).backfill();
    // eslint-disable-next-line no-console
    console.log(`Day-type backfill done — ${computed} computed, ${skipped} skipped (no data / too few bars).`);
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  },
);
