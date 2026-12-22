"""Tradier official REST read-only trade-activity adapter."""

from __future__ import annotations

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

LIVE_API = "https://api.tradier.com"
SANDBOX_API = "https://sandbox.tradier.com"


class TradierAdapter(BrokerAdapter):
    broker_id = "tradier"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return SANDBOX_API if spec.environment == "paper" else LIVE_API

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        token = spec.credentials.get("accessToken", "").strip()
        if not token:
            raise BrokerAdapterError("Missing Tradier accessToken")

        base = self._base(spec)
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
        prof = http_json("GET", f"{base}/v1/user/profile", headers=headers)
        acct_raw = (prof.get("profile") or {}).get("account")
        acct_list = acct_raw if isinstance(acct_raw, list) else ([acct_raw] if isinstance(acct_raw, dict) else [])

        accounts_out: List[Dict[str, Any]] = []
        for a in acct_list:
            acct_num = str(a.get("account_number") or "")
            if not acct_num:
                continue
            orders_resp = http_json("GET", f"{base}/v1/accounts/{acct_num}/orders?includeTags=true", headers=headers)
            o_raw = (orders_resp.get("orders") or {}).get("order")
            orders = o_raw if isinstance(o_raw, list) else ([o_raw] if isinstance(o_raw, dict) else [])
            accounts_out.append({"accountNumber": acct_num, "orders": orders})

        return {"accounts": accounts_out}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []

        for acct in raw.get("accounts") or []:
            acct_num = str(acct.get("accountNumber") or "Tradier")
            accounts.append(acct_num)
            for o in acct.get("orders") or []:
                if not isinstance(o, dict) or str(o.get("status") or "").lower() != "filled":
                    continue
                sym = str(o.get("option_symbol") or o.get("symbol") or "").strip()
                side_raw = str(o.get("side") or "").lower()
                side = "buy" if "buy" in side_raw else "sell" if "sell" in side_raw else None
                qty = abs(float(o.get("exec_quantity") or o.get("quantity") or 0))
                price = float(o.get("avg_fill_price") or o.get("last_fill_price") or 0)
                ts = normalize_iso(o.get("transaction_date") or o.get("create_date"))
                if not sym or not side or qty <= 0 or price <= 0 or not ts:
                    continue
                asset_class = "option" if o.get("option_symbol") or str(o.get("class") or "").lower() == "option" else "equity"
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct_num,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class=asset_class,
                        order_id=str(o.get("id") or "") or None,
                        fill_id=str(o.get("id") or "") or None,
                    )
                )

        return SyncBatchResult(fills=fills, accounts=accounts)
