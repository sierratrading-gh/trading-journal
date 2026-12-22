"""Webull OpenAPI read-only trade-activity adapter."""

from __future__ import annotations

import base64
import hashlib
import hmac
import urllib.parse
import uuid
from typing import Any, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_json,
    make_fill,
    normalize_iso,
    utc_now_iso,
)

WEBULL_API = "https://api.webull.com"


class WebullAdapter(BrokerAdapter):
    broker_id = "webull"
    supports_websocket = False

    def _signed_get(self, path: str, query: Dict[str, str], app_key: str, app_secret: str) -> Any:
        ts = utc_now_iso()
        nonce = uuid.uuid4().hex
        host = "api.webull.com"
        hdrs = {
            "host": host,
            "x-app-key": app_key,
            "x-signature-algorithm": "HMAC-SHA1",
            "x-signature-nonce": nonce,
            "x-signature-version": "1.0",
            "x-timestamp": ts,
        }
        all_params = {**query, **hdrs}
        canonical = "&".join(f"{k}={all_params[k]}" for k in sorted(all_params))
        str_to_sign = urllib.parse.quote(f"{path}&{canonical}", safe="")
        sig = base64.b64encode(
            hmac.new(f"{app_secret}&".encode("utf-8"), str_to_sign.encode("utf-8"), hashlib.sha1).digest()
        ).decode("ascii")
        req_headers = {**hdrs, "x-signature": sig}
        qs = f"?{urllib.parse.urlencode(query)}" if query else ""
        return http_json("GET", f"{WEBULL_API}{path}{qs}", headers=req_headers)

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        app_key = spec.credentials.get("appKey", "").strip()
        app_secret = spec.credentials.get("appSecret", "").strip()
        if not app_key or not app_secret:
            raise BrokerAdapterError("Missing Webull appKey or appSecret")

        accts = self._signed_get("/account/list", {}, app_key, app_secret)
        acct_list = accts if isinstance(accts, list) else (accts.get("data") or [])
        accounts_out: List[Dict[str, Any]] = []
        for a in acct_list:
            if not isinstance(a, dict) or not a.get("account_id"):
                continue
            aid = str(a["account_id"])
            orders = self._signed_get(
                "/trade/orders/list-history-orders",
                {"account_id": aid, "page_size": "100"},
                app_key,
                app_secret,
            )
            order_list = orders if isinstance(orders, list) else (orders.get("orders") or orders.get("data") or [])
            accounts_out.append({"accountId": aid, "orders": order_list})
        return {"accounts": accounts_out}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []
        for acct in raw.get("accounts") or []:
            aid = str(acct.get("accountId") or "Webull")
            accounts.append(aid)
            for o in acct.get("orders") or []:
                if not isinstance(o, dict) or str(o.get("status") or "").upper() != "FILLED":
                    continue
                sym = str(o.get("symbol") or "").strip()
                side = str(o.get("side") or "").lower()
                qty = abs(float(o.get("filled_qty") or o.get("total_quantity") or 0))
                price = float(o.get("filled_price") or o.get("avg_price") or 0)
                ts = normalize_iso(o.get("filled_time") or o.get("place_time"))
                if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts:
                    continue
                inst_type = str(o.get("instrument_type") or "").upper()
                asset_class = "option" if "OPTION" in inst_type else "equity"
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=aid,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class=asset_class,
                        order_id=str(o.get("order_id") or "") or None,
                        fill_id=str(o.get("client_order_id") or o.get("order_id") or "") or None,
                    )
                )
        return SyncBatchResult(fills=fills, accounts=accounts)
