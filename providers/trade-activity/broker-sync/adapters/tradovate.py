"""Tradovate official REST + WebSocket live trade-activity adapter."""

from __future__ import annotations

import json
import time
from typing import Any, Callable, Dict, List

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_json,
    make_fill,
    normalize_iso,
)

LIVE_REST = "https://live.tradovateapi.com/v1"
DEMO_REST = "https://demo.tradovateapi.com/v1"
LIVE_WS = "wss://live.tradovateapi.com/v1/websocket"
DEMO_WS = "wss://demo.tradovateapi.com/v1/websocket"


class TradovateAdapter(BrokerAdapter):
    broker_id = "tradovate"
    supports_websocket = True

    def _base(self, spec: ConnectionSpec) -> tuple[str, str]:
        if spec.environment == "demo":
            return DEMO_REST, DEMO_WS
        return LIVE_REST, LIVE_WS

    def _authenticate(self, spec: ConnectionSpec) -> Dict[str, Any]:
        rest_url, _ = self._base(spec)
        creds = spec.credentials
        for req_key in ("username", "password", "appId", "cid", "sec"):
            if not creds.get(req_key):
                raise BrokerAdapterError(f"Missing required Tradovate credential: {req_key}")
        body = {
            "name": creds["username"],
            "password": creds["password"],
            "appId": creds["appId"],
            "appVersion": "1.0",
            "cid": int(creds["cid"]) if str(creds["cid"]).isdigit() else creds["cid"],
            "sec": creds["sec"],
        }
        resp = http_json("POST", f"{rest_url}/auth/accesstokenrequest", json_body=body)
        if not isinstance(resp, dict) or not resp.get("accessToken"):
            err = resp.get("errorText") if isinstance(resp, dict) else "Authentication failed"
            raise BrokerAdapterError(f"Tradovate auth failed: {err}")
        return resp

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        rest_url, _ = self._base(spec)
        auth = self._authenticate(spec)
        headers = {"Authorization": f"Bearer {auth['accessToken']}"}

        accounts = http_json("GET", f"{rest_url}/account/list", headers=headers)
        fills = http_json("GET", f"{rest_url}/fill/list", headers=headers)
        orders = http_json("GET", f"{rest_url}/order/list", headers=headers)

        contract_ids = sorted({int(f["contractId"]) for f in (fills or []) if isinstance(f, dict) and f.get("contractId")})
        contracts: List[Dict[str, Any]] = []
        if contract_ids:
            ids_str = ",".join(str(c) for c in contract_ids)
            contracts = http_json("GET", f"{rest_url}/contract/items?ids={ids_str}", headers=headers) or []

        return {
            "accounts": accounts if isinstance(accounts, list) else [],
            "fills": fills if isinstance(fills, list) else [],
            "orders": orders if isinstance(orders, list) else [],
            "contracts": contracts if isinstance(contracts, list) else [],
        }

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        acct_by_id: Dict[int, str] = {}
        account_names: List[str] = []
        for a in raw.get("accounts") or []:
            if not isinstance(a, dict) or a.get("id") is None:
                continue
            name = str(a.get("name") or f"TV-{a['id']}")
            acct_by_id[int(a["id"])] = name
            account_names.append(name)

        contract_by_id: Dict[int, str] = {}
        for c in raw.get("contracts") or []:
            if isinstance(c, dict) and c.get("id") is not None and c.get("name"):
                contract_by_id[int(c["id"])] = str(c["name"]).upper()

        order_acct: Dict[int, str] = {}
        order_events: List[Dict[str, Any]] = []
        for o in raw.get("orders") or []:
            if not isinstance(o, dict) or o.get("id") is None:
                continue
            acct = acct_by_id.get(int(o.get("accountId", 0)), "Tradovate")
            order_acct[int(o["id"])] = acct
            sym = contract_by_id.get(int(o.get("contractId", 0)), "")
            ts = normalize_iso(o.get("timestamp"))
            if sym and ts:
                status_raw = str(o.get("ordStatus") or "").lower()
                status = (
                    "filled" if "fill" in status_raw
                    else "canceled" if "cancel" in status_raw
                    else "rejected" if "reject" in status_raw
                    else "accepted"
                )
                order_events.append({
                    "source": self.broker_id,
                    "accountIdentifier": acct,
                    "contractSymbol": sym,
                    "serviceOrderId": str(o["id"]),
                    "side": "buy" if str(o.get("action", "")).lower() == "buy" else "sell",
                    "status": status,
                    "action": str(o.get("ordStatus") or "order"),
                    "eventTimeUtc": ts,
                })

        fills: List[Dict[str, Any]] = []
        for f in raw.get("fills") or []:
            if not isinstance(f, dict) or f.get("active") is False:
                continue
            sym = contract_by_id.get(int(f.get("contractId", 0)), str(f.get("contractName") or ""))
            qty = float(f.get("qty") or 0)
            price = float(f.get("price") or 0)
            ts = normalize_iso(f.get("timestamp"))
            if not sym or qty <= 0 or price <= 0 or not ts:
                continue
            oid = f.get("orderId")
            acct = order_acct.get(int(oid), account_names[0] if account_names else "Tradovate") if oid else (account_names[0] if account_names else "Tradovate")
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct,
                    contract_symbol=sym,
                    side=str(f.get("action") or "buy"),
                    qty=qty,
                    price=price,
                    exec_time_utc=ts,
                    asset_class="futures",
                    order_id=str(oid) if oid is not None else None,
                    fill_id=str(f["id"]) if f.get("id") is not None else None,
                )
            )

        return SyncBatchResult(fills=fills, order_events=order_events, accounts=account_names)

    def stream_live(
        self,
        spec: ConnectionSpec,
        on_batch: Callable[[SyncBatchResult], None],
        stop_flag: Any,
    ) -> bool:
        try:
            import websocket  # type: ignore
        except ImportError:
            return False

        _, ws_url = self._base(spec)
        auth = self._authenticate(spec)
        token = auth["accessToken"]
        user_id = auth.get("userId")
        ws = websocket.create_connection(ws_url, timeout=15)
        try:
            ws.send(f"authorize\n1\n\n{token}")
            ws.send(f"user/syncrequest\n2\n\n{json.dumps({'users': [user_id]})}")
            last_hb = time.monotonic()
            while not stop_flag.is_set():
                if time.monotonic() - last_hb > 2.5:
                    ws.send("[]")
                    last_hb = time.monotonic()
                ws.settimeout(2.0)
                try:
                    frame = ws.recv()
                except Exception:
                    continue
                if not frame or not frame.startswith("a"):
                    continue
                try:
                    msgs = json.loads(frame[1:])
                except json.JSONDecodeError:
                    continue
                for raw_msg in msgs:
                    data = json.loads(raw_msg) if isinstance(raw_msg, str) else raw_msg
                    if not isinstance(data, dict) or data.get("e") != "props":
                        continue
                    d = data.get("d") or {}
                    if d.get("entityType") == "fill" and isinstance(d.get("entity"), dict):
                        batch = self.normalize({"fills": [d["entity"]]}, spec)
                        if batch.fills:
                            on_batch(batch)
        finally:
            try:
                ws.close()
            except Exception:
                pass
        return True
