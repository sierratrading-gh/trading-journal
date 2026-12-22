"""Topstep (ProjectX Gateway) official read-only trade-activity adapter."""

from __future__ import annotations

import datetime as dt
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

TOPSTEP_API = "https://api.topstepx.com/api"


def extract_projectx_symbol(contract_id: str) -> str:
    """Contract IDs look like 'CON.F.US.EP.U26' -> 'EP' (or full root+month if needed)."""
    parts = contract_id.split(".")
    if len(parts) >= 5:
        root = parts[3]
        month_year = parts[4]
        if root == "EP":
            root = "ES"
        return f"{root}{month_year}".upper()
    if len(parts) >= 4:
        return parts[3].upper()
    return contract_id.upper()


class TopstepAdapter(BrokerAdapter):
    broker_id = "topstep"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        user_name = spec.credentials.get("userName", "").strip()
        api_key = spec.credentials.get("apiKey", "").strip()
        if not user_name or not api_key:
            raise BrokerAdapterError("Missing TopstepX username or ProjectX API key")

        login = http_json("POST", f"{TOPSTEP_API}/Auth/loginKey", json_body={"userName": user_name, "apiKey": api_key})
        if not isinstance(login, dict) or not login.get("success") or not login.get("token"):
            raise BrokerAdapterError(login.get("errorMessage") or "TopstepX authentication rejected")
        token = str(login["token"])
        headers = {"Authorization": f"Bearer {token}"}

        acct_resp = http_json("POST", f"{TOPSTEP_API}/Account/search", headers=headers, json_body={"onlyActiveAccounts": True})
        active_accounts = [
            a for a in (acct_resp.get("accounts") or [])
            if isinstance(a, dict) and a.get("id") is not None
        ]

        lookback = min(30, max(1, spec.backfill_days if mode == "backfill" else 2))
        now = dt.datetime.now(dt.timezone.utc)
        start_ts = (now - dt.timedelta(days=lookback)).isoformat().replace("+00:00", "Z")
        end_ts = now.isoformat().replace("+00:00", "Z")

        accounts_out: List[Dict[str, Any]] = []
        for acct in active_accounts:
            trades_resp = http_json(
                "POST",
                f"{TOPSTEP_API}/Trade/search",
                headers=headers,
                json_body={"accountId": acct["id"], "startTimestamp": start_ts, "endTimestamp": end_ts},
            )
            accounts_out.append({
                "id": acct["id"],
                "name": acct.get("name") or f"Topstep-{acct['id']}",
                "trades": trades_resp.get("trades") or [],
            })

        return {"accounts": accounts_out}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []

        for acct in raw.get("accounts") or []:
            acct_name = str(acct.get("name") or f"Topstep-{acct.get('id', '0')}")
            accounts.append(acct_name)
            for row in acct.get("trades") or []:
                if not isinstance(row, dict) or row.get("voided"):
                    continue
                side_val = row.get("side")
                side = "buy" if side_val == 0 else "sell" if side_val == 1 else None
                qty = abs(float(row.get("size") or 0))
                price = float(row.get("price") or 0)
                contract_id = str(row.get("contractId") or "").strip()
                ts = normalize_iso(row.get("creationTimestamp"))
                if not side or qty <= 0 or price <= 0 or not contract_id or not ts:
                    continue
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct_name,
                        contract_symbol=extract_projectx_symbol(contract_id),
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class="futures",
                        order_id=str(row["orderId"]) if row.get("orderId") is not None else None,
                        fill_id=str(row["id"]) if row.get("id") is not None else None,
                    )
                )

        return SyncBatchResult(fills=fills, accounts=accounts)
