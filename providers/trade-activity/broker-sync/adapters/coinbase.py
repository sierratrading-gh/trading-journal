"""Coinbase Advanced Trade official read-only adapter."""

from __future__ import annotations

from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_json,
    make_fill,
    normalize_iso,
)

COINBASE_API = "https://api.coinbase.com"


class CoinbaseAdapter(BrokerAdapter):
    broker_id = "coinbase"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        token = spec.credentials.get("accessToken", "").strip()
        if not token:
            raise BrokerAdapterError("Missing Coinbase accessToken")
        headers = {"Authorization": f"Bearer {token}"}
        resp = http_json("GET", f"{COINBASE_API}/api/v3/brokerage/orders/historical/fills?limit=100", headers=headers)
        return {"fills": resp.get("fills") if isinstance(resp, dict) else []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = "Coinbase"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("fills") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("product_id") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("size") or 0))
            price = float(row.get("price") or 0)
            ts = normalize_iso(row.get("trade_time"))
            if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts:
                continue
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct,
                    contract_symbol=sym,
                    side=side,
                    qty=qty,
                    price=price,
                    exec_time_utc=ts,
                    asset_class="crypto",
                    order_id=str(row.get("order_id") or "") or None,
                    fill_id=str(row.get("trade_id") or row.get("entry_id") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct])
