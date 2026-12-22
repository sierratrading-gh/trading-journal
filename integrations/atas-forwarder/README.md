# ATAS X — Live Fill & Order Forwarder

Read-only ATAS X ChartStrategy subscribing to `OnNewMyTrade` and `OnOrderChanged` to forward live executions and protective stop/bracket updates to Trading Journal's local `/api/ingest/*` endpoints.

## Setup
1. Compile `TradingJournalForwarder.cs` against `ATAS.Strategies.Chart.dll` and `ATAS.DataFeedsCore.dll`.
2. Copy the compiled DLL into `Documents\ATAS\Strategies\`.
3. Attach **Trading Journal Forwarder** to your chart and enter your `IngestApiKey` from **Settings → Data** (or the Setup Wizard).
