"""OKX V5 official read-only HMAC-SHA256 adapter."""

from __future__ import annotations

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
    utc_now_iso,
)

OKX_API = "https://www.okx.com"


class OkxAdapter(BrokerAdapter):
    broker_id = "okx"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        passphrase = spec.credentials.get("passphrase", "").strip()
        if not key or not secret or not passphrase:
            raise BrokerAdapterError("Missing OKX apiKey, apiSecret, or passphrase")

        path = "/api/v5/trade/fills-history?instType=SWAP&limit=100"
        ts = utc_now_iso()
        sig = hmac_sha256_b64(secret, f"{ts}GET{path}")
        headers = {
            "OK-ACCESS-KEY": key,
            "OK-ACCESS-SIGN": sig,
            "OK-ACCESS-TIMESTAMP": ts,
            "OK-ACCESS-PASSPHRASE": passphrase,
        }
        if spec.environment == "demo":
            headers["x-simulated-trading"] = "1"
        resp = http_json("GET", f"{OKX_API}{path}", headers=headers)
        if isinstance(resp, dict) and resp.get("code") not in ("0", 0, None):
            raise BrokerAdapterError(f"OKX API error: {resp.get('msg')}")
        return {"fills": resp.get("data") if isinstance(resp, dict) else []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = f"OKX-{spec.environment}"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("fills") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("instId") or "").strip()
            side = str(row.get("side") or "").lower()
            qty = abs(float(row.get("fillSz") or 0))
            price = float(row.get("fillPx") or 0)
            ts_ms = row.get("ts")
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
                    order_id=str(row.get("ordId") or "") or None,
                    fill_id=str(row.get("tradeId") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct])
