package com.tradingjournal.motivewave;

import com.motivewave.platform.sdk.common.Enums;
import com.motivewave.platform.sdk.order_mgmt.Order;
import com.motivewave.platform.sdk.order_mgmt.OrderContext;
import com.motivewave.platform.sdk.study.Study;
import com.motivewave.platform.sdk.study.StudyHeader;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;

/**
 * Read-only MotiveWave SDK Study that forwards live fills and order updates to
 * Trading Journal's local `/api/ingest/*` endpoints. Never places or modifies orders.
 */
@StudyHeader(
    namespace = "com.tradingjournal",
    id = "TRADING_JOURNAL_FORWARDER",
    name = "Trading Journal Fill Forwarder",
    desc = "Read-only live fill & bracket order forwarder for Trading Journal.",
    menu = "Trading Journal",
    overlay = true,
    signals = false
)
public class TradingJournalForwarder extends Study {
    private static final String API_BASE_URL = "http://127.0.0.1:3001";
    private static final String INGEST_API_KEY = "PASTE_YOUR_INGEST_API_KEY_HERE";

    private final HttpClient http = HttpClient.newBuilder()
        .connectTimeout(Duration.ofSeconds(4))
        .build();

    @Override
    public void onOrderFilled(OrderContext ctx, Order order) {
        if (order == null) return;
        String acct = ctx != null && ctx.getAccount() != null ? ctx.getAccount().getName() : "MotiveWave";
        String sym = order.getInstrument() != null ? order.getInstrument().getSymbol() : "";
        String side = order.getAction() == Enums.OrderAction.BUY ? "buy" : "sell";
        double qty = Math.abs(order.getFilled());
        double price = order.getAvgFillPrice();
        if (sym.isEmpty() || qty <= 0 || price <= 0) return;

        String ts = Instant.now().toString();
        String json = String.format(
            "{\"source\":\"motivewave\",\"mode\":\"live\",\"fills\":[{\"source\":\"motivewave\",\"accountIdentifier\":\"%s\",\"contractSymbol\":\"%s\",\"side\":\"%s\",\"qty\":%s,\"price\":%s,\"execTimeUtc\":\"%s\",\"orderId\":\"%s\",\"fillId\":\"%s\",\"assetClass\":\"futures\"}]}",
            esc(acct), esc(sym), side, qty, price, ts, esc(order.getOrderId()), esc(order.getOrderId() + "-" + System.currentTimeMillis())
        );
        postAsync("/api/ingest/fills", json);
    }

    @Override
    public void onOrderModified(OrderContext ctx, Order order) {
        if (order == null) return;
        String acct = ctx != null && ctx.getAccount() != null ? ctx.getAccount().getName() : "MotiveWave";
        String sym = order.getInstrument() != null ? order.getInstrument().getSymbol() : "";
        if (sym.isEmpty()) return;
        String side = order.getAction() == Enums.OrderAction.BUY ? "buy" : "sell";
        double price = order.getStopPrice() > 0 ? order.getStopPrice() : order.getLimitPrice();
        String ts = Instant.now().toString();
        String json = String.format(
            "{\"source\":\"motivewave\",\"events\":[{\"source\":\"motivewave\",\"accountIdentifier\":\"%s\",\"contractSymbol\":\"%s\",\"serviceOrderId\":\"%s\",\"orderType\":\"%s\",\"side\":\"%s\",\"qty\":%s,\"price\":%s,\"status\":\"modified\",\"action\":\"modified\",\"eventTimeUtc\":\"%s\"}]}",
            esc(acct), esc(sym), esc(order.getOrderId()), esc(String.valueOf(order.getType())), side, order.getQuantity(), price, ts
        );
        postAsync("/api/ingest/order-events", json);
    }

    private void postAsync(String path, String json) {
        try {
            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(API_BASE_URL + path))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/json")
                .header("x-api-key", INGEST_API_KEY)
                .POST(HttpRequest.BodyPublishers.ofString(json))
                .build();
            http.sendAsync(req, HttpResponse.BodyHandlers.discarding());
        } catch (Exception ignored) {
            // Fail-open: never block MotiveWave execution.
        }
    }

    private static String esc(String v) {
        return v == null ? "" : v.replace("\\", "\\\\").replace("\"", "\\\"");
    }
}
