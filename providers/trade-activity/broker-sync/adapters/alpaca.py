"""Alpaca official REST + WebSocket live trade-activity adapter."""

from __future__ import annotations

import json
import urllib.parse
from typing import Any, Callable, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_json,
    make_fill,
    normalize_iso,
)

LIVE_API = "https://api.alpaca.markets"
PAPER_API = "https://paper-api.alpaca.markets"
LIVE_WS = "wss://api.alpaca.markets/stream"
PAPER_WS = "wss://paper-api.alpaca.markets/stream"


class AlpacaAdapter(BrokerAdapter):
    broker_id = "alpaca"
    supports_websocket = True

    def _base(self, spec: ConnectionSpec) -> tuple[str, str]:
        if spec.environment == "live":
            return LIVE_API, LIVE_WS
        return PAPER_API, PAPER_WS

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        if not key or not secret:
            raise BrokerAdapterError("Missing Alpaca apiKey or apiSecret")

        base, _ = self._base(spec)
        headers = {"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret}
        account = http_json("GET", f"{base}/v2/account", headers=headers)
        qs = urllib.parse.urlencode({"page_size": "100", "direction": "desc"})
        fills = http_json("GET", f"{base}/v2/account/activities/FILL?{qs}", headers=headers)
        return {
            "account": account if isinstance(account, dict) else {},
            "fills": fills if isinstance(fills, list) else [],
        }

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct_obj = raw.get("account") or {}
        acct_id = str(acct_obj.get("account_number") or acct_obj.get("id") or f"Alpaca-{spec.environment}")
        fills: List[Dict[str, Any]] = []

        for row in raw.get("fills") or []:
            if not isinstance(row, dict):
                continue
            symbol = str(row.get("symbol") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("qty") or 0))
            price = float(row.get("price") or 0)
            ts = normalize_iso(row.get("transaction_time"))
            if not symbol or side not in ("buy", "sell", "sell_short") or qty <= 0 or price <= 0 or not ts:
                continue
            asset_class = "crypto" if "/" in symbol or symbol.endswith("USD") and len(symbol) > 5 else "equity"
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct_id,
                    contract_symbol=symbol,
                    side="buy" if side == "buy" else "sell",
                    qty=qty,
                    price=price,
                    exec_time_utc=ts,
                    asset_class=asset_class,
                    order_id=str(row.get("order_id") or "") or None,
                    fill_id=str(row.get("id") or "") or None,
                )
            )

        return SyncBatchResult(fills=fills, accounts=[acct_id])

    def stream_live(
        self,
        spec: ConnectionSpec,
        on_batch: Callable[[SyncBatchResult], None],
        stop_flag: Any,
    ) -> bool:
        try:
            import websocket  # type: ignore
        except ImportError:
            return False

        _, ws_url = self._base(spec)
        ws = websocket.create_connection(ws_url, timeout=15)
        try:
            ws.send(json.dumps({
                "action": "auth",
                "key": spec.credentials.get("apiKey", ""),
                "secret": spec.credentials.get("apiSecret", ""),
            }))
            ws.send(json.dumps({"action": "listen", "data": {"streams": ["trade_updates"]}}))
            while not stop_flag.is_set():
                ws.settimeout(2.0)
                try:
                    raw_msg = ws.recv()
                except Exception:
                    continue
                msg = json.loads(raw_msg) if raw_msg else {}
                if msg.get("stream") != "trade_updates":
                    continue
                data = msg.get("data") or {}
                if data.get("event") not in ("fill", "partial_fill"):
                    continue
                order = data.get("order") or {}
                fill_row = {
                    "id": data.get("execution_id") or order.get("id"),
                    "order_id": order.get("id"),
                    "symbol": order.get("symbol"),
                    "side": order.get("side"),
                    "qty": data.get("qty") or order.get("filled_qty"),
                    "price": data.get("price") or order.get("filled_avg_price"),
                    "transaction_time": data.get("timestamp") or order.get("filled_at"),
                }
                batch = self.normalize({"account": {}, "fills": [fill_row]}, spec)
                if batch.fills:
                    on_batch(batch)
        finally:
            try:
                ws.close()
            except Exception:
                pass
        return True
