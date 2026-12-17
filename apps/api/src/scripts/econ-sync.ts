/**
 * One-off / cron-friendly economic-calendar sync.
 *
 * The API already refreshes the calendar nightly (`@Cron`) and on demand (Settings →
 * "Sync now"). This script is the headless equivalent — populate the feed immediately
 * on a fresh install, or drive it from an external scheduler, without the HTTP layer:
 *   native (dev):   npm run econ:sync -w @trading-journal/api
 *   docker:         docker compose exec app npm run econ:sync:prod
 *
 * Lives under src/ (not scripts/) so `nest build` compiles it into dist for the
 * production image. Idempotent — dedupKey upsert never duplicates.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { EconCalendarService } from '../econ-calendar/econ-calendar.service';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const status = await app.get(EconCalendarService).sync();
    // eslint-disable-next-line no-console
    console.log(
      status.ok
        ? `Econ-calendar sync OK — ${status.eventCount} events.`
        : `Econ-calendar sync FAILED — ${status.reason}`,
    );
    if (!status.ok) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  },
);
