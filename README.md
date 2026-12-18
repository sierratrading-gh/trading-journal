# Trading Journal

> Built by **[Sierra Trading](https://sierra.trading)** · Free to self-host (source-available under Apache-2.0 + Commons Clause)

A self-hosted trading journal and analytics platform for futures traders. Import
your trade fills (via browser CSV/TSV upload or modular trade-activity providers),
reconstruct every flat-to-flat trade, sync market bars from modular providers
(Databento 1-second history/live, free Yahoo 1-minute provisional bars, or custom
feeds), and review each trade on an annotated chart with full statistics — then
go deeper with a live trading **Cockpit**, a **Review** hub for weekly rituals
and leak-tracking, **Playbooks** with auto-verified rules, an optional
**SierraChart ACSIL Enforcer**, an AI assistant, local voice STT/TTS, day notes,
tags, screenshots, and per-account commissions.

It runs locally on your own machine (your trades stay in your own Postgres and
Parquet files) and ships with Docker Compose (`db`, `app`, and a non-root
`providers` supervisor), so getting started takes one command — **no database,
Python, or build tools to install by hand**.

> **Just want to run it?** Jump to [Getting started](#getting-started-the-easy-way).
> **Want to develop on it?** See [For developers](#for-developers).
> **Security & network disclosure:** See [SECURITY.md](./SECURITY.md).

---

## Features

### Import, reconstruction & copy-fleet decisions
- **CSV / TSV import** — mapping-driven importer (with built-in Sierra Chart
  support) featuring reusable templates, duplicate detection, and a per-batch
  archive. Delete data cleanly by import batch or by account.
- **Trade reconstruction** — a pure, heavily-tested engine nets raw fills into
  flat-to-flat trades (scale-ins/outs, position flips, overnight holds). It is
  deterministic, idempotent, and recomputed automatically on any import or
  deletion. Notes, tags, and screenshots survive recomputes via a stable
  opening-fill anchor.
- **Decision / copy-fleet grouping** — automatically groups copy-traded fills
  across multiple accounts into a single logical **Decision**, with a grouped
  trades view, per-account execution divergence, decision-level report stats,
  manual split/merge corrections, and annotation read-through across the fleet.

### Live trading, Cockpit & enforcement
- **Live positions, fills & order events** — trades and bracket/stop order
  lifecycle events stream in as they happen via authenticated, provider-agnostic
  `/api/ingest/fills` and `/api/ingest/order-events` endpoints.
- **Cockpit** (`/cockpit`) — a session-long workflow that runs *while* you trade:
  - **Guided pre-flight** — a **pre-market briefing** that picks up from your
    last traded session (process score, tilt alerts, and your own self-review
    quoted back to you), followed by readiness checklist → premarket emotions →
    day plan (bias, max trades, focus) → your single daily intention → a
    **rehearse & premortem** step priming your if-then plans and best practices.
  - **Economic calendar & countdown** — tracks high- and medium-impact US
    releases for the cockpit countdown and day-type / `econDay` analytics
    (opt-out via `ECON_CALENDAR_ENABLED=false`).
  - **Live trade feed** — tag, note, record a voice memo, attach screenshots,
    and mark reviewed inline, with an automatic post-trade cooldown timer.
  - **Tilt engine & alerts** — deterministic rules (revenge entry, cooldown
    violation, size escalation, consecutive losses, approaching-stop,
    daily-stop, overtrading) raise severity-ranked alerts and an advisory
    per-account **daily-max-loss lockout**. The revenge rule is
    **scratch-aware** (configurable scratch band in ticks per contract with an
    optional money floor). Alerts display *your own* pre-committed **if-then
    response** ("When revenge entry, I will…"). Optional browser notifications.
  - **Auto-computed process score** — an objective 0–100 / A–F grade of
    *execution* (bias adherence, trade cap, cooldown/revenge/size discipline,
    stop-respected, no violations) shown alongside P/L.
  - **Close-session review** — grade your daily focus (met/partial/missed), log
    **missed trades** and best/worst trade of the day, self-grade discipline,
    capture a solution-focused note on tilt patterns you *avoided*, and carry
    one lesson into tomorrow's pre-flight.
  - **Check-ins & Account rail** — midday and end-of-day emotion check-ins,
    optional AI session review, and per-account cards showing realized P/L,
    remaining room before daily stop, and **max open P/L** (intraday high-water
    mark computed from trade MFEs for trailing-drawdown tracking).
- **SierraChart ACSIL Enforcer** ([`integrations/sierrachart-enforcer/`](./integrations/sierrachart-enforcer/README.md)) —
  optional WebSocket-connected Sierra Chart custom study (configured in
  **Settings → Platforms**) that enforces cooldown locks (`Trade → Trading
  Locked` once flat), daily-stop flattening, per-position unrealized risk caps,
  and max-contracts caps in real time with a fail-open safety model.

### Playbooks, planning & R-multiples
- **Playbooks & rule-edge analytics** — define setups with structured rules,
  run auto-verified rule checks (session, cooldown, size, stop discipline), and
  measure the P/L edge of following vs. breaking each rule.
- **Trade planning & confidence calibration** — capture planned vs. unplanned
  entries and confidence levels, then measure calibration in Reports.
- **R-multiple & risk attribution** — derives initial risk from ingested
  protective stop / bracket order events (or manual risk overrides) to compute
  R-multiples and track stop adherence and stop widening.

### Review (the improvement loop)
- **Review hub** (`/review`) — closes the loop between capturing data and
  acting on it.
- **Weekly review** — guided ritual with week-over-week deltas, best/worst
  setup, daily focus grade tally, average process score, next-week focus
  carry-forward, and optional AI weekly digest.
- **Leak register** — prices recurring tilt patterns directly from the
  offending trades, with lifecycle tracking (`open → correcting → fixed →
  auto-reopened on recurrence`) and ranked cost suggestions.

### Charts & market data
- **Annotated charts** — multi-interval charts (`1s` up to `4h`) powered by
  TradingView Lightweight Charts with entry/exit markers, hover detail, and
  full-session zoom.
- **Decoupled market-data providers** — Core is 100% market-data provider
  agnostic and ingests OHLCV bars over `/api/ingest/bars`. Built-in providers
  include **Databento Historical (`1s`)** (pay-as-you-go, ~$125 free signup
  credit), **Yahoo Finance (`1m` provisional)** (zero API key, immediate
  same-day charts), **Databento Live (`1s`)**, and a copy-paste **custom
  provider template** (see [`providers/README.md`](./providers/README.md)).
  Higher-resolution settled `1s` bars automatically upgrade provisional `1m`
  bars.
- **MFE/MAE excursions & Day-Type classification** — automatically computed
  from each trade's price path whenever bars arrive or upgrade.

### Analytics & reports
- **Core stats** — win rate, profit factor, expectancy, payoff ratio, win/loss
  streaks, drawdown, scratches, average duration, equity curve, P/L histogram,
  net vs. gross toggle, and a **Dollars / Points / Ticks** display toggle.
- **17 breakdown dimensions** — symbol, day-of-week, hour, session, direction,
  duration, account, strategy tag, emotion tag, playbook, planning, confidence,
  exit type, day type, economic-event day (`econDay`), month, and week.
- **Advanced analytics** — **E-ratio**, **CUSUM edge decay**, **Cohort A-vs-B
  comparison**, **exit efficiency / MFE capture**, **Sweeney MAE stop
  analysis**, **decision-level Monte Carlo simulation**, **disposition
  metric**, date-range presets, and CSV export.

### Journaling & local voice
- **Notes, tags & screenshots** — per-trade and per-day notes, strategy and
  emotion tags, and captioned chart screenshots.
- **Calendar** — month P/L grid and per-day detail view with stats, chart,
  day-type and economic events, emotions (premarket / midday / end-of-day),
  readiness, daily intention, intraday P/L curve, and per-account cards.
- **Local voice notes (STT) & text-to-speech (TTS)** — record → local
  transcription via **Parakeet TDT 0.6B v3** (`onnx-asr`) with custom
  trading-jargon replacements → editable text in trade and day note composers
  (audio is never stored), plus local **Kokoro-82M v1.0** (`kokoro-onnx`) TTS
  ("Listen") for AI briefings and reviews. Configured in **Settings →
  Preferences**.

### AI assistant
- **Provider-agnostic** — Anthropic (Claude), OpenAI (GPT), or OpenRouter.
- **Scoped analysis** — analyze a single trade, a day, a week, an account, a
  report, your overall journal (`global`), or a pre-flight briefing, plus AI
  tag suggestions.
- **Tool-grounded multimodal chat** — queries your own trade data and reads
  attached chart screenshots. Analyses and conversations are saved. With no key
  set, AI surfaces stay hidden and nothing breaks.

### Accounts, commissions & reconciliation
- **Per-account commissions & instruments** — shared commission profiles with
  per-symbol rates applied during reconstruction, plus configurable point
  value, tick size, and currency per instrument.
- **Settings → Reconcile** — resolve trades stuck "open" from broker
  symbol-format drift (re-key or manual-close), pause live auto-import, and
  purge an account's fills from a chosen cutoff.

### Security, privacy, theming, onboarding & language
- **Local-first security** — binds strictly to `127.0.0.1` by default (natively
  and in Docker Compose), enforces `Host` and `Origin`/`Sec-Fetch-Site` guards
  against DNS-rebinding and localhost CSRF, encrypts DB-stored API keys and
  broker passwords with AES-256-GCM, and protects `/api/ingest/*` with a
  constant-time `INGEST_API_KEY`. See [SECURITY.md](./SECURITY.md) for the full
  threat model and outbound network disclosure.
- **Privacy mode** — quick header menu with three independent view toggles:
  **Hide account names**, **Hide P/L (show R-multiples)**, and **Hide execution
  labels** for screen-sharing and screenshots.
- **Light / dark theme & guided tours** — design-token theming with
  customizable chart colors (no hardcoded red/green), first-run Setup Wizard,
  and per-page interactive walkthrough tours.
- **Internationalization** — full English and Spanish support. The backend
  returns structured message codes; the frontend owns all prose, with
  timezone- and locale-aware `Intl` formatting.

---

## Getting started (the easy way)

This is the recommended path for everyone — including non-technical users. The
whole stack runs inside Docker Compose (`db`, `app`, and `providers`), so you
**don't** install Postgres, Node, Python, or any build tools by hand.

The steps below are written for **Windows**; macOS and Linux are identical
(install *Docker Desktop for Mac* or *Docker Engine + Compose* in step 1, and
use **Terminal** in steps 2–3).

### Step 1 — Install Docker Desktop

1. Download **Docker Desktop** from
   <https://www.docker.com/products/docker-desktop/> and run the installer.
2. Keep the default options (on Windows it uses the WSL2 backend). Reboot if it
   asks you to.
3. Launch **Docker Desktop** and wait until the engine status is **running**.
   Leave it running.

> **Windows requirements:** Windows 10 (version 2004+) or Windows 11 with
> virtualization enabled in the BIOS (usually enabled by default). See Docker's
> [virtualization troubleshooting guide](https://docs.docker.com/desktop/troubleshoot-and-support/troubleshoot/topics/#docker-desktop-fails-due-to-virtualization-not-working)
> if Docker Desktop reports virtualization is off.

### Step 2 — Get the code

**With Git (recommended):** install [Git](https://git-scm.com/downloads), open
a terminal (PowerShell / Windows Terminal on Windows, or Terminal on macOS /
Linux), and run:

```powershell
git clone https://github.com/sierratrading-gh/trading-journal.git
cd trading-journal
```

**Without Git:** click **Code → Download ZIP** on GitHub, unzip it, and open a
terminal inside the extracted folder (on Windows, click the File Explorer
address bar, type `powershell`, and press Enter).

### Step 3 — Start the app

Make sure Docker Desktop is running, then run:

```powershell
docker compose up -d --build
```

No `.env` file or Node.js install is required. The **first** run takes a few
minutes to download and build the containers; later starts are fast. On first
boot, Trading Journal automatically initializes PostgreSQL, applies migrations
and default futures instruments, and generates internal encryption and ingest
keys inside persistent Docker volumes.

### Step 4 — Open it & complete the Setup Wizard

Go to **<http://localhost:3001>** in your browser. On a fresh install, the
in-browser **Setup Wizard** walks you through:

1. **Preferences** — theme, language (English / Spanish), and display timezone.
2. **Market data providers** — enable Databento 1s, free Yahoo 1m, or external
   feeds and paste your Databento API key (encrypted at rest in PostgreSQL).
3. **Trade activity** — built-in manual CSV import, Sierra Chart DTC Protocol,
   automated CSV drop-folder watcher, or an external/custom provider (with a
   one-click copyable `INGEST_API_KEY`).
4. **AI assistant** — optional OpenRouter, Anthropic, or OpenAI key.

Every setting can be changed live anytime under **Settings** without restarting
containers.

### Day-to-day

```powershell
docker compose stop      # pause the app (resume with: docker compose start)
docker compose start     # resume after a stop or a reboot
docker compose down      # stop and remove containers (all volumes/data are kept)
```

Containers use `restart: unless-stopped`, so after a reboot the app comes back
automatically once Docker Desktop starts. To **update** after pulling new code,
run `git pull` followed by `docker compose up -d --build`.

### If something goes wrong

- **"docker: command not found" or "cannot connect to the Docker daemon"** —
  Docker Desktop isn't running. Launch it, wait for the engine to start, and
  retry.
- **The page won't load at `localhost:3001`** — give the first build a minute
  to finish, then check `docker compose ps` (`db`, `app`, and `providers`
  should all be *running* / *healthy*) and `docker compose logs -f app` for
  errors.
- **Port 3001 is already in use** — create (or edit) a `.env` file in the repo
  root and set `PORT=8080`, then re-run `docker compose up -d` and open
  `http://localhost:8080`. This keeps the loopback-only `127.0.0.1` binding
  intact (avoid replacing the `ports:` line in `docker-compose.yml` with
  `'8080:3001'`, which would bind to `0.0.0.0` and expose the app on your LAN).

<details>
<summary><strong>Upgrading from an older <code>.env</code> install? Migrate settings into PostgreSQL</strong></summary>

If you previously configured API keys, AI models, voice settings, or
`COMPOSE_PROFILES` in `.env`, those settings are now stored in **PostgreSQL**
(with API keys and broker passwords encrypted at rest via AES-256-GCM) and
managed through the web UI.

#### Docker installs

1. Pull the latest code and rebuild/start the stack (your existing `.env` and
   volumes stay intact):
   ```powershell
   git pull
   docker compose up -d --build
   ```
2. Run the secret-safe migration script (reads your `.env` locally, encrypts
   secrets into Postgres without printing any secret values, backs up `.env` to
   `.env.bak`, and trims migrated/legacy keys from `.env`):
   ```powershell
   node scripts/migrate-env-to-db.mjs --clean-env
   ```
3. Restart `app` so it loads the migrated DB settings immediately:
   ```powershell
   docker compose restart app
   ```
4. Open **<http://localhost:3001/settings/ai>** and **Settings → Data** to
   confirm your keys (`Saved (encrypted)`) and enabled providers appear.

> **Using an external provider repository?** `--clean-env` keeps your existing
> `INGEST_API_KEY` in `.env` untouched so external containers continue
> authenticating with zero changes.

#### Native (non-Docker) installs

```bash
npm run build
npm run config:migrate-env -- --native --clean-env
```

Then restart `npm run dev:api`.

</details>

---

## Optional add-ons

Everything below is optional and configured live in **Settings** (stored in
PostgreSQL with API keys encrypted at rest — no container restart needed).

### AI assistant
Open **Settings → AI Assistant**, pick **OpenRouter**, **Anthropic (Claude)**,
or **OpenAI (GPT)**, and paste your API key. The "Analyze" buttons, pre-market
briefing, tag suggestions, and chat activate immediately. Without a key, those
surfaces stay hidden.

### Voice notes (STT) & text-to-speech (TTS)
**Works out of the box in Docker** — the `app` image bundles **Parakeet TDT
0.6B v3** (`onnx-asr`) for speech-to-text and **Kokoro-82M v1.0**
(`kokoro-onnx`) for text-to-speech. Toggle STT/TTS, pick compute device
(`auto`/`cpu`/`cuda`), English/Spanish Kokoro voices, speech speed, and custom
trading-jargon text replacements under **Settings → Preferences**. Model
weights download once on first use into persistent volumes (`stt-models` and
`tts-models`). Optional NVIDIA GPU acceleration is covered in
[Voice notes in Docker](#voice-notes-in-docker-cpu-default-optional-gpu).

### Data providers (Market data & Trade activity)
Market data and automated trade ingestion run inside a lightweight non-root
`providers` supervisor container (or as standalone host scripts / external
repos) connecting inbound to `/api/ingest/*` with `INGEST_API_KEY`. Enable and
configure any built-in provider live under **Settings → Data**:

- **Databento Historical (`databento-delayed`)** — 1-second CME Globex history
  on pay-as-you-go pricing (pennies per month; new accounts include **$125 free
  credit**).
- **Yahoo Finance (`yahoo`)** — zero-key free 1-minute provisional bars for
  today and the last ~7 days (automatically upgraded to 1-second bars if
  Databento is also enabled).
- **Databento Live (`databento-live`)** — same-day 1-second intraday replay +
  history for Databento Standard subscribers.
- **Sierra Chart DTC (`sierrachart-dtc`)** — strictly read-only client for
  Sierra Chart's official built-in DTC Protocol Server (`11099`) to backfill
  recent executions and stream live fills + bracket/stop order events across
  all accounts (see [`providers/trade-activity/sierrachart-dtc/README.md`](./providers/trade-activity/sierrachart-dtc/README.md)).
- **CSV Drop-Folder Watcher (`csv-watcher`)** — watches `./data/csv-drop`
  (override with `CSV_HOST_WATCH_DIR` in `.env`) and auto-ingests exported
  CSV/TSV fill files.
- **Custom / External providers** — copy your `INGEST_API_KEY` from **Settings
  → Data** and point standalone scripts or external repositories at
  `/api/ingest/*` (see [`providers/README.md`](./providers/README.md)).

### SierraChart ACSIL Enforcer
For real-time in-platform discipline enforcement inside Sierra Chart (cooldown
trading lock, daily-stop flatten, per-position risk cap, max-contracts cap),
follow [`integrations/sierrachart-enforcer/README.md`](./integrations/sierrachart-enforcer/README.md)
and arm it under **Settings → Platforms**.

---

## For developers

The rest of this document covers the architecture, native (non-Docker)
development, and full Docker reference. If you only want to *run* the app, the
sections above are all you need.

### Architecture

Two data planes, two stores:

- **Relational data → PostgreSQL** — accounts, import batches, instruments,
  executions, order events, trades, decisions, playbooks, journaling
  (notes/tags/screenshots), commissions, AI analyses/conversations, encrypted
  runtime settings, the market-data file/demand registry, economic calendar
  events, cockpit plans/alerts, and jobs.
- **OHLCV market data → Parquet flat files** — one GZIP-compressed Parquet file
  per `(contract, date)`, written atomically by Core when providers push bars
  and indexed in Postgres. Shared across trades and re-fetchable, so
  delete-by-import and delete-by-account are pure Postgres operations.

```text
React + Vite (web)  ──HTTP/SSE/WS──▶  NestJS + Fastify (api)  ──▶  PostgreSQL (Prisma)
                                            │  ▲                     + Parquet (OHLCV)
                                            │  │
  providers supervisor / external scripts ──┘  ├─ /api/ingest/* (x-api-key + SSE demand)
  SierraChart ACSIL Enforcer (optional)   ──┘  ├─ /api/cockpit/enforcement/ws
                                               ├─ spawns ──▶ Python voice sidecar (Parakeet + Kokoro)
                                               ├─ calls  ──▶ AI provider (Anthropic / OpenAI / OpenRouter, if configured)
                                               └─ syncs  ──▶ Economic calendar (FinancialJuice, opt-out via env)
```

The import pipeline (CSV parse → store executions → queue market-data demand →
reconstruct trades) completes immediately without waiting on external feeds;
connected market-data providers fulfill pending sessions asynchronously and
trigger automatic MFE/MAE + Day-Type enrichment.

### Monorepo layout

```text
packages/
  shared/            Canonical domain types, market-data precedence policy, analytics, and i18n contract
  reconstruction/    Trade reconstruction engine (pure, heavily unit-tested) + MFE/MAE
apps/
  api/               NestJS + Fastify backend, Prisma schema/migrations/seed, CSV import, ingest gateway, AI, cockpit, enforcement WS
  web/               React + Vite frontend, react-i18next, design-token theming, Lightweight Charts
  voice-transcriber/ Python CLI: local STT (Parakeet TDT 0.6B v3 via onnx-asr) & TTS (Kokoro-82M via kokoro-onnx)
providers/
  Dockerfile         Non-root Python 3.11 image for the Docker `providers` supervisor
  supervisor.py      Managed supervisor that starts/stops enabled built-in providers live
  sdk-python/        Zero-dependency Python SDK for /api/ingest/* (HTTP + SSE + runner)
  market-data/       databento-delayed, databento-live, yahoo, and custom-example
  trade-activity/    sierrachart-dtc, csv-watcher, and custom-example
  tests/             Unit tests for the Python SDK and providers (`unittest`)
integrations/
  sierrachart-enforcer/  Optional Sierra Chart ACSIL C++ study + behavior spec for live enforcement
scripts/
  migrate-env-to-db.mjs  One-time secret-safe `.env` → PostgreSQL migration helper for existing installs
```

`packages/reconstruction` and `packages/shared`'s analytics have **no database
or framework dependency** — they operate on plain objects and return plain
results, unit-tested with hand-made fixtures that need nothing external.

### Internationalization

English and Spanish ship together. The design rule:

- **The backend never returns user-facing prose.** Results are structured
  message **codes** + data (see `packages/shared/src/messages.ts`); the
  frontend owns every display string in `apps/web/src/i18n/locales/`.
- All dates, times, numbers, and currency are formatted with the `Intl` APIs,
  locale- and timezone-aware. Timestamps are stored in UTC and converted to the
  configured display timezone (default `America/New_York`) only at render.
- Adding a language = copy `locales/en.json` → `locales/<lang>.json`, translate
  the values, and register the locale.

### Running natively (without Docker)

For active development, run the API and web dev servers directly with hot
reload.

**Prerequisites**

- **Node ≥ 22.12** and npm 10+
- **PostgreSQL 16+** running locally — Homebrew, [Postgres.app](https://postgresapp.com/),
  or any existing instance. Redis is **not** required (in-process job queue).
- **Python 3.11+** + system `ffmpeg` and `espeak-ng` *(optional — only needed
  if running the local Parakeet/Kokoro voice sidecar natively)*.
- **Python 3.9+** *(optional — only needed if running external Python data
  providers natively; on native Windows Python, run `pip install tzdata` for
  `csv-watcher` and `databento-*`)*.

**Steps**

```bash
# 1. Install JS dependencies and build shared workspace libraries
npm install
npm run build:libs

# 2. Configure bootstrap environment (edit DATABASE_URL if needed)
cp .env.example .env

# 3. Start PostgreSQL locally and create the role + database `.env` expects
#    (Homebrew shown; Postgres.app or any existing Postgres works too.)
brew install postgresql@16
brew services start postgresql@16
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH"   # postgresql@16 is keg-only
psql -d postgres -c "CREATE ROLE journal LOGIN PASSWORD 'journal' CREATEDB"
createdb -O journal trading_journal
#    macOS tip — if Postgres won't start ("postmaster became multithreaded"):
#    export LC_ALL=en_US.UTF-8   (add it to ~/.zprofile)

# 4. Generate Prisma client and apply migrations (includes baseline seed data)
npm run prisma:generate
npm run prisma:migrate
#    Optional (dev-only re-seed of defaults): npm run db:seed

# 5. (Optional) set up local voice STT/TTS (requires Python 3.11+, ffmpeg, espeak-ng)
python3 -m venv apps/voice-transcriber/.venv
source apps/voice-transcriber/.venv/bin/activate   # Windows PowerShell: apps\voice-transcriber\.venv\Scripts\Activate.ps1
pip install -e apps/voice-transcriber
deactivate
#    Point VOICE_PYTHON_BIN in .env at apps/voice-transcriber/.venv/bin/python
#    (or ...\Scripts\python.exe on Windows).

# 6. Run Core (in two terminals)
npm run dev:api             # http://127.0.0.1:3001
npm run dev:web             # http://localhost:5173

# 7. (Optional) run any market-data or trade-activity provider natively
python3 providers/market-data/yahoo/provider.py
python3 providers/trade-activity/sierrachart-dtc/provider.py
```

> **Voice notes & TTS, briefly.** With step 5 done (and `VOICE_PYTHON_BIN`
> pointing to the venv's Python), a 🎙 mic appears in the trade and calendar-day
> note composers and a "Listen" button appears on AI summaries. Configure STT/TTS
> toggles, compute device, voices, speed, and jargon replacements in **Settings
> → Preferences**. Weights download once to `STT_MODELS_DIR` (default
> `./data/stt-models`) and `TTS_MODELS_DIR` (default `./data/tts-models`).

### Docker reference

The [Getting started](#getting-started-the-easy-way) section covers the common
case. This is the full command and configuration reference.

The stack runs in **three containers** (`docker-compose.yml`):

- **`db`** — PostgreSQL 16 (internal Docker network only; no host port exposed).
- **`app`** — Node 22 (`node:22-trixie-slim`) running the NestJS API, the
  built React SPA (served same-origin), and the local Python 3.13 voice sidecar
  (Parakeet TDT 0.6B v3 + Kokoro-82M v1.0).
- **`providers`** — non-root Python 3.13 container (`providers/Dockerfile`)
  running `providers/supervisor.py`, which dynamically starts/stops whichever
  built-in providers you enable in **Settings → Data** (idling at ~5 MB RAM /
  0% CPU when none are enabled).

Fresh Docker installs need **no `.env` file** — runtime settings and encrypted
keys live in PostgreSQL, and bootstrap secrets (`encryption.key`, `ingest.key`)
are auto-generated in persistent Docker volumes. If you do create `.env` (for
example to change `PORT` or `CSV_HOST_WATCH_DIR`), it is gitignored and
excluded from the Docker build context.

#### Start, stop, and rebuild

```bash
docker compose up -d --build     # build images + start in the background
docker compose up --build        # foreground — watch a build end-to-end
docker compose stop              # stop containers, keep them (resume: docker compose start)
docker compose start             # resume stopped containers
docker compose down              # stop AND remove containers + network — data volumes kept
docker compose down -v           # ⚠️ also deletes volumes: wipes the DB and market data
```

First boot waits for Postgres and runs `prisma migrate deploy` (which also
inserts baseline instruments, emotion tags, and readiness checks). After a code
change, re-run `docker compose up -d --build` (volumes keep your database,
market data, screenshots, secrets, and downloaded voice models).

```bash
docker compose ps                # what's running + health
docker compose logs -f app       # follow the API logs (Ctrl-C to detach)
docker compose logs -f providers # follow the data-provider supervisor logs
```

#### Voice notes in Docker (CPU default, optional GPU)

Nothing to configure for the common case: the `app` image installs
`apps/voice-transcriber` (Parakeet TDT 0.6B v3 + Kokoro-82M v1.0) plus `ffmpeg`
and `espeak-ng`, so voice notes and TTS work right after `docker compose up -d
--build`. Model weights download once on first use into the `stt-models` and
`tts-models` volumes and run on **CPU** by default.

**Optional — NVIDIA GPU acceleration.** ONNX Runtime accelerates on **NVIDIA
CUDA only** (no AMD/Intel/Apple-Metal path in Docker). On a host with an NVIDIA
GPU:

1. **Host prerequisites**
   - **Windows:** an up-to-date NVIDIA driver (WSL2/CUDA support is built in) +
     Docker Desktop on the WSL2 backend. No separate toolkit install is needed.
   - **Linux:** install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
   - Verify Docker can see the GPU:
     ```bash
     docker run --rm --gpus all nvidia/cuda:12.4.0-base-ubuntu22.04 nvidia-smi
     ```
2. **Enable it in `docker-compose.yml`** — uncomment both:
   - `app.build.args` → `VOICE_CUDA: '1'` (installs `onnxruntime-gpu` + CUDA 12
     runtime libs into `/opt/venv`), and
   - the `app.deploy.resources.reservations.devices` block (exposes the GPU to
     the container).
3. **Rebuild + start**, then verify `CUDAExecutionProvider` is available inside
   the container:
   ```bash
   docker compose up -d --build
   docker compose exec app /opt/venv/bin/python -c "import onnxruntime as ort; print(ort.get_available_providers())"
   ```

With compute device set to `auto` (the default in **Settings → Preferences**),
the voice sidecar uses `CUDAExecutionProvider` when present and falls back to
CPU otherwise.

#### Running data providers in Docker or as scripts

Built-in providers are toggled and configured live in **Settings → Data** (or
the Setup Wizard) — no `.env` edits or container restarts are needed. Connected
providers report live health in **Settings → Data → Data providers**. To run
standalone host scripts or write a custom provider, see
[`providers/README.md`](./providers/README.md).

#### Updating & multi-machine installs

Building locally on each target machine (`git pull && docker compose up -d
--build`) avoids arm64/amd64 cross-architecture mismatches between macOS and
Windows/Linux hosts. Migrations apply automatically on boot, and Docker volumes
preserve your database, Parquet market data, screenshots, secrets, and
downloaded voice models across updates.

### Tests & typechecking

The reconstruction engine, MFE/MAE analytics, analytics engine, DST-safe time
math, CSV parser, symbology, and tilt engine all run in-memory with zero
external services:

```bash
npm run typecheck   # TypeScript checks across all 4 workspaces
npm test            # JS/TS unit test suite — no Postgres or external feeds needed
npm run build       # Full production build of libs, API, and web SPA
```

The Python provider SDK and built-in providers have their own standard-library
test suite:

```bash
python3 -m unittest discover -s providers/tests
```

### Sample data

- A ready-to-import sample lives at
  [`apps/api/sample-data/sierra-sample.txt`](./apps/api/sample-data/sierra-sample.txt)
  — an anonymized tab-separated export of 5 MES fills (`APEX-3333-5`, a 4-lot
  scale-in closed by one fill, netting flat).
- Enable **Yahoo Finance** or **Databento Historical** in **Settings → Data**
  (or run a standalone provider script under [`providers/`](./providers/README.md))
  to populate per-trade charts; without a provider running, trades still import
  and reconstruct immediately.

---

## Status

Trading Journal is feature-complete for daily futures journaling, live
execution tracking, behavioral/process coaching, playbook analytics, and
optional Sierra Chart discipline enforcement. Contributions, bug reports, and
new modular data providers are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## License

**Apache License 2.0 + the [Commons Clause](https://commonsclause.com/) Condition v1.0** — see [`LICENSE`](./LICENSE).

This is **source-available**, not OSI "open source" (the no-Sell condition
makes it so). In plain terms:

- ✅ Free to **use, copy, modify, and self-host**, forever — including to
  support your own trading.
- ❌ You may **not Sell it**: no reselling, sublicensing for a fee, or offering
  it as a paid product or hosted/SaaS service.

The copyright holder ([Sierra Trading](https://sierra.trading)) retains all rights and may license it
commercially.

### Third-party attribution

Charting uses [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts)
(Apache-2.0) — the "Charts by TradingView" attribution and link to
[TradingView](https://www.tradingview.com/) are rendered in the chart UI per
their license. See [`NOTICE`](./NOTICE).
