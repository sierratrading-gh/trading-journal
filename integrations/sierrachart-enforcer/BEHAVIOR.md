# Enforcer behavior — what it does, when, and what it shows

A precise reference for the SierraChart ACSIL study in
[`TradingJournalEnforcer.cpp`](TradingJournalEnforcer.cpp). For install/setup see
[README.md](README.md); this file is the "what exactly happens and when" map.

## The heartbeat (timing)

- **Runs on every chart update** (`sc.UpdateAlways = 1`, `sc.AutoLoop = 0`) — not
  just on new bars. Position checks happen effectively continuously, tick by tick.
- **Receives config over a WebSocket** (`ws://…/api/cockpit/enforcement/ws`) on a
  background thread, and caches the latest. The server sends a **snapshot on
  connect**, an **immediate push on change** (a manual cooldown start/stop, and a
  **trade closing** — which is what starts the automatic cooldown; both
  sub-second), and a **~15s heartbeat** snapshot. Enforcement always acts on the
  **cached** config — it never waits for a message to flatten.
- So: either cooldown is near-instant; other changes land within one heartbeat;
  *enforcement decisions* on the cached config are real-time.
- The cooldown countdown is derived from the config's own `cooldownEndsAtUtc` /
  `generatedAtUtc` timestamps plus a monotonic tick clock — a wrong PC clock on
  either machine can't manufacture a phantom lock.

## The master gate — it acts only when ALL of these are true (`armed`)

1. App-side **"Arm enforcement"** is on (`enabled` in the config JSON). This is
   the only arm switch — there is no study-side toggle; arming is driven entirely
   from the journal.
2. Config is **fresh** — the WebSocket is **connected** and a message (push or
   heartbeat) has arrived within **~45s** (three missed heartbeats). If the socket
   drops or goes quiet past that, the study goes **stale and stops acting**
   (fail-open — it never fails into a locked or flattening state).
3. Per account: the account is **not muted** (journal per-account setting).

If any of these is false, the study only draws its status block and does nothing
to positions or the platform lock.

Additionally, for any flatten/lock to actually reach SierraChart:

- **Trade → Auto Trading Enabled – Global** and **– Chart** must both be on.
- Order actions always go to the trade service: `sc.SendOrdersToTradeService = 1`,
  set every iteration. That flag picks the **order engine**, not live-vs-sim — the
  trade service honours **Trade → Trade Simulation Mode** on its own, so `1` is
  correct in both. Setting it to `0` (as SierraChart's backtestable auto-trader
  samples do, via `!sc.GlobalTradeSimulationIsOn`) routes to the chart's internal
  back-test engine, which has no trade accounts, so the account-scoped flatten
  finds nothing to act on and logs *"No working orders to cancel for Symbol and
  Account"* against the non-sim side of the account.

## Position actions — flatten + cancel THIS CHART

Everything is chart-scoped. The study reads this chart's position with
`sc.GetTradePosition()` and acts with `sc.FlattenAndCancelAllOrders()` — both
resolve to the chart's own symbol and trade account, so **no account is ever
addressed by name**. That indirection is what kept failing silently: the by-name
flatten returned success while acting on a different side of the account than the
one actually holding the position.

So: apply the study to one chart of **each instrument and each account** you want
enforced. A breach on an instrument with no enforcer chart is not seen, and a
flatten no longer reaches your other symbols.

| # | Trigger (config field) | Fires when | Rate limit |
|---|---|---|---|
| 1 | **Daily stop hit** (`lockedOut`) | the chart's account is flagged locked-out AND holds a position → flatten & re-flatten on re-entry | every **5s** |
| 2 | **Per-position risk cap** (`maxOpenPositionRiskUsd`) | open position's unrealized loss ≤ −cap | every **5s** |
| 3 | **Max-contracts cap** (`maxContracts`) | absolute position size > cap | every **5s** |

### Which limits apply

Identifiers are still used to pick **which** limits apply — never to act. The
chart's `sc.SelectedTradeAccount` is matched against the configured accounts
(case-insensitive, and tolerant of a stale `(sim)` suffix on either side):

- **Match** → that account's limits, daily stop included.
- **No match** → the **strictest** position caps across your unmuted accounts, so
  an unrecognised account is capped rather than unlimited. The daily stop is
  skipped here on purpose: it is a fact about one specific account, and firing it
  off the fallback would flatten this chart because some *other* account hit its
  stop.
- **Muted** account matched → fully exempt, no rules.

Notes:

- Rule 1 **dominates** — if the account is locked out, rules 2/3 are not evaluated.
- One flatten serves all three rules, so the rate limit is shared, not per rule.
- A risk cap of **0 means "no cap"**, matching the daily stop's `> 0` rule. (0 is
  a settable value; read literally it would mean "flatten the instant the position
  isn't profitable", which fires on essentially every entry.)
- **Open P/L is priced by the study, not read from `pos.OpenProfitLoss`.** That
  field did not come back in account currency: a 1-contract NQ position reported
  `-2.50`, the raw *point* move — NQ ticks are $5.00, so a 1-lot can never be down
  $2.50. The study now computes
  `openPlUsd = qty × (LastTradePrice − AveragePrice) × (CurrencyValuePerTick ÷ TickSize)`
  (NQ: 5.00 ÷ 0.25 = $20/point). `qty` is signed, so shorts need no special case.
  Against a $200 cap the old comparison needed a **200-point** NQ move instead of
  10 — and the error scaled with each instrument's point value, so it was silently
  a different cap per symbol.
  If tick size, value per tick, last price or average price is unusable the rule
  is **skipped** (fail-open) and the diagnostic says `NOT PRICEABLE` — the study
  never compares an unpriced number against a dollar cap. The contracts cap is
  unit-free and still applies.
  The `risk ->` diagnostic line prints the whole conversion, so a wrong
  $/point points straight at the chart's Symbol Settings.
- The chart's status block reports **this chart's account only**. It previously
  counted lockouts across every configured account, so one account hitting its
  daily stop painted "DAILY STOP HIT" on every chart — including charts trading a
  healthy account with a winning position.
- The daily-stop lockout **never locks the platform**. It only flattens the
  offending account, so your other accounts stay fully tradable for the rest of
  the day. If you re-enter on a locked-out account, it's flattened again (within
  the 5s window).

## The platform lock (blocks all new order entry, platform-wide)

Engaged via `Trade → Trading Locked` (only if the **"Use Trading Locked"** input
is Yes). It is **cooldown-only** now:

- **Any cooldown running AND every enforced account flat on this symbol** → lock
  engages. Once flat you cannot open a **new** position until the cooldown ends.
  "Any cooldown" means **both** clocks the Cockpit shows: the manual timer you
  start with the **Start** button *and* the automatic post-close cooldown
  (`cooldownSec` after your last close, behind the `cooldownMinTrades` warm-up
  gate). The server resolves whichever is on the clock into a single
  `cooldownEndsAtUtc`, with the manual timer taking precedence while it runs —
  the study locks on that one field.
- **Cooldown running but a position is still open** → lock is **deferred**. The
  lock would also block your own closing order, so the study leaves you unlocked
  to manage/close the position; it locks on the first chart update after you go
  flat.
- **The cause is always shown.** Both cooldown headlines carry the reason the
  config sent (`cooldownReason`), so a locked platform is never unexplained:

  | Code | Chart label |
  |---|---|
  | `post_close` | `AFTER CLOSE` |
  | `manual_break` | `MANUAL BREAK` |
  | `revenge` | `REVENGE ENTRY` |
  | `cooldown_violation` | `RE-ENTERED TOO SOON` |
  | `size_escalation` | `SIZE JUMP` |
  | `consecutive_losses` | `LOSS STREAK` |
  | `approaching_stop` | `NEAR DAILY STOP` |
  | `daily_stop` | `DAILY STOP HIT` |
  | `overtrading` | `OVERTRADING` |

  The automatic window is always `post_close`. A manual timer is attributed at
  **start** time to the loudest still-unacknowledged tilt alert of the session
  (severity first, newest breaking ties), or `MANUAL BREAK` when nothing was
  firing. An unknown code prints verbatim rather than vanishing.
- **Daily-stop lockout** → never locks (see above).
- The study **takes ownership** of the lock for the duration of a cooldown
  (`WeOwnTradingLock`) and **re-asserts it every update**, so clearing `Trading
  Locked` by hand mid-cooldown just puts it straight back on. If `Trading Locked`
  was *already* on when the cooldown began, that's remembered
  (`LockPreexisting`) and the lock is left ON when the cooldown ends — the study
  never hands back a state you didn't have. On study removal/shutdown it releases
  only a lock it actually turned on, so you're never stuck.

> Multi-instance note: each study instance only sees its own chart's symbol, so
> "every account flat" is evaluated per symbol. If you run one instance per
> instrument, an instance can engage/defer the cooldown lock based on its own
> symbol's positions.

## When it displays messages

Two channels.

**On-chart status block (top-left), redrawn every frame.** Drawn with
SierraChart's `sc.Graphics` (SCGraphics) API so it renders whether or not "Use
OpenGL for Chart Graphics" is enabled (raw Windows GDI is invisible under
OpenGL). It is **not drawn when the study is hidden** (Studies dialog → Hide
Study). The headline color signals the mode:

| Headline | Color | Meaning |
|---|---|---|
| `WAITING FOR CONFIG…` / `CONNECTING…` / `WS DISCONNECTED` | yellow/red | connected but no config yet / handshaking / socket down |
| `WS DISCONNECTED - NOT ACTING` | yellow | socket down while we had config |
| `STALE CONFIG (Ns old) - NOT ACTING` | yellow | connected but no message (incl. heartbeat) in ~45s |
| `DISARMED (app setting)` | gray | app-side "Arm enforcement" off |
| `COOLDOWN LOCK m:ss (REASON)` | red | cooldown running and platform locked (you're flat) |
| `COOLDOWN m:ss - NOT LOCKED (REASON)` | yellow | cooldown running, lock deferred (position open, or lock input off) |
| `MONITORING` | green | armed and watching, nothing to enforce |

Second line: the WebSocket state — `ws: connected` (green) / `ws: connecting…`
(yellow) / `ws: DISCONNECTED (retrying)` (red). Below that: a red `DAILY STOP HIT
- FLATTENING & HOLDING FLAT` banner when applicable, and a rolling log of the
**last 6 actions** with `Ns ago` timestamps. With the **Verbose status text**
input on, a config-summary line is added (config age, account counts — total /
locked-out / risk-capped / contract-capped — and a `SIM MODE` marker when Trade
Simulation Mode is on); it's off by default since it rarely changes.

**SierraChart Message Log (audit trail).** Every action also writes a line via
`AddMessageToLog`: `study loaded - enforcer running` on start, each `FLATTEN
<account> (reason + numbers)`, `TRADING LOCKED (cooldown: LOSS STREAK)` — the
cause is named here too, so "why is my platform locked" is answerable from the
Message Log alone — `trading unlocked`,
`config parse failed`, and — with *Log WebSocket diagnostics* on — every
connection step (`[Worker] …`).

## Scope & caveats

- **Chart-scoped**: the study only sees, and only acts on, the chart it's applied
  to. Apply it to one chart of each instrument **and each account** you want
  enforced — an unenforced chart is simply unwatched.
- **Identifiers only choose limits**, never targets, so a name mismatch no longer
  disables enforcement — it falls back to your strictest caps (the daily stop
  still needs a match; see "Which limits apply" above). Simulated accounts are
  ingested as `"<account> (sim)"` to keep them off the live account of the same
  name; the config feed strips that suffix, and the study tolerates it on either
  side regardless.
- Turn on **Log WebSocket diagnostics** to see, every ~10s in the Message Log: the
  routing line (`simMode` / `sendToTradeService` / `selectedAccount` /
  `autoTradingEnabled`), every position SierraChart holds with its exact account
  and symbol strings, and which account's limits this chart resolved to.
- This is self-discipline tooling, not a hard guarantee — you can disarm it any
  time. For enforcement that survives SierraChart being closed, layer in
  SierraChart Global Profit/Loss Management and Rithmic auto-liquidation (see the
  README's "Layered defense").
