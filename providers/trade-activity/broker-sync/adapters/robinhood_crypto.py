"""Robinhood Crypto official Ed25519-signed read-only adapter."""

from __future__ import annotations

import base64
import time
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

RH_CRYPTO_API = "https://trading.robinhood.com"


class RobinhoodCryptoAdapter(BrokerAdapter):
    broker_id = "robinhood-crypto"
    supports_websocket = False

    def _sign_ed25519(self, private_key_b64: str, message: str) -> str:
        try:
            from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey  # type: ignore
        except ImportError as exc:
            raise BrokerAdapterError(
                "Robinhood Crypto Ed25519 signing requires the 'cryptography' Python package"
            ) from exc
        raw_seed = base64.b64decode(private_key_b64)
        key = Ed25519PrivateKey.from_private_bytes(raw_seed[:32])
        return base64.b64encode(key.sign(message.encode("utf-8"))).decode("ascii")

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        api_key = spec.credentials.get("apiKey", "").strip()
        priv_key = spec.credentials.get("privateKey", "").strip()
        if not api_key or not priv_key:
            raise BrokerAdapterError("Missing Robinhood Crypto apiKey or Ed25519 privateKey")

        path = "/api/v1/crypto/trading/orders/"
        ts = str(int(time.time()))
        sig = self._sign_ed25519(priv_key, f"{api_key}{ts}{path}GET")
        headers = {
            "x-api-key": api_key,
            "x-timestamp": ts,
            "x-signature": sig,
        }
        resp = http_json("GET", f"{RH_CRYPTO_API}{path}", headers=headers)
        return {"orders": resp.get("results") if isinstance(resp, dict) else []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct = "Robinhood-Crypto"
        fills: List[Dict[str, Any]] = []
        for o in raw.get("orders") or []:
            if not isinstance(o, dict) or str(o.get("state") or "").lower() != "filled":
                continue
            sym = str(o.get("symbol") or "").strip()
            side = str(o.get("side") or "").lower()
            oid = str(o.get("id") or "") or None
            execs = o.get("executions") or []
            for idx, ex in enumerate(execs):
                if not isinstance(ex, dict):
                    continue
                qty = abs(float(ex.get("quantity") or 0))
                price = float(ex.get("effective_price") or 0)
                ts = normalize_iso(ex.get("timestamp") or o.get("updated_at"))
                if not sym or side not in ("buy", "sell") or qty <= 0 or price <= 0 or not ts:
                    continue
                fills.append(
                    make_fill(
                        source=self.broker_id,
                        account_identifier=acct,
                        contract_symbol=sym,
                        side=side,
                        qty=qty,
                        price=price,
                        exec_time_utc=ts,
                        asset_class="crypto",
                        order_id=oid,
                        fill_id=f"{oid}-{idx}" if oid else None,
                    )
                )
        return SyncBatchResult(fills=fills, accounts=[acct])
