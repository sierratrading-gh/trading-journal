# Sierra Chart DTC Protocol Provider (`sierrachart-dtc`)

Streams real-time execution fills, working stop/target order-lifecycle events (for R-multiples, bracket attribution, and stop-widening analytics), and historical fill backfills from **Sierra Chart** into Trading Journal using Sierra Chart's official **DTC (Data and Trading Communications) Protocol Server**.

## Compliance & Safety

- **100% Official API:** Connects only to Sierra Chart's built-in DTC Protocol Server (`TCP` / `JSON_ENCODING`). It **never** reads undocumented binary `TradeActivityLogs/*.data` or `.scid` files from disk, and it **never** requests market data over DTC.
- **Strictly Read-Only Client:** Only sends `ENCODING_REQUEST`, `LOGON_REQUEST`, `HEARTBEAT`, `TRADE_ACCOUNTS_REQUEST`, `HISTORICAL_ORDER_FILLS_REQUEST`, and `OPEN_ORDERS_REQUEST` (plus passive `ORDER_UPDATE` listening). It never submits, modifies, or cancels orders.
- **Simulation Isolation:** Automatically namespaces simulated fills and orders under `"<Account> (sim)"` (for `Sim1`, `Sim2`, `[Sim]` replay charts, or Trade Simulation Mode fills) so practice trades never mix with live prop/cash accounts.
- **Opt-In (Off by Default):** Does not run until you enable **Sierra Chart (DTC Protocol)** in **Settings → Data** (or the Setup Wizard) or launch `provider.py` directly.

---

## 1. One-Time Sierra Chart Setup

In Sierra Chart, open **Global Settings → Sierra Chart Server Settings → DTC Protocol Server**:

1. **Enable DTC Protocol Server:** `Yes`
2. **Listening Port:** `11099` (or your chosen port matching `SIERRACHART_DTC_PORT`)
3. **Allow Trading:** `Yes`
   *(Required by Sierra Chart for the DTC server to expose `TRADE_ACCOUNTS`, `HISTORICAL_ORDER_FILLS`, and live `ORDER_UPDATE` execution reports — our client itself is strictly read-only.)*
4. Click **Apply** / **OK**.

> **Historical backfill lookback:** On startup/reconnect, the provider requests the last `SIERRACHART_BACKFILL_DAYS` (default `7`) of fills via `HISTORICAL_ORDER_FILLS_REQUEST` so any trades taken while the journal was closed are backfilled automatically and deduplicated via `oid:{ServerOrderID}:{UniqueExecutionID}`.

---

## 2. Enabling & Disabling the Provider

### Option A — Managed Docker Supervisor (Toggle Live in Web UI)

With `docker compose up -d --build` running, open **Settings → Data** (or the first-run **Setup Wizard**) in Trading Journal (`http://localhost:3001`):

1. Toggle **Sierra Chart (DTC Protocol)** **ON**.
2. Set the DTC port (default `11099`), backfill lookback days (default `7`), optional account allowlist, price scale, or TLS/credentials.
3. Click **Save** — the `providers` supervisor container starts `sierrachart-dtc` immediately with no `.env` edits or container restarts.

To **turn it OFF** (for example, if you switch to manual CSV imports or an external script), simply toggle **Sierra Chart (DTC Protocol)** **OFF** in **Settings → Data** — the supervisor stops the child process immediately.

> **Docker host override:** Inside Docker Compose, `SIERRACHART_DTC_HOST` defaults to `host.docker.internal` so the container reaches Sierra Chart running on your Windows/macOS host. To point Docker at a different machine, set `SIERRACHART_DTC_DOCKER_HOST` in `.env` (or configure the DTC host directly in **Settings → Data**).

### Option B — Native Host Script (Zero `pip` Dependencies)

Uses only the Python 3.9+ standard library and reads `INGEST_API_KEY` + `JOURNAL_API_URL` automatically from `.env`:

```bash
# Continuous live stream + startup backfill:
python providers/trade-activity/sierrachart-dtc/provider.py

# One-shot historical backfill + open-order snapshot and exit:
python providers/trade-activity/sierrachart-dtc/provider.py --once
```

---

## 3. Environment Variables & CLI Flags

| Variable | CLI Flag | Default | Description |
|---|---|---|---|
| `SIERRACHART_DTC_HOST` | `--dtc-host` | `127.0.0.1` (`host.docker.internal` in Compose) | Host/IP where Sierra Chart's DTC server is listening. |
| `SIERRACHART_DTC_DOCKER_HOST` | *(Docker `.env`)* | `host.docker.internal` | Overrides the default `SIERRACHART_DTC_HOST` injected into the Docker `providers` container. |
| `SIERRACHART_DTC_PORT` | `--dtc-port` | `11099` | Sierra Chart DTC listening port. |
| `SIERRACHART_BACKFILL_DAYS` | `--backfill-days` | `7` | Days of historical fills to sync on connect (`0` disables startup backfill). |
| `SIERRACHART_ACCOUNTS` | `--accounts` | `""` *(all)* | Optional comma-separated `TradeAccount` allowlist (e.g. `"APEX-12345,Sim1"`). |
| `SIERRACHART_PRICE_SCALE` | `--price-scale` | `"auto"` | `"auto"` auto-detects `×100` integer-scaled CME index feeds (`ES`, `MES`, `NQ`, `MNQ`, `RTY`, `M2K`, `YM`, `MYM`); or set an explicit divisor (`"1"`, `"100"`). |
| `SIERRACHART_PRICE_SCALES` | `--price-scales` | `""` | Optional per-root divisor overrides, e.g. `"ES=100,NQ=100,GC=1"`. |
| `SIERRACHART_SIM_ACCOUNT_REGEX` | `--sim-account-regex` | `^sim(?:\d+\|[-_\s].*)?$` | Case-insensitive regex matching simulated account names to suffix with `" (sim)"`. |
| `SIERRACHART_FORCE_SIM` | `--force-sim` | `false` | Suffix all accounts from this instance with `" (sim)"`. |
| `SIERRACHART_DTC_USERNAME` | `--dtc-username` | `""` | Optional DTC logon username. |
| `SIERRACHART_DTC_PASSWORD` | `--dtc-password` | `""` | Optional DTC logon password. |
| `SIERRACHART_DTC_TLS` | `--tls` | `false` | Wrap the DTC TCP socket in TLS. |
| `SIERRACHART_DTC_TLS_INSECURE` | `--tls-insecure` | `false` | Skip TLS certificate verification (for self-signed local certificates). |
| `SIERRACHART_DTC_SKIP_ENCODING_REQUEST` | `--skip-encoding-request` | `false` | Skip the binary `ENCODING_REQUEST` handshake if connecting via a pre-set JSON DTC proxy. |

---

## 4. Verifying Connection Health

Open **Settings → Data → Data providers** in Trading Journal (`http://localhost:3001`):
- **Online (`Sierra Chart (DTC Protocol)`):** Connected to Sierra Chart; displays discovered account count and cumulative synced fills/order events.
- **Degraded:** Sierra Chart is closed or DTC Protocol Server is not enabled yet — the provider retries automatically in the background with exponential backoff (2s → 30s) and backfills as soon as Sierra Chart opens.
- **Pause Live Ingestion:** Toggling **Pause live ingestion** in **Settings → Reconcile** holds any incoming live DTC fills/order events safely in memory and flushes them automatically when you unpause.
