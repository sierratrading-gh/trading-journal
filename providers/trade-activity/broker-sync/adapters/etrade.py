"""E*TRADE official OAuth 1.0a read-only trade-activity adapter."""

from __future__ import annotations

import base64
import hashlib
import hmac
import time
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
    ms_to_iso,
)

LIVE_API = "https://api.etrade.com"
SANDBOX_API = "https://apisb.etrade.com"


class EtradeAdapter(BrokerAdapter):
    broker_id = "etrade"
    supports_websocket = False

    def _base(self, spec: ConnectionSpec) -> str:
        return SANDBOX_API if spec.environment == "paper" else LIVE_API

    def _oauth_header(self, method: str, url: str, creds: Dict[str, str]) -> str:
        oauth_params = {
            "oauth_consumer_key": creds["consumerKey"],
            "oauth_token": creds["accessToken"],
            "oauth_signature_method": "HMAC-SHA1",
            "oauth_timestamp": str(int(time.time())),
            "oauth_nonce": uuid.uuid4().hex,
            "oauth_version": "1.0",
        }
        parsed = urllib.parse.urlsplit(url)
        base_url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
        query_params = dict(urllib.parse.parse_qsl(parsed.query))
        all_params = sorted({**query_params, **oauth_params}.items())
        param_str = "&".join(f"{urllib.parse.quote(k, safe='')}={urllib.parse.quote(v, safe='')}" for k, v in all_params)
        sig_base = f"{method.upper()}&{urllib.parse.quote(base_url, safe='')}&{urllib.parse.quote(param_str, safe='')}"
        key = f"{urllib.parse.quote(creds['consumerSecret'], safe='')}&{urllib.parse.quote(creds['accessTokenSecret'], safe='')}"
        sig = base64.b64encode(hmac.new(key.encode("utf-8"), sig_base.encode("utf-8"), hashlib.sha1).digest()).decode("ascii")
        oauth_params["oauth_signature"] = sig
        return "OAuth " + ", ".join(f'{k}="{urllib.parse.quote(v, safe="")}"' for k, v in sorted(oauth_params.items()))

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        for k in ("consumerKey", "consumerSecret", "accessToken", "accessTokenSecret"):
            if not spec.credentials.get(k, "").strip():
                raise BrokerAdapterError(f"Missing E*TRADE OAuth 1.0a field: {k}")

        base = self._base(spec)
        list_url = f"{base}/v1/accounts/list.json"
        accts_resp = http_json("GET", list_url, headers={"Authorization": self._oauth_header("GET", list_url, spec.credentials)})
        acct_list = ((accts_resp.get("AccountListResponse") or {}).get("Accounts") or {}).get("Account") or []

        accounts_out: List[Dict[str, Any]] = []
        for a in acct_list:
            key = str(a.get("accountIdKey") or "")
            if not key:
                continue
            tx_url = f"{base}/v1/accounts/{key}/transactions.json?count=50"
            tx_resp = http_json("GET", tx_url, headers={"Authorization": self._oauth_header("GET", tx_url, spec.credentials)})
            txs = (tx_resp.get("TransactionListResponse") or {}).get("Transaction") or []
            accounts_out.append({"accountId": str(a.get("accountId") or key), "transactions": txs})
        return {"accounts": accounts_out}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        fills: List[Dict[str, Any]] = []
        accounts: List[str] = []
        for acct in raw.get("accounts") or []:
            aid = str(acct.get("accountId") or "ETRADE")
            accounts.append(aid)
            for tx in acct.get("transactions") or []:
                if not isinstance(tx, dict):
                    continue
                tx_type = str(tx.get("transactionType") or "").lower()
                side = "buy" if "bought" in tx_type else "sell" if "sold" in tx_type else None
                brok = tx.get("brokerage") or {}
                prod = brok.get("product") or {}
                sym = str(prod.get("symbol") or "").strip()
                qty = abs(float(brok.get("quantity") or 0))
                price = float(brok.get("price") or 0)
                ts_ms = tx.get("transactionDate")
                if not side or not sym or qty <= 0 or price <= 0 or not ts_ms:
                    continue
                sec = str(prod.get("securityType") or "").upper()
                asset_class = "option" if sec == "OPTN" else "equity"
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=aid,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ms_to_iso(int(ts_ms)),
                        asset_class=asset_class,
                        external_id=str(tx.get("transactionId") or "") or None,
                    )
                )
        return SyncBatchResult(fills=fills, accounts=accounts)
