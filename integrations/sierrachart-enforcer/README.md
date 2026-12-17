# Trading Journal Enforcer (SierraChart ACSIL study)

Turns the journal's discipline rules into **real enforcement inside SierraChart**:

| Journal state | Study action |
|---|---|
| Cooldown running (Cockpit timer — **manual or the automatic post-close one**) **and flat** | **Trading Locked** platform-wide (blocks all new order entry — manual, DOM, everything) so no fresh position can be opened. Lock is **deferred while a position is open** so you can still close it, and engages the moment you go flat; unlocks the moment the cooldown ends. |
| Account hit its daily loss stop (`lockedOut`) | **Flatten + cancel this chart**, and re-flatten if you re-enter. **No platform lock** — your other accounts stay tradable for the rest of the day. |
| Open position's unrealized loss exceeds its risk cap | **Flatten + cancel this chart** (no lock — it's a stop, not a ban). |
| Open position size exceeds its max-contracts cap (`maxContracts`) | **Flatten + cancel this chart** (a hard size limit — flattens the whole position on breach). |
| Enforcement disarmed / WebSocket down | Nothing. The study idles and says so on the chart. |

See [BEHAVIOR.md](BEHAVIOR.md) for the exact timing, trigger conditions, and messages of every action.

The study connects to the journal over a **WebSocket**
(`ws://localhost:3001/api/cockpit/enforcement/ws`) and receives the config as a
push: a snapshot on connect, an **immediate** push whenever it changes (so a
cooldown — whether you start it in the app or it starts itself when a trade
closes — reaches SierraChart in a fraction of a second), and a ~15s heartbeat.
It caches the latest config and enforces locally
against SierraChart's own live position data (which is how the per-position risk
cap reacts in real time).

## Safety model — read this first

- **One switch arms it**: *Settings → Platforms → SierraChart enforcement → "Arm enforcement"* in the journal
  app (config `enabled`). There is no separate study-side arm switch — arming is
  driven entirely from the journal. Default is off.
- **Fail-open**: if the WebSocket is down or no message has arrived for ~45s the
  config is stale — the study stops acting and shows `WS DISCONNECTED` /
  `STALE CONFIG` on the chart. It never fails into a locked or flattening state.
- **Muted accounts** (journal per-account setting) are exempt.
- The platform lock is **cooldown-only and engages only when flat** — it never
  locks while a position is open (the lock would block your own closing order),
  and a daily-stop lockout flattens without ever locking the platform.
- While a cooldown is running the study **holds** the lock: clearing *Trade →
  Trading Locked* by hand puts it straight back on. It only ever *releases* a
  lock it turned on itself — if you already had Trading Locked on when the
  cooldown started, it's still on when the cooldown ends.
- Flatten orders are **rate-limited** (5s) so a rejected order can't machine-gun
  the trade service.
- This is still self-discipline tooling, not a hard guarantee: you can disarm it
  any time. The only enforcement that survives SierraChart being closed is
  Rithmic-side auto-liquidation (see "Layered defense" below).

## Install

1. Copy `TradingJournalEnforcer.cpp` into your SierraChart data folder under
   `ACS_Source\` (e.g. `C:\SierraChart\ACS_Source\`).
2. In SierraChart: **Analysis → Build Custom Studies DLL → Remote Build** (no
   local compiler needed), select the file, build. Watch the Build log for
   success.
3. Open the chart of the instrument you trade (e.g. your ES chart) and add the
   study: **Analysis → Studies → Add Custom Study → Trading Journal Enforcer**.
   Everything is chart-scoped: the study reads this chart's position and flattens
   this chart. Apply it to one chart of **each instrument and each account** you
   want enforced — an unenforced chart is simply unwatched.
4. Study inputs:
   - **Journal WebSocket URL** — `ws://localhost:3001/api/cockpit/enforcement/ws`
     when SierraChart runs on the same machine as the journal API. (Cross-machine
     needs `wss://` + TLS — not the intended same-PC setup.)
   - **Log WebSocket diagnostics** — off by default; turn on to log every
     connection step to the Message Log when troubleshooting.
   - **Use Trading Locked** — untick if you only want flattening, never the
     platform-wide entry block.
   - **Verbose status text** — off by default; turn on to also show the config
     summary line (account counts, config age, sim-mode) on the chart.
5. Enable **Trade → Auto Trading Enabled - Global** and **- Chart** (both
   required, or SierraChart ignores the study's flatten calls). The study also
   auto-matches its order routing to **Trade → Trade Simulation Mode** so flatten
   works whether you're in sim or live — no extra input needed.
6. In the journal: **Settings → Platforms → SierraChart enforcement** — set the
   per-position risk cap (global default + per-account overrides under
   Accounts), then tick **Arm enforcement**.

## On-chart status (top-left)

- `MONITORING` (green) — armed, config fresh, nothing to enforce.
- `COOLDOWN LOCK m:ss (REVENGE ENTRY)` (red) — cooldown running and trading is
  locked (you're flat). The trailing label is **why** the cooldown is running:
  `AFTER CLOSE` for the automatic window, else the tilt alert that was live when
  you started the manual timer (`LOSS STREAK`, `NEAR DAILY STOP`, …), or
  `MANUAL BREAK` when nothing was firing.
- `COOLDOWN m:ss — NOT LOCKED (AFTER CLOSE)` (yellow) — cooldown running but a
  position is still open, so the lock is deferred until you're flat (or the lock
  input is off).
- `DAILY STOP HIT — FLATTENING & HOLDING FLAT` (red).
- `DISARMED (app setting)` (gray) — journal "Arm enforcement" is off.
- `WS DISCONNECTED — NOT ACTING` / `STALE CONFIG (Ns old) — NOT ACTING` /
  `CONNECTING…` / `WAITING FOR CONFIG` (yellow/red).
- Second line — the WebSocket state: `ws: connected` (green) /
  `ws: connecting…` (yellow) / `ws: DISCONNECTED (retrying)` (red).
- The recent-actions log (`FLATTEN APEX-... (daily stop)`, `TRADING LOCKED
  (cooldown: LOSS STREAK)`, …) is always shown; every action also goes to the
  Message Log.
- With **Verbose status text** on, a config-summary line (config age, account
  counts, sim-mode indicator) is added — off by default since it rarely changes.

## Troubleshooting: no status text on the chart

Work through these in order — the startup log line tells you which half of the
problem you have.

1. **Rebuild the DLL after any source change.** Editing the `.cpp` is not enough:
   *Analysis → Build Custom Studies DLL → Remote Build*, and confirm "success" in
   the Build log. Re-adding the study without rebuilding runs the old DLL.
2. **Check the Message Log** (*Window → Message Log*). On load you should see
   `TJ Enforcer: study loaded - enforcer running`.
   - **You see it, but no text on the chart** → the study is running fine; it's a
     chart-rendering issue. The status block is drawn with SierraChart's own
     `sc.Graphics` (SCGraphics) API, which renders with **"Use OpenGL for Chart
     Graphics" on or off** — an earlier version used raw Windows GDI, which is
     invisible under OpenGL. Make sure you rebuilt after that change; if it's still
     blank, right-click the chart → *Refresh*.
   - **You don't see it at all** → the study isn't running: it wasn't added to this
     chart, the DLL failed to build/load (check the Build log), or the file wasn't
     rebuilt.
3. **Make sure the study isn't hidden** (*Studies* dialog → the study → *Hide
   Study* unchecked). The status block is intentionally not drawn when hidden.

## Troubleshooting: WebSocket won't connect

- The second status line shows `ws: DISCONNECTED (retrying)` and the headline is
  `WS DISCONNECTED — NOT ACTING`.
- **Is the journal API running?** The study connects to the URL in the *Journal
  WebSocket URL* input (default `ws://localhost:3001/api/cockpit/enforcement/ws`).
  On startup the API logs `Enforcement WebSocket ready at …`.
- **Turn on *Log WebSocket diagnostics*** (study input) to see each connection
  step and the exact failure in the Message Log.
- **After a code change on the server**, restart the API — a hot-reload watcher
  can miss newly added modules, leaving the old build (which 404s the upgrade)
  running.
- The client retries automatically every ~5s; no need to re-add the study.

## How the pieces line up

- **The study never addresses an account by name.** It reads this chart's position
  and flattens this chart, so the account is always whatever the chart is trading.
  Earlier versions addressed accounts by name and failed silently in two different
  ways — an unrecognised name read back as *flat* (no rule ever fired), and the
  by-name flatten reported success while acting on a different side of the account
  than the one holding the position.
- **Identifiers choose limits, not targets.** The chart's trade account is matched
  against your configured accounts (case-insensitive, tolerant of a `(sim)`
  suffix) purely to pick which caps apply. No match falls back to your strictest
  caps, so a mismatch can no longer disable enforcement. The daily stop is the one
  rule that still requires a match — it's a fact about one specific account, and
  firing it off the fallback would flatten this chart because some *other* account
  hit its stop. A matched account that is **muted** is fully exempt.
  (Simulated accounts are ingested as `"<account> (sim)"` so a sim session doesn't
  merge into the live account of the same name; the config feed strips that before
  sending.)
- **To see what the study sees**, turn on **Log WebSocket diagnostics**. Every
  ~10s it logs the routing line (`simMode` / `sendToTradeService` /
  `selectedAccount` / `autoTradingEnabled`), every position SierraChart holds with
  its exact account and symbol strings, and which account's limits this chart
  resolved to.
- **Trade copying**: you copy trades through SierraChart, so enforcement acting
  on accounts inside SierraChart covers the copies too.
- **Timing**: a cooldown is pushed to the study **immediately** (sub-second) —
  both a manual one started/stopped in the Cockpit and the automatic one, which
  is pushed off the trade-close that starts it. Other config changes (arming, new caps,
  lockout flips) arrive on the next ~15s heartbeat snapshot. The per-position
  risk cap and lockout flattening act in real time against the cached config.
- **No wall-clock trust**: the study computes the cooldown countdown from the
  config's own timestamps and its monotonic tick clock — a wrong PC clock on
  either machine can't produce a phantom lock.

## Layered defense (recommended)

This study is the intelligent layer. Two static, no-code layers are worth
configuring alongside it:

1. **SierraChart → Global Settings → Global Profit/Loss Management** — daily net
   loss flatten + "Lock for Day", per trade account, works with Rithmic. Catches
   the case where the journal API is down.
2. **Rithmic R|Trader Pro → account → Risk Parameters → "set by the Trader"** —
   Auto Liquidate + "Liquidate Only on Auto Liquidate" (note: that flag must be
   reset manually after it trips). The only layer that still works when the
   whole PC is off.
