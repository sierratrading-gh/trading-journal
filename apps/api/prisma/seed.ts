import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

/**
 * Contract specs for CME Group futures (all on the Databento GLBX.MDP3 dataset).
 * `pointValue` is $ per 1.0 price move per contract; `tickSize` is the minimum
 * increment. These make $ P/L, points, and ticks correct.
 *
 * Seeded set covers equity-index minis/micros and commonly traded CME futures
 * across asset classes (energy, metals, treasuries, grains, FX) so a fresh
 * install can import them without setup.
 *
 * Source of truth for fresh installs is the `seed_default_instruments` migration —
 * `migrate deploy` guarantees these rows on boot (the Docker entrypoint does NOT
 * run `seed.ts` so user-edited contract specs are never clobbered). This script is
 * for local dev re-seeding only (matched on the `symbolRoot` unique key). To add a
 * new contract: add a row here AND in a new migration (don't edit the shipped one).
 * Users can also add/edit any spec in Settings → Instruments → Contract specifications.
 *
 * tickSize values that look odd are exact: treasuries trade in binary fractions of
 * 1/32, and grains are quoted in cents/bushel (so 1.0 = 1¢ → $50/contract).
 */
const INSTRUMENTS: Array<{
  symbolRoot: string;
  databentoDataset: string;
  pointValue: number;
  tickSize: number;
  currency: string;
  description: string;
  /** Revenge-rule scratch band (ticks/contract); omitted ⇒ the global default applies. */
  scratchTicks?: number;
}> = [
  { symbolRoot: 'ES', databentoDataset: 'GLBX.MDP3', pointValue: 50, tickSize: 0.25, currency: 'USD', description: 'E-mini S&P 500', scratchTicks: 2 },
  { symbolRoot: 'MES', databentoDataset: 'GLBX.MDP3', pointValue: 5, tickSize: 0.25, currency: 'USD', description: 'Micro E-mini S&P 500', scratchTicks: 2 },
  { symbolRoot: 'NQ', databentoDataset: 'GLBX.MDP3', pointValue: 20, tickSize: 0.25, currency: 'USD', description: 'E-mini Nasdaq-100', scratchTicks: 8 },
  { symbolRoot: 'MNQ', databentoDataset: 'GLBX.MDP3', pointValue: 2, tickSize: 0.25, currency: 'USD', description: 'Micro E-mini Nasdaq-100', scratchTicks: 8 },
  { symbolRoot: 'YM', databentoDataset: 'GLBX.MDP3', pointValue: 5, tickSize: 1.0, currency: 'USD', description: 'E-mini Dow ($5)' },
  { symbolRoot: 'MYM', databentoDataset: 'GLBX.MDP3', pointValue: 0.5, tickSize: 1.0, currency: 'USD', description: 'Micro E-mini Dow' },
  { symbolRoot: 'RTY', databentoDataset: 'GLBX.MDP3', pointValue: 50, tickSize: 0.1, currency: 'USD', description: 'E-mini Russell 2000' },
  { symbolRoot: 'M2K', databentoDataset: 'GLBX.MDP3', pointValue: 5, tickSize: 0.1, currency: 'USD', description: 'Micro E-mini Russell 2000' },
  { symbolRoot: 'CL', databentoDataset: 'GLBX.MDP3', pointValue: 1000, tickSize: 0.01, currency: 'USD', description: 'Crude Oil (WTI)' },
  { symbolRoot: 'MCL', databentoDataset: 'GLBX.MDP3', pointValue: 100, tickSize: 0.01, currency: 'USD', description: 'Micro Crude Oil' },
  { symbolRoot: 'GC', databentoDataset: 'GLBX.MDP3', pointValue: 100, tickSize: 0.1, currency: 'USD', description: 'Gold', scratchTicks: 8 },
  { symbolRoot: 'MGC', databentoDataset: 'GLBX.MDP3', pointValue: 10, tickSize: 0.1, currency: 'USD', description: 'Micro Gold', scratchTicks: 8 },
  // Energy & metals
  { symbolRoot: 'NG', databentoDataset: 'GLBX.MDP3', pointValue: 10000, tickSize: 0.001, currency: 'USD', description: 'Henry Hub Natural Gas' },
  { symbolRoot: 'SI', databentoDataset: 'GLBX.MDP3', pointValue: 5000, tickSize: 0.005, currency: 'USD', description: 'Silver' },
  { symbolRoot: 'SIL', databentoDataset: 'GLBX.MDP3', pointValue: 1000, tickSize: 0.005, currency: 'USD', description: 'Micro Silver' },
  { symbolRoot: 'HG', databentoDataset: 'GLBX.MDP3', pointValue: 25000, tickSize: 0.0005, currency: 'USD', description: 'Copper' },
  // US Treasuries (CBOT) — 1 point = $1,000 ($2,000 for ZT); ticks are fractions of 1/32.
  { symbolRoot: 'ZB', databentoDataset: 'GLBX.MDP3', pointValue: 1000, tickSize: 0.03125, currency: 'USD', description: '30-Year U.S. Treasury Bond' },
  { symbolRoot: 'ZN', databentoDataset: 'GLBX.MDP3', pointValue: 1000, tickSize: 0.015625, currency: 'USD', description: '10-Year U.S. Treasury Note' },
  { symbolRoot: 'ZF', databentoDataset: 'GLBX.MDP3', pointValue: 1000, tickSize: 0.0078125, currency: 'USD', description: '5-Year U.S. Treasury Note' },
  { symbolRoot: 'ZT', databentoDataset: 'GLBX.MDP3', pointValue: 2000, tickSize: 0.00390625, currency: 'USD', description: '2-Year U.S. Treasury Note' },
  // Grains (CBOT) — quoted in cents/bushel; 5,000 bu → 1¢ = $50, min tick ¼¢ = $12.50.
  { symbolRoot: 'ZC', databentoDataset: 'GLBX.MDP3', pointValue: 50, tickSize: 0.25, currency: 'USD', description: 'Corn' },
  { symbolRoot: 'ZS', databentoDataset: 'GLBX.MDP3', pointValue: 50, tickSize: 0.25, currency: 'USD', description: 'Soybeans' },
  { symbolRoot: 'ZW', databentoDataset: 'GLBX.MDP3', pointValue: 50, tickSize: 0.25, currency: 'USD', description: 'Chicago SRW Wheat' },
  // FX (CME) — quoted USD per unit; pointValue is the contract size in foreign currency.
  { symbolRoot: '6E', databentoDataset: 'GLBX.MDP3', pointValue: 125000, tickSize: 0.00005, currency: 'USD', description: 'Euro FX' },
  { symbolRoot: '6B', databentoDataset: 'GLBX.MDP3', pointValue: 62500, tickSize: 0.0001, currency: 'USD', description: 'British Pound' },
  { symbolRoot: '6J', databentoDataset: 'GLBX.MDP3', pointValue: 12500000, tickSize: 0.0000005, currency: 'USD', description: 'Japanese Yen' },
  { symbolRoot: '6A', databentoDataset: 'GLBX.MDP3', pointValue: 100000, tickSize: 0.0001, currency: 'USD', description: 'Australian Dollar' },
  { symbolRoot: '6C', databentoDataset: 'GLBX.MDP3', pointValue: 100000, tickSize: 0.00005, currency: 'USD', description: 'Canadian Dollar' },
  { symbolRoot: '6S', databentoDataset: 'GLBX.MDP3', pointValue: 125000, tickSize: 0.0001, currency: 'USD', description: 'Swiss Franc' },
  { symbolRoot: 'M6E', databentoDataset: 'GLBX.MDP3', pointValue: 12500, tickSize: 0.0001, currency: 'USD', description: 'Micro EUR/USD' },
];

/**
 * Default strategy tags — a starter setup/playbook palette so tagging trades
 * works out of the box. New installs get these via `seed_expanded_default_tags`.
 */
const STRATEGY_TAGS: Array<{ name: string; color: string }> = [
  { name: 'Directional Continuation', color: '#63f2b0' },
  { name: 'Extreme Mean Reversion', color: '#f2b064' },
  { name: 'Order Flow Reversal', color: '#3381ff' },
  { name: 'Poor structure reversal', color: '#f27964' },
  { name: 'Rejection Key Level', color: '#9563f2' },
  { name: 'Rejection Previous Reference', color: '#be27b2' },
  { name: 'Scalp + Momentum', color: '#239f90' },
  { name: 'Scalp + Target', color: '#e164f2' },
  { name: 'Trapped Traders', color: '#64c7f2' },
];

/**
 * Default emotion tags — a starter trading-psychology palette so the emotion
 * picker (per-trade and per-day) is useful out of the box. New installs also get
 * these via the `seed_default_emotion_tags` + `seed_expanded_default_tags` migrations;
 * this upsert keeps dev re-seeds idempotent and in sync (matched on the (type, name) unique key).
 */
const EMOTIONS: Array<{ name: string; color: string; valence: 'positive' | 'negative' }> = [
  // Positive first, negative second — the order every emotion picker renders.
  { name: 'Accepting', color: '#44d6af', valence: 'positive' },
  { name: 'Calm', color: '#06b6d4', valence: 'positive' },
  { name: 'Confident', color: '#3b82f6', valence: 'positive' },
  { name: 'Detached', color: '#cc6f32', valence: 'positive' },
  { name: 'Disciplined', color: '#6366f1', valence: 'positive' },
  { name: 'Excited', color: '#f59e0b', valence: 'positive' },
  { name: 'Focused', color: '#9e3353', valence: 'positive' },
  { name: 'Grounded', color: '#8ee54c', valence: 'positive' },
  { name: 'Happy', color: '#22c55e', valence: 'positive' },
  { name: 'Hopeful', color: '#84cc16', valence: 'positive' },
  { name: 'Objective', color: '#d7c630', valence: 'positive' },
  { name: 'Patient', color: '#3bdb39', valence: 'positive' },
  { name: 'Relaxed', color: '#14b8a6', valence: 'positive' },
  { name: 'Anxious', color: '#f97316', valence: 'negative' },
  { name: 'Bored', color: '#94a3b8', valence: 'negative' },
  { name: 'Disappointment', color: '#64f2a8', valence: 'negative' },
  { name: 'Discouraged', color: '#f264a8', valence: 'negative' },
  { name: 'Exhausted', color: '#259340', valence: 'negative' },
  { name: 'Fatigued', color: '#7b3ba5', valence: 'negative' },
  { name: 'Fearful', color: '#a855f7', valence: 'negative' },
  { name: 'FOMO', color: '#ec4899', valence: 'negative' },
  { name: 'Frustrated', color: '#ef4444', valence: 'negative' },
  { name: 'Greedy', color: '#d97706', valence: 'negative' },
  { name: 'Guilt', color: '#f2be64', valence: 'negative' },
  { name: 'Hesitant', color: '#eab308', valence: 'negative' },
  { name: 'Impatient for action', color: '#fb7185', valence: 'negative' },
  { name: 'Impatient for profits', color: '#272882', valence: 'negative' },
  { name: 'Impulsiveness', color: '#7979a0', valence: 'negative' },
  { name: 'Indecision', color: '#4d6f61', valence: 'negative' },
  { name: 'Nervous', color: '#97be9f', valence: 'negative' },
  { name: 'Rage', color: '#c3681d', valence: 'negative' },
  { name: 'Recklessness', color: '#a4844c', valence: 'negative' },
  { name: 'Regret', color: '#c21919', valence: 'negative' },
  { name: 'Revenge', color: '#dc2626', valence: 'negative' },
  { name: 'Sad', color: '#64748b', valence: 'negative' },
  { name: 'Shame', color: '#a519b8', valence: 'negative' },
  { name: 'Sleepiness', color: '#0a0ef0', valence: 'negative' },
  { name: 'Stress', color: '#92189a', valence: 'negative' },
  { name: 'Unfocused', color: '#64c7f2', valence: 'negative' },
  { name: 'Worry', color: '#ff007b', valence: 'negative' },
];

/**
 * Default session-label tags — a starter palette for the Cockpit close-session
 * wizard's "label this session" picker. New installs also get these via the
 * `seed_default_session_tags` + `seed_expanded_default_tags` migrations; this upsert
 * keeps dev re-seeds idempotent and in sync (matched on the (type, name) unique key).
 */
const SESSION_TAGS: Array<{ name: string; color: string }> = [
  { name: 'A+ setups only', color: '#6366f1' },
  { name: 'Choppy', color: '#94a3b8' },
  { name: 'Defeat', color: '#6366f1' },
  { name: 'Disciplined', color: '#22c55e' },
  { name: 'Flow', color: '#6366f1' },
  { name: 'Focused', color: '#6366f1' },
  { name: 'News-driven', color: '#f59e0b' },
  { name: 'Overtraded', color: '#ef4444' },
  { name: 'Patient', color: '#14b8a6' },
  { name: 'Revenge day', color: '#dc2626' },
  { name: 'Rushed', color: '#f97316' },
  { name: 'Trending', color: '#3b82f6' },
];

/**
 * Default "Mental readiness gate" checklist — a pre-market go/no-go self-check
 * (sleep, clarity, emotional state, distractions, physical state) so the gate is
 * useful out of the box. New installs also get these via the
 * `seed_default_readiness_checks` migration; this upsert keeps dev re-seeds
 * idempotent and in sync (matched on the stable seed id).
 */
const READINESS_CHECKS: Array<{ id: string; label: string; sortOrder: number }> = [
  { id: 'seed_readiness_rested', label: 'Well rested (7+ hrs sleep)?', sortOrder: 0 },
  { id: 'seed_readiness_clear', label: 'Clear headed today?', sortOrder: 1 },
  { id: 'seed_readiness_neutral', label: 'Emotionally neutral (not tilted from yesterday)?', sortOrder: 2 },
  { id: 'seed_readiness_distractions', label: 'No major life distractions?', sortOrder: 3 },
  { id: 'seed_readiness_physical', label: 'Physically well (fed, hydrated, not sick)?', sortOrder: 4 },
];

async function main(): Promise<void> {
  for (const inst of INSTRUMENTS) {
    await prisma.instrument.upsert({
      where: { symbolRoot: inst.symbolRoot },
      update: {
        databentoDataset: inst.databentoDataset,
        pointValue: inst.pointValue,
        tickSize: inst.tickSize,
        currency: inst.currency,
        description: inst.description,
        // scratchTicks is deliberately NOT updated: it's a discipline preference the user
        // tunes in Settings, so a re-seed must never stomp it back to the shipped default.
      },
      create: inst,
    });
  }
  console.log(`Seeded ${INSTRUMENTS.length} instruments.`);

  for (const strategy of STRATEGY_TAGS) {
    await prisma.tag.upsert({
      where: { type_name: { type: 'strategy', name: strategy.name } },
      update: { color: strategy.color },
      create: { type: 'strategy', name: strategy.name, color: strategy.color },
    });
  }
  console.log(`Seeded ${STRATEGY_TAGS.length} strategy tags.`);

  for (const emotion of EMOTIONS) {
    await prisma.tag.upsert({
      where: { type_name: { type: 'emotion', name: emotion.name } },
      update: { color: emotion.color, valence: emotion.valence },
      create: { type: 'emotion', name: emotion.name, color: emotion.color, valence: emotion.valence },
    });
  }
  console.log(`Seeded ${EMOTIONS.length} emotion tags.`);

  for (const label of SESSION_TAGS) {
    await prisma.tag.upsert({
      where: { type_name: { type: 'session', name: label.name } },
      update: { color: label.color },
      create: { type: 'session', name: label.name, color: label.color },
    });
  }
  console.log(`Seeded ${SESSION_TAGS.length} session tags.`);

  for (const check of READINESS_CHECKS) {
    await prisma.readinessCheck.upsert({
      where: { id: check.id },
      update: { label: check.label, sortOrder: check.sortOrder },
      create: check,
    });
  }
  console.log(`Seeded ${READINESS_CHECKS.length} readiness checks.`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
