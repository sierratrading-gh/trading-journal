"""Questrade official API adapter with automatic single-use refresh-token rotation."""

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

LOGIN_URL = "https://login.questrade.com/oauth2/token"


class QuestradeAdapter(BrokerAdapter):
    broker_id = "questrade"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        rtok = spec.credentials.get("refreshToken", "").strip()
        if not rtok:
            raise BrokerAdapterError("Missing Questrade refreshToken")

        qs = urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": rtok})
        tok = http_json("POST", f"{LOGIN_URL}?{qs}")
        access = tok.get("access_token") if isinstance(tok, dict) else None
        api_server = str(tok.get("api_server") or "").rstrip("/") if isinstance(tok, dict) else ""
        if not access or not api_server:
            raise BrokerAdapterError("Questrade token refresh failed")

        headers = {"Authorization": f"Bearer {access}"}
        accts_resp = http_json("GET", f"{api_server}/v1/accounts", headers=headers)
        acct_list = accts_resp.get("accounts") if isinstance(accts_resp, dict) else []

        now = dt.datetime.now(dt.timezone.utc)
        lookback = min(30, max(1, spec.backfill_days if mode == "backfill" else 2))
        start = (now - dt.timedelta(days=lookback)).strftime("%Y-%m-%dT00:00:00-00:00")
        end = now.strftime("%Y-%m-%dT23:59:59-00:00")

        accounts_out: List[Dict[str, Any]] = []
        for a in (acct_list or []):
            num = str(a.get("number") or "")
            if not num:
                continue
            eqs = urllib.parse.urlencode({"startTime": start, "endTime": end})
            execs = http_json("GET", f"{api_server}/v1/accounts/{num}/executions?{eqs}", headers=headers)
            accounts_out.append({
                "number": num,
                "executions": execs.get("executions") if isinstance(execs, dict) else [],
            })

        return {"accounts": accounts_out, "newRefreshToken": tok.get("refresh_token")}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []
        for acct in raw.get("accounts") or []:
            num = str(acct.get("number") or "Questrade")
            accounts.append(num)
            for ex in acct.get("executions") or []:
                if not isinstance(ex, dict):
                    continue
                sym = str(ex.get("symbol") or "").strip()
                side_raw = str(ex.get("side") or "").lower()
                side = "buy" if "buy" in side_raw else "sell" if "sell" in side_raw else None
                qty = abs(float(ex.get("quantity") or 0))
                price = float(ex.get("price") or 0)
                ts = normalize_iso(ex.get("timestamp"))
                if not sym or not side or qty <= 0 or price <= 0 or not ts:
                    continue
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=num,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class="equity",
                        order_id=str(ex.get("orderId") or "") or None,
                        fill_id=str(ex.get("id") or "") or None,
                    )
                )
        rotated = {"refreshToken": str(raw["newRefreshToken"])} if raw.get("newRefreshToken") else None
        return SyncBatchResult(fills=fills, accounts=accounts, rotated_credentials=rotated)
