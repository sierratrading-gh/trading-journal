// Read-only NinjaTrader 8 AddOn that forwards live executions and order-lifecycle
// events to Trading Journal's local `/api/ingest/fills` and `/api/ingest/order-events`
// endpoints. Never places, modifies, or cancels orders.
using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using NinjaTrader.Cbi;
using NinjaTrader.Gui.Tools;
using NinjaTrader.NinjaScript;

namespace NinjaTrader.NinjaScript.AddOns
{
    public class TradingJournalForwarder : AddOnBase
    {
        // Configure your local Trading Journal URL and Ingest API Key (from Settings -> Data).
        private const string ApiBaseUrl = "http://127.0.0.1:3001";
        private const string IngestApiKey = "PASTE_YOUR_INGEST_API_KEY_HERE";

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        protected override void OnStateChange()
        {
            if (State == State.SetDefaults)
            {
                Name = "TradingJournalForwarder";
                Description = "Read-only live fill & bracket order forwarder for Trading Journal.";
            }
            else if (State == State.Active)
            {
                lock (Account.All)
                {
                    foreach (Account acct in Account.All)
                    {
                        acct.ExecutionUpdate += OnExecutionUpdate;
                        acct.OrderUpdate += OnOrderUpdate;
                    }
                }
            }
            else if (State == State.Terminated)
            {
                lock (Account.All)
                {
                    foreach (Account acct in Account.All)
                    {
                        acct.ExecutionUpdate -= OnExecutionUpdate;
                        acct.OrderUpdate -= OnOrderUpdate;
                    }
                }
            }
        }

        private void OnExecutionUpdate(object sender, ExecutionEventArgs e)
        {
            if (e?.Execution == null || e.Quantity <= 0) return;
            var exec = e.Execution;
            var side = (exec.Order?.OrderAction == OrderAction.Buy || exec.Order?.OrderAction == OrderAction.BuyToCover)
                ? "buy"
                : "sell";

            var payload = new Dictionary<string, object>
            {
                ["source"] = "ninjatrader",
                ["mode"] = "live",
                ["fills"] = new[]
                {
                    new Dictionary<string, object>
                    {
                        ["source"] = "ninjatrader",
                        ["accountIdentifier"] = exec.Account?.Name ?? "NinjaTrader",
                        ["contractSymbol"] = exec.Instrument?.FullName ?? exec.Instrument?.MasterInstrument?.Name ?? "",
                        ["side"] = side,
                        ["qty"] = Math.Abs(e.Quantity),
                        ["price"] = e.Price,
                        ["execTimeUtc"] = e.Time.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
                        ["orderId"] = exec.OrderId ?? "",
                        ["fillId"] = exec.ExecutionId ?? "",
                        ["assetClass"] = "futures"
                    }
                }
            };
            _ = PostAsync("/api/ingest/fills", payload);
        }

        private void OnOrderUpdate(object sender, OrderEventArgs e)
        {
            if (e?.Order == null) return;
            var o = e.Order;
            var status = MapOrderState(e.OrderState);
            var payload = new Dictionary<string, object>
            {
                ["source"] = "ninjatrader",
                ["events"] = new[]
                {
                    new Dictionary<string, object>
                    {
                        ["source"] = "ninjatrader",
                        ["accountIdentifier"] = o.Account?.Name ?? "NinjaTrader",
                        ["contractSymbol"] = o.Instrument?.FullName ?? o.Instrument?.MasterInstrument?.Name ?? "",
                        ["serviceOrderId"] = o.OrderId ?? "",
                        ["orderType"] = o.OrderType.ToString(),
                        ["side"] = (o.OrderAction == OrderAction.Buy || o.OrderAction == OrderAction.BuyToCover) ? "buy" : "sell",
                        ["qty"] = o.Quantity,
                        ["filledQty"] = e.Filled,
                        ["price"] = o.StopPrice > 0 ? o.StopPrice : o.LimitPrice,
                        ["status"] = status,
                        ["action"] = e.OrderState.ToString(),
                        ["eventTimeUtc"] = e.Time.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
                    }
                }
            };
            _ = PostAsync("/api/ingest/order-events", payload);
        }

        private static string MapOrderState(OrderState s)
        {
            switch (s)
            {
                case OrderState.Submitted: return "submitted";
                case OrderState.Accepted:
                case OrderState.Working: return "accepted";
                case OrderState.ChangeSubmitted: return "modified";
                case OrderState.Cancelled: return "canceled";
                case OrderState.PartFilled: return "partial_fill";
                case OrderState.Filled: return "filled";
                case OrderState.Rejected: return "rejected";
                default: return "other";
            }
        }

        private async Task PostAsync(string path, object body)
        {
            try
            {
                var req = new HttpRequestMessage(HttpMethod.Post, ApiBaseUrl.TrimEnd('/') + path)
                {
                    Content = new StringContent(_json.Serialize(body), Encoding.UTF8, "application/json")
                };
                req.Headers.Add("x-api-key", IngestApiKey);
                await Http.SendAsync(req).ConfigureAwait(false);
            }
            catch
            {
                // Fail-open: never block NinjaTrader UI or order routing.
            }
        }
    }
}
