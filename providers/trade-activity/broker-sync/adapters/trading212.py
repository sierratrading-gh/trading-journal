"""Trading 212 official read-only API adapter."""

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

LIVE_API = "https://live.trading212.com/api/v0"
DEMO_API = "https://demo.trading212.com/api/v0"


class Trading212Adapter(BrokerAdapter):
    broker_id = "trading212"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return DEMO_API if spec.environment == "demo" else LIVE_API

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        api_key = spec.credentials.get("apiKey", "").strip()
        if not api_key:
            raise BrokerAdapterError("Missing Trading 212 apiKey")
        base = self._base(spec)
        headers = {"Authorization": api_key}
        info = http_json("GET", f"{base}/equity/account/info", headers=headers)
        orders = http_json("GET", f"{base}/equity/history/orders?limit=50", headers=headers)
        return {
            "account": info if isinstance(info, dict) else {},
            "orders": orders.get("items") if isinstance(orders, dict) else [],
        }

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = raw.get("account") or {}
        aid = f"T212-{acct.get('id', spec.environment)}"
        fills: List[Dict[str, Any]] = []
        for o in raw.get("orders") or []:
            if not isinstance(o, dict) or str(o.get("status") or "").upper() != "FILLED":
                continue
            sym = str(o.get("ticker") or "").split("_")[0].strip()
            qty_raw = float(o.get("filledQuantity") or o.get("orderedQuantity") or 0)
            price = float(o.get("fillPrice") or 0)
            ts = normalize_iso(o.get("dateExecuted") or o.get("dateModified"))
            if not sym or qty_raw == 0 or price <= 0 or not ts:
                continue
            side = "buy" if qty_raw > 0 else "sell"
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=aid,
                    contract_symbol=sym,
                    side=side,
                    qty=abs(qty_raw),
                    price=price,
                    exec_time_utc=ts,
                    asset_class="equity",
                    order_id=str(o.get("id") or "") or None,
                    fill_id=str(o.get("id") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[aid])
