"""Crypto.com Exchange official read-only HMAC-SHA256 adapter."""

from __future__ import annotations

import time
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

CRYPTO_COM_API = "https://api.crypto.com/exchange/v1"


class CryptoComAdapter(BrokerAdapter):
    broker_id = "crypto-com"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        if not key or not secret:
            raise BrokerAdapterError("Missing Crypto.com apiKey or apiSecret")

        method = "private/get-trades"
        req_id = 1
        nonce = int(time.time() * 1000)
        params: Dict[str, Any] = {"limit": 100}
        param_str = "".join(f"{k}{params[k]}" for k in sorted(params))
        sig_payload = f"{method}{req_id}{key}{param_str}{nonce}"
        sig = hmac_sha256_hex(secret, sig_payload)

        body = {
            "id": req_id,
            "method": method,
            "api_key": key,
            "params": params,
            "sig": sig,
            "nonce": nonce,
        }
        resp = http_json("POST", f"{CRYPTO_COM_API}/{method}", json_body=body)
        if isinstance(resp, dict) and resp.get("code") not in (0, None):
            raise BrokerAdapterError(f"Crypto.com API error: {resp.get('message')}")
        rows = (resp.get("result") or {}).get("data") if isinstance(resp, dict) else []
        return {"trades": rows or []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = "Crypto.com"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("trades") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("instrument_name") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("traded_quantity") or 0))
            price = float(row.get("traded_price") or 0)
            ts_ms = row.get("create_time")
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
                    fill_id=str(row.get("trade_id") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct])
