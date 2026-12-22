"""KuCoin V2 official read-only HMAC-SHA256 adapter."""

from __future__ import annotations

import time
from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    hmac_sha256_b64,
    http_json,
    make_fill,
    ms_to_iso,
)

KUCOIN_API = "https://api.kucoin.com"


class KucoinAdapter(BrokerAdapter):
    broker_id = "kucoin"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        passphrase = spec.credentials.get("passphrase", "").strip()
        if not key or not secret or not passphrase:
            raise BrokerAdapterError("Missing KuCoin apiKey, apiSecret, or passphrase")

        path = "/api/v1/fills?pageSize=100"
        ts = str(int(time.time() * 1000))
        sig = hmac_sha256_b64(secret, f"{ts}GET{path}")
        enc_pass = hmac_sha256_b64(secret, passphrase)
        headers = {
            "KC-API-KEY": key,
            "KC-API-SIGN": sig,
            "KC-API-TIMESTAMP": ts,
            "KC-API-PASSPHRASE": enc_pass,
            "KC-API-KEY-VERSION": "2",
        }
        resp = http_json("GET", f"{KUCOIN_API}{path}", headers=headers)
        if isinstance(resp, dict) and resp.get("code") not in ("200000", None):
            raise BrokerAdapterError(f"KuCoin API error: {resp.get('msg')}")
        items = (resp.get("data") or {}).get("items") if isinstance(resp, dict) else []
        return {"fills": items or []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = "KuCoin"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("fills") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("size") or 0))
            price = float(row.get("price") or 0)
            ts_ms = row.get("createdAt")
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
                    order_id=str(row.get("orderId") or "") or None,
                    fill_id=str(row.get("tradeId") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct])
