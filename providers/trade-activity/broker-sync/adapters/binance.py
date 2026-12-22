"""Binance USD-M Futures official read-only HMAC-SHA256 adapter."""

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

LIVE_FAPI = "https://fapi.binance.com"
DEMO_FAPI = "https://testnet.binancefuture.com"


class BinanceAdapter(BrokerAdapter):
    broker_id = "binance"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return DEMO_FAPI if spec.environment == "demo" else LIVE_FAPI

    def _signed_get(self, base: str, path: str, params: Dict[str, Any], api_key: str, api_secret: str) -> Any:
        q = dict(params)
        q["timestamp"] = int(time.time() * 1000)
        q["recvWindow"] = 10000
        qs = urllib.parse.urlencode(q)
        sig = hmac_sha256_hex(api_secret, qs)
        url = f"{base}{path}?{qs}&signature={sig}"
        return http_json("GET", url, headers={"X-MBX-APIKEY": api_key})

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        api_key = spec.credentials.get("apiKey", "").strip()
        api_secret = spec.credentials.get("apiSecret", "").strip()
        if not api_key or not api_secret:
            raise BrokerAdapterError("Missing Binance apiKey or apiSecret")

        base = self._base(spec)
        account = self._signed_get(base, "/fapi/v2/account", {}, api_key, api_secret)

        # Collect symbols with recent activity or open positions
        symbols = sorted({
            str(p["symbol"])
            for p in (account.get("positions") or [])
            if isinstance(p, dict) and p.get("symbol") and (
                float(p.get("positionAmt") or 0) != 0 or float(p.get("initialMargin") or 0) != 0
            )
        })

        trades: List[Dict[str, Any]] = []
        start_ms = int((time.time() - min(7, max(1, spec.backfill_days)) * 86400) * 1000)
        for sym in symbols[:25]:
            rows = self._signed_get(
                base,
                "/fapi/v1/userTrades",
                {"symbol": sym, "startTime": start_ms, "limit": 500},
                api_key,
                api_secret,
            )
            if isinstance(rows, list):
                trades.extend(rows)

        return {"account": account, "trades": trades}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct_id = f"Binance-Futures-{spec.environment}"
        fills: List[Dict[str, Any]] = []
        for row in raw.get("trades") or []:
            if not isinstance(row, dict):
                continue
            sym = str(row.get("symbol") or "").strip()
            qty = abs(float(row.get("qty") or 0))
            price = float(row.get("price") or 0)
            ts_ms = row.get("time")
            side = str(row.get("side") or "").lower()
            if not sym or qty <= 0 or price <= 0 or not ts_ms or side not in ("buy", "sell"):
                continue
            pos_side = str(row.get("positionSide") or "BOTH").upper()
            acct = f"{acct_id}-{pos_side}" if pos_side in ("LONG", "SHORT") else acct_id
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
                    fill_id=str(row.get("id") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct_id])
