"""TradeStation API v3 OAuth2 read-only trade-activity adapter."""

from __future__ import annotations

import datetime as dt
import urllib.parse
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

AUTH_URL = "https://signin.tradestation.com/oauth/token"
LIVE_API = "https://api.tradestation.com/v3"
SIM_API = "https://sim-api.tradestation.com/v3"


class TradeStationAdapter(BrokerAdapter):
    broker_id = "tradestation"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return SIM_API if spec.environment == "paper" else LIVE_API

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        cid = spec.credentials.get("clientId", "").strip()
        csec = spec.credentials.get("clientSecret", "").strip()
        rtok = spec.credentials.get("refreshToken", "").strip()
        if not cid or not csec or not rtok:
            raise BrokerAdapterError("Missing TradeStation OAuth2 clientId, clientSecret, or refreshToken")

        tok_resp = http_json(
            "POST",
            AUTH_URL,
            form_body={
                "grant_type": "refresh_token",
                "client_id": cid,
                "client_secret": csec,
                "refresh_token": rtok,
            },
        )
        access_token = tok_resp.get("access_token") if isinstance(tok_resp, dict) else None
        if not access_token:
            raise BrokerAdapterError("TradeStation OAuth2 token refresh failed")

        headers = {"Authorization": f"Bearer {access_token}"}
        base = self._base(spec)
        accts_resp = http_json("GET", f"{base}/brokerage/accounts", headers=headers)
        accounts = accts_resp.get("Accounts") or []

        lookback = min(90, max(1, spec.backfill_days if mode == "backfill" else 2))
        since = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=lookback)).strftime("%Y-%m-%d")

        acct_ids = [str(a["AccountID"]) for a in accounts if isinstance(a, dict) and a.get("AccountID")]
        orders: List[Dict[str, Any]] = []
        if acct_ids:
            joined = ",".join(acct_ids)
            qs = urllib.parse.urlencode({"since": since})
            hist = http_json("GET", f"{base}/brokerage/accounts/{joined}/historicalorders?{qs}", headers=headers)
            orders = hist.get("Orders") or []

        return {
            "accounts": acct_ids,
            "orders": orders,
            "newRefreshToken": tok_resp.get("refresh_token"),
        }

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts = [str(a) for a in (raw.get("accounts") or [])]

        for order in raw.get("orders") or []:
            if not isinstance(order, dict):
                continue
            status = str(order.get("Status") or "").upper()
            if status not in ("FLL", "FLP", "FILLED"):
                continue
            acct = str(order.get("AccountID") or "TradeStation")
            ts = normalize_iso(order.get("ClosedDateTime") or order.get("OpenedDateTime"))
            price = float(order.get("FilledPrice") or 0)
            if not ts or price <= 0:
                continue
            for idx, leg in enumerate(order.get("Legs") or []):
                if not isinstance(leg, dict):
                    continue
                symbol = str(leg.get("Symbol") or "").strip().lstrip("@")
                action = str(leg.get("BuyOrSell") or "").lower()
                side = "buy" if "buy" in action else "sell" if "sell" in action else None
                qty = abs(float(leg.get("ExecQuantity") or leg.get("QuantityOrdered") or 0))
                if not symbol or not side or qty <= 0:
                    continue
                asset_raw = str(leg.get("AssetType") or "").upper()
                asset_class = (
                    "futures" if asset_raw == "FUTURE"
                    else "option" if asset_raw == "STOCKOPTION"
                    else "forex" if asset_raw == "FOREX"
                    else "equity"
                )
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct,
                        contract_symbol=symbol,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class=asset_class,
                        order_id=str(order.get("OrderID") or ""),
                        fill_id=f"{order.get('OrderID', '')}-{idx}",
                    )
                )

        rotated = {"refreshToken": str(raw["newRefreshToken"])} if raw.get("newRefreshToken") else None
        return SyncBatchResult(fills=fills, accounts=accounts, rotated_credentials=rotated)
