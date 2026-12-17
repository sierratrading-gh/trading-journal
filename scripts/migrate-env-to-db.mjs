#!/usr/bin/env node
// =============================================================================
// Trading Journal — secret-safe `.env` → PostgreSQL migration runner.
// -----------------------------------------------------------------------------
// Reads your local `.env`, encrypts API keys/passwords with AES-256-GCM, writes
// all migrated runtime settings & provider toggles into PostgreSQL, and
// (with `--clean-env`) backs up `.env` → `.env.bak` and trims migrated + legacy
// keys down to bootstrap-only variables.
//
// Usage:
//   node scripts/migrate-env-to-db.mjs [--clean-env] [--docker | --native]
//   npm run config:migrate-env
// =============================================================================

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(ROOT, '.env');
const ENV_BAK = join(ROOT, '.env.bak');

/** Variables moved to PostgreSQL (+ dead legacy pre-DTC variables) removed by `--clean-env`. */
const MIGRATED_AND_LEGACY_KEYS = new Set([
  // AI
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'AI_MODEL',
  'AI_MODEL_PREFLIGHT',
  'AI_MAX_SCREENSHOTS',
  // Voice STT / TTS (current + legacy Whisper/Piper vars)
  'STT_ENABLED',
  'STT_DEVICE',
  'STT_COMPUTE_TYPE',
  'STT_BEAM_SIZE',
  'STT_MODEL_SIZE',
  'TTS_ENABLED',
  'TTS_VOICE_EN',
  'TTS_VOICE_ES',
  'TTS_SPEED',
  'WHISPER_MODELS_DIR',
  'WHISPER_PYTHON_BIN',
  'PIPER_VOICES_DIR',
  // Market data timing
  'MARKET_DATA_REFRESH_DELAY_MIN',
  // External providers (now managed via DB + supervisor)
  'COMPOSE_PROFILES',
  'DATABENTO_API_KEY',
  'DATABENTO_DATASET',
  'PROVIDER_SWEEP_SEC',
  'YAHOO_SYMBOL_MAP',
  'SIERRACHART_DTC_HOST',
  'SIERRACHART_DTC_PORT',
  'SIERRACHART_DTC_USERNAME',
  'SIERRACHART_DTC_PASSWORD',
  'SIERRACHART_BACKFILL_DAYS',
  'SIERRACHART_ACCOUNTS',
  'SIERRACHART_PRICE_SCALE',
  'SIERRACHART_PRICE_SCALES',
  'SIERRACHART_SIM_ACCOUNT_REGEX',
  'SIERRACHART_FORCE_SIM',
  'SIERRACHART_DTC_TLS',
  'SIERRACHART_DTC_TLS_INSECURE',
  'SIERRACHART_DTC_SKIP_ENCODING_REQUEST',
  'CSV_SOURCE_TZ',
  'CSV_PRICE_SCALE',
  'CSV_INGEST_MODE',
  'CSV_POLL_SEC',
  // Dead legacy pre-DTC keys
  'SIERRACHART_DATA_DIR',
  'SIERRACHART_HOST_DATA_DIR',
  'SIERRACHART_TRADE_ACTIVITY_DIR',
  'SIERRACHART_HOST_TRADE_ACTIVITY_DIR',
  'LIVE_INGEST_POLL_MS',
]);

function isDockerAppRunning() {
  const probe = spawnSync('docker', ['compose', 'ps', '--status', 'running', '--services'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (probe.status !== 0) return false;
  return probe.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .includes('app');
}

function cleanEnvFile() {
  copyFileSync(ENV_PATH, ENV_BAK);
  const raw = readFileSync(ENV_PATH, 'utf8');
  const kept = [];
  let removed = 0;

  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=/);
    if (match && MIGRATED_AND_LEGACY_KEYS.has(match[1])) {
      removed += 1;
      continue;
    }
    kept.push(line);
  }

  // Collapse runs of 3+ blank lines created by removing sections
  const cleaned = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  writeFileSync(ENV_PATH, cleaned, 'utf8');
  console.log(`[migrate-env-to-db] Backed up .env → .env.bak and removed ${removed} migrated/legacy line(s).`);
}

function main() {
  const args = new Set(process.argv.slice(2));
  const forceDocker = args.has('--docker');
  const forceNative = args.has('--native');
  const cleanEnv = args.has('--clean-env');

  if (!existsSync(ENV_PATH)) {
    console.log('[migrate-env-to-db] No .env file found — nothing to migrate.');
    process.exit(0);
  }

  const useDocker = forceDocker || (!forceNative && isDockerAppRunning());
  let result;

  if (useDocker) {
    console.log('[migrate-env-to-db] Detected running Docker `app` container — migrating via container...');
    const envContent = readFileSync(ENV_PATH, 'utf8');
    result = spawnSync(
      'docker',
      ['compose', 'exec', '-T', 'app', 'node', 'dist/scripts/migrate-env-to-db.js', '--stdin'],
      {
        cwd: ROOT,
        input: envContent,
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    );
  } else {
    console.log('[migrate-env-to-db] Running native migration against DATABASE_URL from .env...');
    result = spawnSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        'dotenv',
        '-e',
        ENV_PATH,
        '--',
        'ts-node',
        '--project',
        join(ROOT, 'apps', 'api', 'tsconfig.json'),
        join(ROOT, 'apps', 'api', 'src', 'scripts', 'migrate-env-to-db.ts'),
        '--env-file',
        ENV_PATH,
      ],
      {
        cwd: join(ROOT, 'apps', 'api'),
        stdio: 'inherit',
      },
    );
  }

  if (result.error) {
    console.error(`[migrate-env-to-db] Failed to run migration: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  if (cleanEnv) {
    cleanEnvFile();
  } else {
    console.log(
      '[migrate-env-to-db] Tip: re-run with `--clean-env` to back up .env → .env.bak and remove migrated keys.',
    );
  }

  if (useDocker) {
    console.log('[migrate-env-to-db] Next: run `docker compose restart app` so Core loads the migrated settings.');
  }
}

main();
