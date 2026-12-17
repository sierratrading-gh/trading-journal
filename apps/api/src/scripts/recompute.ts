/**
 * One-off maintenance: fetch any missing market data, then recompute trades +
 * MFE/MAE excursions for every account.
 *
 * Run this after changes to the reconstruction engine (e.g. the move to a stable,
 * opening-execution-anchored trade key) so existing trades adopt the new identity
 * in a single pass — otherwise the first subsequent import would re-key them and
 * detach any annotations made in the meantime. Also the one-shot way to backfill
 * MFE/MAE for trades that arrived via LIVE fills (the live hot path skips the
 * market-data fetch, so those trades have no excursions until this runs or they are
 * re-imported). `ensureForExecutions` reuses already-fetched days, so it is cheap to
 * re-run. Idempotent and safe.
 *
 * Lives under src/ (not scripts/) so `nest build` compiles it into dist — that lets it
 * run inside the production Docker image, which ships only dist + node_modules:
 *   native (dev):   npm run recompute -w @trading-journal/api
 *   docker:         docker compose exec app npm run recompute:prod
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { ReconstructionService } from '../reconstruction/reconstruction.service';
import { MarketDataService } from '../market-data/market-data.service';
import { DecisionsService } from '../decisions/decisions.service';

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const prisma = app.get(PrismaService);
    const recon = app.get(ReconstructionService);
    const market = app.get(MarketDataService);
    const accounts = await prisma.account.findMany({ select: { id: true, identifier: true } });
    // eslint-disable-next-line no-console
    console.log(`Recomputing ${accounts.length} account(s)…`);
    for (const a of accounts) {
      const n = await recon.recomputeAccount(a.id);
      // Fetch any missing session bars (e.g. days that arrived via live fills, which skip
      // the market-data fetch on the hot path), then compute MFE/MAE against them.
      const execs = await prisma.execution.findMany({
        where: { accountId: a.id },
        select: { contractSymbol: true, execTimeUtc: true },
      });
      await market.ensureForExecutions(execs);
      await recon.computeExcursionsForAccount(a.id);
      // eslint-disable-next-line no-console
      console.log(`  ${a.identifier}: ${n} trades`);
    }
    // Re-derive decision (copy-fleet) grouping over the full history.
    const groups = await app.get(DecisionsService).regroup();
    // eslint-disable-next-line no-console
    console.log(`Decisions: ${groups.decisions} cluster(s), ${groups.trades} trade(s) re-pointed.`);
    // eslint-disable-next-line no-console
    console.log('Done.');
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
