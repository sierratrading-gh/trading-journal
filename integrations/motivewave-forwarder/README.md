# MotiveWave — Live Fill & Order Forwarder

Read-only MotiveWave Java SDK Study forwarding live fills (`onOrderFilled`) and order modifications (`onOrderModified`) to Trading Journal's local `/api/ingest/*` endpoints.

## Setup
1. Update `INGEST_API_KEY` in `TradingJournalForwarder.java` using the key from **Settings → Data** (or the Setup Wizard).
2. Compile against `mwave_sdk.jar` (Java 11+) and place the compiled class/jar into your MotiveWave extensions directory.
3. Attach **Trading Journal Fill Forwarder** to any chart in your workspace.
