# NinjaTrader 8 — Live Fill & Order Forwarder

Read-only NinjaTrader 8 AddOn that forwards live fills and bracket/stop order updates directly to Trading Journal's local `/api/ingest/fills` and `/api/ingest/order-events` endpoints.

## Setup
1. Copy `TradingJournalForwarder.cs` into `Documents\NinjaTrader 8\bin\Custom\AddOns\`.
2. Open `TradingJournalForwarder.cs` in NinjaScript Editor and paste your `INGEST_API_KEY` from **Settings → Data** (or the Setup Wizard).
3. Press **F5** to compile. The AddOn attaches automatically to all connected accounts and runs strictly read-only (never places, modifies, or cancels orders).
