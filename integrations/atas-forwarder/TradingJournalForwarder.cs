// Read-only ATAS X Strategy that forwards live fills and order changes to
// Trading Journal's local `/api/ingest/fills` and `/api/ingest/order-events`
// endpoints. Strictly read-only: never submits, modifies, or cancels orders.
using System;
using System.ComponentModel.DataAnnotations;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using ATAS.DataFeedsCore;
using ATAS.Strategies.Chart;

namespace TradingJournal.Atas
{
    public class TradingJournalForwarder : ChartStrategy
    {
        [Display(Name = "API Base URL", GroupName = "Trading Journal", Order = 1)]
        public string ApiBaseUrl { get; set; } = "http://127.0.0.1:3001";

        [Display(Name = "Ingest API Key", GroupName = "Trading Journal", Order = 2)]
        public string IngestApiKey { get; set; } = "";

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };

        protected override void OnNewMyTrade(MyTrade myTrade)
        {
            if (myTrade == null || myTrade.Volume <= 0) return;
            var payload = new
            {
                source = "atas",
                mode = "live",
                fills = new[]
                {
                    new
                    {
                        source = "atas",
                        accountIdentifier = Portfolio?.AccountID ?? "ATAS",
                        contractSymbol = Security?.Code ?? "",
                        side = myTrade.Direction == OrderDirections.Buy ? "buy" : "sell",
                        qty = Math.Abs((double)myTrade.Volume),
                        price = (double)myTrade.Price,
                        execTimeUtc = myTrade.Time.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
                        orderId = myTrade.OrderId ?? "",
                        fillId = myTrade.Id ?? "",
                        assetClass = "futures"
                    }
                }
            };
            _ = PostAsync("/api/ingest/fills", payload);
        }

        protected override void OnOrderChanged(Order order)
        {
            if (order == null) return;
            var payload = new
            {
                source = "atas",
                events = new[]
                {
                    new
                    {
                        source = "atas",
                        accountIdentifier = Portfolio?.AccountID ?? "ATAS",
                        contractSymbol = Security?.Code ?? "",
                        serviceOrderId = order.Id ?? "",
                        orderType = order.Type.ToString(),
                        side = order.Direction == OrderDirections.Buy ? "buy" : "sell",
                        qty = (double)order.QuantityToFill,
                        price = (double)(order.TriggerPrice > 0 ? order.TriggerPrice : order.Price),
                        status = order.State == OrderStates.Done ? "filled" : order.State == OrderStates.Active ? "accepted" : "other",
                        action = order.State.ToString(),
                        eventTimeUtc = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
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
                // Fail-open: never block ATAS charting or order routing.
            }
        }
    }
}
