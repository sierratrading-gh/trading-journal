# Quantower — Live Fill & Order Forwarder

Read-only Quantower C# plugin subscribing to `Core.Instance.TradeAdded` and `Core.Instance.OrderAdded` and posting live fills + order updates to Trading Journal's local `/api/ingest/*` endpoints.

## Setup
1. Compile `TradingJournalForwarder.cs` against Quantower's `TradingPlatform.BusinessLayer.dll` (.NET 8).
2. Drop the resulting DLL into `Quantower\Settings\Scripts\Strategies\`.
3. Enable **Trading Journal Fill Forwarder** and set `ApiBaseUrl` (`http://127.0.0.1:3001`) and your `IngestApiKey` from **Settings → Data**.
