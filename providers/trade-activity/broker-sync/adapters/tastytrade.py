"""tastytrade official API adapter (rotating remember-token + futures/equity/option fills)."""

from __future__ import annotations

import datetime as dt
import urllib.parse
from typing import Any, Dict, List, Optional

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_json,
    make_fill,
    normalize_iso,
)

LIVE_API = "https://api.tastyworks.com"
CERT_API = "https://api.cert.tastyworks.com"


class TastytradeAdapter(BrokerAdapter):
    broker_id = "tastytrade"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return CERT_API if spec.environment == "demo" else LIVE_API

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        base = self._base(spec)
        username = spec.credentials.get("username", "").strip()
        remember_token = spec.credentials.get("rememberToken", "").strip()
        password = spec.credentials.get("password", "").strip()
        if not username or (not remember_token and not password):
            raise BrokerAdapterError("Missing tastytrade username and password or rememberToken")

        login_body: Dict[str, Any] = {"login": username, "remember-me": True}
        if remember_token:
            login_body["remember-token"] = remember_token
        else:
            login_body["password"] = password

        sess = http_json("POST", f"{base}/sessions", json_body=login_body)
        data = sess.get("data") if isinstance(sess, dict) else None
        if not isinstance(data, dict) or not data.get("session-token"):
            raise BrokerAdapterError("tastytrade session login failed")

        token = str(data["session-token"])
        new_remember: Optional[str] = data.get("remember-token")
        headers = {"Authorization": token}

        accts_resp = http_json("GET", f"{base}/customers/me/accounts", headers=headers)
        items = (accts_resp.get("data") or {}).get("items") or []

        lookback = max(1, spec.backfill_days if mode == "backfill" else 2)
        start_date = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=lookback)).strftime("%Y-%m-%d")

        accounts_out: List[Dict[str, Any]] = []
        for item in items:
            acct = item.get("account") if isinstance(item, dict) else None
            if not isinstance(acct, dict) or not acct.get("account-number"):
                continue
            acct_num = str(acct["account-number"])
            qs = urllib.parse.urlencode({"start-date": start_date, "type": "Trade", "per-page": "250"})
            tx_resp = http_json("GET", f"{base}/accounts/{acct_num}/transactions?{qs}", headers=headers)
            txs = (tx_resp.get("data") or {}).get("items") or []
            accounts_out.append({"accountNumber": acct_num, "transactions": txs})

        return {"accounts": accounts_out, "newRememberToken": new_remember}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []

        for acct in raw.get("accounts") or []:
            acct_num = str(acct.get("accountNumber") or "tastytrade")
            accounts.append(acct_num)
            for tx in acct.get("transactions") or []:
                if not isinstance(tx, dict):
                    continue
                symbol = str(tx.get("symbol") or "").strip().lstrip("/")
                action = str(tx.get("action") or "").lower()
                side = "buy" if "buy" in action else "sell" if "sell" in action else None
                qty = abs(float(tx.get("quantity") or 0))
                price = float(tx.get("price") or 0)
                ts = normalize_iso(tx.get("executed-at"))
                if not symbol or not side or qty <= 0 or price <= 0 or not ts:
                    continue
                inst_type = str(tx.get("instrument-type") or "").lower()
                asset_class = (
                    "futures" if "future" in inst_type
                    else "option" if "option" in inst_type
                    else "crypto" if "crypto" in inst_type
                    else "equity"
                )
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct_num,
                        contract_symbol=symbol,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class=asset_class,
                        order_id=str(tx["order-id"]) if tx.get("order-id") is not None else None,
                        fill_id=str(tx["id"]) if tx.get("id") is not None else None,
                    )
                )

        rotated = {"rememberToken": str(raw["newRememberToken"])} if raw.get("newRememberToken") else None
        return SyncBatchResult(fills=fills, accounts=accounts, rotated_credentials=rotated)
