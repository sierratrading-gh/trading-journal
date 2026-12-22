"""Public.com official read-only API adapter."""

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

PUBLIC_API = "https://api.public.com"


class PublicComAdapter(BrokerAdapter):
    broker_id = "public"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        secret = spec.credentials.get("apiSecret", "").strip()
        if not secret:
            raise BrokerAdapterError("Missing Public.com apiSecret")

        tok = http_json(
            "POST",
            f"{PUBLIC_API}/userapiauthservice/personal/access-tokens",
            json_body={"secret": secret, "validityInMinutes": 15},
        )
        access = tok.get("accessToken") if isinstance(tok, dict) else None
        if not access:
            raise BrokerAdapterError("Public.com token exchange failed")

        headers = {"Authorization": f"Bearer {access}"}
        accts_resp = http_json("GET", f"{PUBLIC_API}/userapigateway/trading/account", headers=headers)
        acct_list = accts_resp.get("accounts") if isinstance(accts_resp, dict) else []

        accounts_out: List[Dict[str, Any]] = []
        for a in (acct_list or []):
            aid = str(a.get("accountId") or "")
            if not aid:
                continue
            hist = http_json("GET", f"{PUBLIC_API}/userapigateway/trading/{aid}/history?pageSize=100", headers=headers)
            txs = hist.get("transactions") if isinstance(hist, dict) else []
            accounts_out.append({"accountId": aid, "transactions": txs or []})

        return {"accounts": accounts_out}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []
        for acct in raw.get("accounts") or []:
            aid = str(acct.get("accountId") or "Public")
            accounts.append(aid)
            for tx in acct.get("transactions") or []:
                if not isinstance(tx, dict) or str(tx.get("type") or "").upper() != "TRADE":
                    continue
                sym = str(tx.get("symbol") or "").strip()
                side_raw = str(tx.get("side") or tx.get("subType") or "").lower()
                side = "buy" if "buy" in side_raw else "sell" if "sell" in side_raw else None
                qty = abs(float(tx.get("quantity") or 0))
                price = float(tx.get("price") or 0)
                ts = normalize_iso(tx.get("timestamp"))
                if not sym or not side or qty <= 0 or price <= 0 or not ts:
                    continue
                sec_type = str(tx.get("securityType") or "").upper()
                asset_class = "option" if sec_type == "OPTION" else "crypto" if sec_type == "CRYPTO" else "equity"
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
                        external_id=str(tx.get("id") or "") or None,
                    )
                )
        return SyncBatchResult(fills=fills, accounts=accounts)
