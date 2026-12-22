// Read-only Quantower plugin that forwards live trades and order events to
// Trading Journal's local `/api/ingest/fills` and `/api/ingest/order-events`
// endpoints. Never places, modifies, or cancels orders.
using System;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using TradingPlatform.BusinessLayer;

namespace TradingJournal.Quantower
{
    public class TradingJournalForwarder : Strategy
    {
        [InputParameter("API Base URL", 1)]
        public string ApiBaseUrl = "http://127.0.0.1:3001";

        [InputParameter("Ingest API Key", 2)]
        public string IngestApiKey = "";

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };

        public TradingJournalForwarder()
        {
            Name = "Trading Journal Fill Forwarder";
            Description = "Read-only live fill & order event forwarder for Trading Journal.";
        }

        protected override void OnRun()
        {
            Core.Instance.TradeAdded += OnTradeAdded;
            Core.Instance.OrderAdded += OnOrderAdded;
        }

        protected override void OnStop()
        {
            Core.Instance.TradeAdded -= OnTradeAdded;
            Core.Instance.OrderAdded -= OnOrderAdded;
        }

        private void OnTradeAdded(Trade trade)
        {
            if (trade == null || trade.Quantity <= 0) return;
            var payload = new
            {
                source = "quantower",
                mode = "live",
                fills = new[]
                {
                    new
                    {
                        source = "quantower",
                        accountIdentifier = trade.Account?.Id ?? "Quantower",
                        contractSymbol = trade.Symbol?.Name ?? "",
                        side = trade.Side == Side.Buy ? "buy" : "sell",
                        qty = Math.Abs(trade.Quantity),
                        price = trade.Price,
                        execTimeUtc = trade.DateTime.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
                        orderId = trade.OrderId ?? "",
                        fillId = trade.Id ?? "",
                        assetClass = "futures"
                    }
                }
            };
            _ = PostAsync("/api/ingest/fills", payload);
        }

        private void OnOrderAdded(Order order)
        {
            if (order == null) return;
            var payload = new
            {
                source = "quantower",
                events = new[]
                {
                    new
                    {
                        source = "quantower",
                        accountIdentifier = order.Account?.Id ?? "Quantower",
                        contractSymbol = order.Symbol?.Name ?? "",
                        serviceOrderId = order.Id ?? "",
                        orderType = order.OrderTypeId ?? "",
                        side = order.Side == Side.Buy ? "buy" : "sell",
                        qty = order.TotalQuantity,
                        filledQty = order.FilledQuantity,
                        price = order.TriggerPrice > 0 ? order.TriggerPrice : order.Price,
                        status = "accepted",
                        action = order.Status.ToString(),
                        eventTimeUtc = order.LastUpdateTime.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
                    }
                }
            };
            _ = PostAsync("/api/ingest/order-events", payload);
        }

        private async Task PostAsync(string path, object body)
        {
            if (string.IsNullOrWhiteSpace(IngestApiKey)) return;
            try
            {
                var json = JsonSerializer.Serialize(body);
                var req = new HttpRequestMessage(HttpMethod.Post, ApiBaseUrl.TrimEnd('/') + path)
                {
                    Content = new StringContent(json, Encoding.UTF8, "application/json")
                };
                req.Headers.Add("x-api-key", IngestApiKey.Trim());
                await Http.SendAsync(req).ConfigureAwait(false);
            }
            catch
            {
                // Fail-open: never block Quantower.
            }
        }
    }
}
