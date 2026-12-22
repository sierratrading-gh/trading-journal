# Data Providers (`providers/`)

Trading Journal's core application (`apps/api` + `apps/web`) is **100% provider-agnostic**: it contains no vendor SDKs and never makes outbound connections to market-data feeds or broker terminals. Instead, external **Data Providers** connect inbound to Core's authenticated `/api/ingest/*` API.

Providers can run either:
1. **Via the managed Docker `providers` supervisor** (recommended — starts automatically with `docker compose up -d --build` and toggles live from **Settings → Data** / the Setup Wizard), or
2. **As standalone local scripts / separate repositories** pointing `JOURNAL_API_URL=http://127.0.0.1:3001` and `INGEST_API_KEY=<your-secret>`.

---

## Directory Layout

```text
providers/
  Dockerfile                 # Non-root Python 3.13 image for the Docker `providers` supervisor
  supervisor.py              # Managed supervisor that starts/stops enabled built-in providers live
  sdk-python/                # Zero-dependency Python SDK (HTTP ingest client, SSE listener, runner)
  tests/                     # Unit tests for the SDK and built-in providers (`unittest`)
  market-data/
    databento-delayed/       # CME Globex 1-second historical bars (pay-as-you-go, ~$125 free signup credit)
    databento-live/          # CME Globex 1-second same-day replay + historical bars (Databento Standard plan)
    yahoo/                   # Zero-key free 1-minute provisional futures bars (~7-day lookback)
    custom-example/          # Copy-paste starter template for custom/broker market-data feeds
  trade-activity/
    sierrachart-dtc/         # Official Sierra Chart DTC Protocol Server client (live fills, stops & backfill)
    broker-sync/             # Managed multi-broker live trade-activity provider (23 read-only cloud/API adapters)
    csv-watcher/             # Watches a local drop folder for exported CSV/TSV fill files
    custom-example/          # Copy-paste starter template for pushing live fills & order events
```

> **Note:** Manual drag-and-drop CSV import in the browser (`Settings → Data → Imports`) remains built into Core and works with zero providers running.

---

## Running Providers

### Option A — Managed Docker Supervisor (Default & Easiest)

`docker compose up -d --build` automatically starts a single lightweight, non-root `providers` supervisor container alongside `db` and `app`.

Toggle built-in providers on/off and configure their API keys, datasets, symbol maps, DTC port, or CSV watcher options live in **Settings → Data** (or the first-run **Setup Wizard**) — no `.env` edits or container restarts required. When no built-in providers are enabled, the supervisor idles at ~5 MB RAM and 0% CPU.

Available built-in providers:
- `databento-delayed` — 1-second historical CME bars via Databento (API key configured in Settings → Data).
- `databento-live` — 1-second same-day + historical CME bars via Databento Live + Historical.
- `yahoo` — free 1-minute provisional bars from Yahoo Finance (no API key needed; pairs great with `databento-delayed` so today gets an immediate `1m` chart and upgrades automatically to `1s` once settled!).
- `sierrachart-dtc` — official read-only client for Sierra Chart's built-in **DTC Protocol Server** (`11099`); backfills recent fills and streams live fills + protective stop/bracket events across all accounts (see [`trade-activity/sierrachart-dtc/README.md`](./trade-activity/sierrachart-dtc/README.md)).
- `broker-sync` — managed multi-broker live sync worker supporting 23 read-only broker and exchange APIs (configured with AES-256-GCM encrypted credentials in **Settings → Data** or the Setup Wizard).
- `csv-watcher` — watches `CSV_HOST_WATCH_DIR` (default `./data/csv-drop`) for exported fill CSV/TSV files.

### Option B — Standalone Host Scripts (or Out-of-Repo Plugins)

Every provider except `databento-*` uses **only the Python 3.9+ standard library** (zero `pip install` needed on macOS/Linux; on native **Windows** Python, install `tzdata` via `pip install tzdata` so `zoneinfo` resolves IANA timezones for `csv-watcher` and `databento-*`):

```bash
# Free 1-minute provisional charts:
python3 providers/market-data/yahoo/provider.py

# Stream live fills, stops & historical backfill from Sierra Chart's official DTC Server:
python3 providers/trade-activity/sierrachart-dtc/provider.py

# Watch a local folder of exported fill CSVs (on Windows: `pip install tzdata` first):
python3 providers/trade-activity/csv-watcher/provider.py --watch-dir ./my-exports

# Databento (requires `pip install databento pandas numpy tzdata`):
python3 providers/market-data/databento-delayed/provider.py
```

Each script automatically loads `INGEST_API_KEY` and `JOURNAL_API_URL` from `.env` (defaulting to `http://127.0.0.1:3001`), or accepts `--api-url` and `--ingest-key`. Pass `--once` to fulfill open demand once and exit (useful for cron jobs).

---

## Core `/api/ingest/*` Protocol & Security

All `/api/ingest/*` endpoints are **closed by default** unless `INGEST_API_KEY` is at least 16 characters long, require `x-api-key: <INGEST_API_KEY>` (constant-time SHA-256 verified), and reject browser cross-origin requests (`Origin` / `Sec-Fetch-Site: cross-site`). By default, Core binds strictly to `127.0.0.1:3001` on your host machine so nothing is exposed to your LAN/Wi-Fi.

| Endpoint | Purpose |
|---|---|
| `GET /api/ingest/providers/manifest` | Returns enabled flags and config version hashes for all built-in providers (drives `supervisor.py`). |
| `GET /api/ingest/providers/:id/config` | Returns provider-scoped DB settings and decrypted secrets for one built-in provider. |
| `POST /api/ingest/providers/heartbeat` | Announce provider online status, kind (`market-data` \| `trade-activity`), resolutions, and health for `Settings → Data`; returns `configVersion` for built-in providers. |
| `GET /api/ingest/stream` | SSE stream emitting `market-data.requested` and `provider.config.updated` frames in real time. |
| `GET /api/ingest/market-data/requests` | Returns pending and upgradeable `(contractSymbol, tradingDate, windowStartUtc, windowEndUtc)` items. |
| `POST /api/ingest/bars` | Submit `{ ts, open, high, low, close, volume }[]` (`ts` = UTC epoch seconds), `resolution` (`1s` \| `5s` \| `1m`), and `provisional` (`true` \| `false`). Core writes Parquet and recomputes MFE/MAE + DayType automatically. |
| `POST /api/ingest/fills` | Submit execution fills (`mode: "live"` applies forward-only guard; `mode: "backfill"` allows historical sync). |
| `POST /api/ingest/order-events` | Submit order-lifecycle events (brackets, stops, targets) for R-multiple and stop-adherence attribution. |
