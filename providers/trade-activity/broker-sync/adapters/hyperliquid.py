"""Hyperliquid public read-only wallet REST + WebSocket adapter."""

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
    ms_to_iso,
)

HL_INFO_URL = "https://api.hyperliquid.xyz/info"
HL_WS_URL = "wss://api.hyperliquid.xyz/ws"


class HyperliquidAdapter(BrokerAdapter):
    broker_id = "hyperliquid"
    supports_websocket = True

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        wallet = spec.credentials.get("walletAddress", "").strip()
        if not wallet or not wallet.startswith("0x"):
            raise BrokerAdapterError("Invalid or missing Hyperliquid walletAddress (must start with 0x)")

        lookback = max(1, spec.backfill_days if mode == "backfill" else 2)
        start_ms = int((time.time() - lookback * 86400) * 1000)
        fills = http_json(
            "POST",
            HL_INFO_URL,
            json_body={"type": "userFillsByTime", "user": wallet, "startTime": start_ms},
        )
        return {"wallet": wallet, "fills": fills if isinstance(fills, list) else []}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        wallet = str(raw.get("wallet") or spec.credentials.get("walletAddress") or "Hyperliquid")
        acct_id = f"HL-{wallet[:6]}..{wallet[-4:]}" if len(wallet) > 12 else wallet
        fills: List[Dict[str, Any]] = []

        for row in raw.get("fills") or []:
            if not isinstance(row, dict):
                continue
            coin = str(row.get("coin") or "").strip()
            side_raw = str(row.get("side") or "").upper()
            side = "buy" if side_raw == "B" else "sell" if side_raw == "A" else None
            qty = abs(float(row.get("sz") or 0))
            price = float(row.get("px") or 0)
            ts_ms = row.get("time")
            if not coin or not side or qty <= 0 or price <= 0 or not ts_ms:
                continue
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct_id,
                    contract_symbol=coin,
                    side=side,
                    qty=qty,
                    price=price,
                    exec_time_utc=ms_to_iso(int(ts_ms)),
                    asset_class="crypto",
                    order_id=str(row.get("oid") or "") or None,
                    fill_id=str(row.get("tid") or row.get("hash") or "") or None,
                )
            )
        return SyncBatchResult(fills=fills, accounts=[acct_id])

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

        wallet = spec.credentials.get("walletAddress", "").strip()
        ws = websocket.create_connection(HL_WS_URL, timeout=15)
        try:
            ws.send(json.dumps({"method": "subscribe", "subscription": {"type": "userFills", "user": wallet}}))
            while not stop_flag.is_set():
                ws.settimeout(2.0)
                try:
                    raw_msg = ws.recv()
                except Exception:
                    continue
                msg = json.loads(raw_msg) if raw_msg else {}
                if msg.get("channel") != "userFills":
                    continue
                data = msg.get("data") or {}
                rows = data.get("fills") if isinstance(data, dict) else []
                if rows:
                    batch = self.normalize({"wallet": wallet, "fills": rows}, spec)
                    if batch.fills:
                        on_batch(batch)
        finally:
            try:
                ws.close()
            except Exception:
                pass
        return True
