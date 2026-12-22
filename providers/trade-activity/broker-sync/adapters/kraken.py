"""Kraken official read-only HMAC-SHA512 adapter."""

from __future__ import annotations

import base64
import hashlib
import time
import urllib.parse
from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    hmac_sha512_b64,
    http_json,
    make_fill,
    sec_to_iso,
)

KRAKEN_API = "https://api.kraken.com"


class KrakenAdapter(BrokerAdapter):
    broker_id = "kraken"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        key = spec.credentials.get("apiKey", "").strip()
        secret = spec.credentials.get("apiSecret", "").strip()
        if not key or not secret:
            raise BrokerAdapterError("Missing Kraken apiKey or apiSecret")

        path = "/0/private/TradesHistory"
        nonce = str(int(time.time() * 1000))
        form = {"nonce": nonce}
        post_data = urllib.parse.urlencode(form)
        encoded = (nonce + post_data).encode("utf-8")
        message = path.encode("utf-8") + hashlib.sha256(encoded).digest()
        sig = hmac_sha512_b64(base64.b64decode(secret), message)

        resp = http_json(
            "POST",
            f"{KRAKEN_API}{path}",
            headers={"API-Key": key, "API-Sign": sig},
            form_body=form,
        )
        if isinstance(resp, dict) and resp.get("error"):
            raise BrokerAdapterError(f"Kraken API error: {resp['error']}")
        trades = (resp.get("result") or {}).get("trades") if isinstance(resp, dict) else {}
        return {"trades": trades or {}}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = "Kraken"
        fills: List[Dict[str, Any]] = []
        trades = raw.get("trades") or {}
        if isinstance(trades, dict):
            for tid, row in trades.items():
                if not isinstance(row, dict):
                    continue
                sym = str(row.get("pair") or "").strip()
                side = str(row.get("type") or "").lower()
                qty = abs(float(row.get("vol") or 0))
                price = float(row.get("price") or 0)
                ts_sec = row.get("time")
                if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts_sec:
                    continue
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=sec_to_iso(float(ts_sec)),
                        asset_class="crypto",
                        order_id=str(row.get("ordertxid") or "") or None,
                        fill_id=str(tid),
                    )
                )
        return SyncBatchResult(fills=fills, accounts=[acct])
