#!/bin/sh
# Container entrypoint: ensure data dirs, apply migrations, then start the API.
# POSIX sh (no bashisms) so it runs on the slim image's /bin/sh.
set -e

# Compose points these at /data/* named volumes. mkdir is harmless if they exist;
# it just guarantees a writable target the first time a fresh volume is mounted.
mkdir -p \
  "${MARKET_DATA_DIR:-/data/market-data}" \
  "${IMPORT_ARCHIVE_DIR:-/data/import-archive}" \
  "${SCREENSHOTS_DIR:-/data/screenshots}" \
  "${STT_MODELS_DIR:-/data/stt-models}" \
  "${TTS_MODELS_DIR:-/data/tts-models}" \
  "${SECRETS_DIR:-/data/secrets}" \
  /run/ingest-key

cd /app/apps/api

# `depends_on: service_healthy` means Postgres is accepting connections, but retry
# a few times anyway to absorb the brief gap on a cold start. `migrate deploy` is
# the non-interactive, production-safe variant (applies pending migrations only).
echo "[entrypoint] Applying database migrations..."
n=0
until npx prisma migrate deploy; do
  n=$((n + 1))
  if [ "$n" -ge 10 ]; then
    echo "[entrypoint] migrate failed after $n attempts — aborting." >&2
    exit 1
  fi
  echo "[entrypoint] database not ready (attempt $n) — retrying in 3s..."
  sleep 3
done

# No seed step here. All baseline reference data (instruments, emotion tags,
# readiness checks) is inserted by `seed_default_*` migrations above, so it lands
# via `migrate deploy` on every fresh install. We deliberately do NOT run
# `prisma db seed` on boot: (1) it can't run in this image anyway — ts-node needs
# tsconfig.base.json, which isn't shipped — and (2) seed.ts upserts with `update:`,
# so running it on every restart would clobber any contract spec the user edited in
# Settings. `npm run db:seed` is for local dev only. See the seed migrations.

echo "[entrypoint] Starting API on port ${PORT:-3001}..."
exec "$@"
