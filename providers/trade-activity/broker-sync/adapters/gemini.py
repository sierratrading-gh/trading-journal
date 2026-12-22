"""Gemini official auditor-role HMAC-SHA384 read-only adapter."""

from __future__ import annotations

import base64
import json
import time
from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    hmac_sha384_hex,
    http_json,
    make_fill,
    ms_to_iso,
)

LIVE_API = "https://api.gemini.com"
SANDBOX_API = "https://api.sandbox.gemini.com"


class GeminiAdapter(BrokerAdapter):
    broker_id = "gemini"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return SANDBOX_API if spec.environment == "demo" else LIVE_API

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        if not key or not secret:
            raise BrokerAdapterError("Missing Gemini apiKey or apiSecret")

        path = "/v1/mytrades"
        payload = {"request": path, "nonce": str(int(time.time() * 1000)), "limit_trades": 100}
        b64 = base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
        sig = hmac_sha384_hex(secret, b64)
        headers = {
            "X-GEMINI-APIKEY": key,
            "X-GEMINI-PAYLOAD": b64,
            "X-GEMINI-SIGNATURE": sig,
            "Cache-Control": "no-cache",
        }
        rows = http_json("POST", f"{self._base(spec)}{path}", headers=headers)
        return {"trades": rows if isinstance(rows, list) else []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = f"Gemini-{spec.environment}"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("trades") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip()
            side = str(row.get("type") or "").lower()
            qty = abs(float(row.get("amount") or 0))
            price = float(row.get("price") or 0)
            ts_ms = row.get("timestampms")
            if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts_ms:
                continue
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct,
                    contract_symbol=sym,
                    side=side,
                    qty=qty,
                    price=price,
                    exec_time_utc=ms_to_iso(int(ts_ms)),
                    asset_class="crypto",
                    order_id=str(row.get("order_id") or "") or None,
                    fill_id=str(row.get("tid") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct])
