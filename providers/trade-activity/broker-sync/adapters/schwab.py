"""Charles Schwab Trader API OAuth2 read-only adapter."""

from __future__ import annotations

import base64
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

TOKEN_URL = "https://api.schwabapi.com/v1/oauth/token"
API_BASE = "https://api.schwabapi.com/trader/v1"


class SchwabAdapter(BrokerAdapter):
    broker_id = "schwab"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        cid = spec.credentials.get("clientId", "").strip()
        csec = spec.credentials.get("clientSecret", "").strip()
        rtok = spec.credentials.get("refreshToken", "").strip()
        if not cid or not csec or not rtok:
            raise BrokerAdapterError("Missing Schwab clientId, clientSecret, or refreshToken")

        basic = base64.b64encode(f"{cid}:{csec}".encode("utf-8")).decode("ascii")
        tok = http_json(
            "POST",
            TOKEN_URL,
            headers={"Authorization": f"Basic {basic}"},
            form_body={"grant_type": "refresh_token", "refresh_token": rtok},
        )
        access_token = tok.get("access_token") if isinstance(tok, dict) else None
        if not access_token:
            raise BrokerAdapterError("Schwab OAuth2 token refresh failed")

        headers = {"Authorization": f"Bearer {access_token}"}
        accts = http_json("GET", f"{API_BASE}/accounts/accountNumbers", headers=headers)
        now = dt.datetime.now(dt.timezone.utc)
        lookback = min(60, max(1, spec.backfill_days if mode == "backfill" else 2))
        start = (now - dt.timedelta(days=lookback)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        end = now.strftime("%Y-%m-%dT%H:%M:%S.000Z")

        accounts_out: List[Dict[str, Any]] = []
        for a in (accts if isinstance(accts, list) else []):
            num = str(a.get("accountNumber") or "")
            hval = str(a.get("hashValue") or "")
            if not hval:
                continue
            qs = urllib.parse.urlencode({"types": "TRADE", "startDate": start, "endDate": end})
            txs = http_json("GET", f"{API_BASE}/accounts/{hval}/transactions?{qs}", headers=headers)
            accounts_out.append({"accountNumber": num or hval[:8], "transactions": txs if isinstance(txs, list) else []})

        return {"accounts": accounts_out, "newRefreshToken": tok.get("refresh_token")}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []

        for acct in raw.get("accounts") or []:
            acct_num = str(acct.get("accountNumber") or "Schwab")
            accounts.append(acct_num)
            for tx in acct.get("transactions") or []:
                if not isinstance(tx, dict):
                    continue
                ts = normalize_iso(tx.get("time") or tx.get("tradeDate"))
                oid = str(tx.get("orderId") or "") or None
                tx_id = str(tx.get("activityId") or "") or None
                for idx, item in enumerate(tx.get("transferItems") or []):
                    if not isinstance(item, dict):
                        continue
                    inst = item.get("instrument") or {}
                    sym = str(inst.get("symbol") or "").strip()
                    qty_raw = float(item.get("amount") or 0)
                    price = float(item.get("price") or 0)
                    if not sym or qty_raw == 0 or price <= 0 or not ts:
                        continue
                    asset_type = str(inst.get("assetType") or "").upper()
                    asset_class = (
                        "futures" if asset_type == "FUTURE"
                        else "option" if asset_type == "OPTION"
                        else "forex" if asset_type == "FOREX"
                        else "equity"
                    )
                    fills.append(
                        make_fill(
                            source=self.broker_id,
                            account_identifier=acct_num,
                            contract_symbol=sym,
                            side="buy" if qty_raw > 0 else "sell",
                            qty=abs(qty_raw),
                            price=price,
                            exec_time_utc=ts,
                            asset_class=asset_class,
                            order_id=oid,
                            fill_id=f"{tx_id}-{idx}" if tx_id else None,
                        )
                    )

        rotated = {"refreshToken": str(raw["newRefreshToken"])} if raw.get("newRefreshToken") else None
        return SyncBatchResult(fills=fills, accounts=accounts, rotated_credentials=rotated)
