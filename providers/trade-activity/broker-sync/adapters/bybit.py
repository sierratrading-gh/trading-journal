"""Bybit V5 official read-only HMAC-SHA256 trade-activity adapter."""

from __future__ import annotations

import time
import urllib.parse
from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    hmac_sha256_hex,
    http_json,
    make_fill,
    ms_to_iso,
)

LIVE_API = "https://api.bybit.com"
DEMO_API = "https://api-testnet.bybit.com"


class BybitAdapter(BrokerAdapter):
    broker_id = "bybit"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return DEMO_API if spec.environment == "demo" else LIVE_API

    def _signed_get(self, base: str, path: str, params: Dict[str, Any], api_key: str, api_secret: str) -> Any:
        ts = str(int(time.time() * 1000))
        recv = "10000"
        qs = urllib.parse.urlencode(params)
        sign_payload = f"{ts}{api_key}{recv}{qs}"
        sig = hmac_sha256_hex(api_secret, sign_payload)
        headers = {
            "X-BAPI-API-KEY": api_key,
            "X-BAPI-TIMESTAMP": ts,
            "X-BAPI-RECV-WINDOW": recv,
            "X-BAPI-SIGN": sig,
        }
        return http_json("GET", f"{base}{path}?{qs}", headers=headers)

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        api_key = spec.credentials.get("apiKey", "").strip()
        api_secret = spec.credentials.get("apiSecret", "").strip()
        if not api_key or not api_secret:
            raise BrokerAdapterError("Missing Bybit apiKey or apiSecret")

        base = self._base(spec)
        executions: List[Dict[str, Any]] = []
        for category in ("linear", "inverse", "spot"):
            resp = self._signed_get(
                base,
                "/v5/execution/list",
                {"category": category, "limit": 100},
                api_key,
                api_secret,
            )
            if isinstance(resp, dict) and resp.get("retCode") not in (0, None):
                if category == "linear":
                    raise BrokerAdapterError(f"Bybit API error: {resp.get('retMsg')}")
                continue
            rows = (resp.get("result") or {}).get("list") or []
            executions.extend(rows)

        return {"executions": executions}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct_id = f"Bybit-{spec.environment}"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("executions") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("execQty") or 0))
            price = float(row.get("execPrice") or 0)
            ts_ms = row.get("execTime")
            if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts_ms:
                continue
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct_id,
                    contract_symbol=sym,
                    side=side,
                    qty=qty,
                    price=price,
                    exec_time_utc=ms_to_iso(int(ts_ms)),
                    asset_class="crypto",
                    order_id=str(row.get("orderId") or "") or None,
                    fill_id=str(row.get("execId") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct_id])
