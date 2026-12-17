#!/usr/bin/env python3
"""Minimal custom trade-activity provider template for Trading Journal.

Copy this script (even into a separate private repository) to stream live fills and
order-lifecycle events from any broker API, DTC server, Tradovate/IBKR WebSocket, or
custom execution log into `/api/ingest/fills` and `/api/ingest/order-events`.
"""

from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Optional

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import JournalIngestClient, load_env_defaults  # noqa: E402


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="Custom trade-activity provider example")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument(
        "--send-sample",
        action="store_true",
        help="Send a sample round-trip MES paper trade + protective stop event (dry-run off by default)",
    )
    args = parser.parse_args(argv)

    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    client.heartbeat(
        provider_id="custom-trade-activity",
        kind="trade-activity",
        name="Custom Trade Activity Bridge",
        status="healthy",
        status_detail="Connected",
    )

    if not args.send_sample:
        print(
            "Heartbeat sent successfully. Pass --send-sample to push an example round-trip trade, "
            "or replace this loop with your broker's execution stream."
        )
        return 0

    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    sample_fills = [
        {
            "accountIdentifier": "SIM-DEMO-1",
            "contractSymbol": "MESZ26",
            "side": "buy",
            "qty": 1,
            "price": 6000.25,
            "execTimeUtc": now_iso,
            "orderId": "ord-demo-1",
            "fillId": "fill-demo-1",
            "seq": 0,
        },
        {
            "accountIdentifier": "SIM-DEMO-1",
            "contractSymbol": "MESZ26",
            "side": "sell",
            "qty": 1,
            "price": 6002.50,
            "execTimeUtc": now_iso,
            "orderId": "ord-demo-2",
            "fillId": "fill-demo-2",
            "seq": 1,
        },
    ]
    fill_res = client.push_fills(source="custom-bridge", fills=sample_fills, mode="live")

    sample_order_events = [
        {
            "accountIdentifier": "SIM-DEMO-1",
            "contractSymbol": "MESZ26",
            "serviceOrderId": "ord-demo-stop-1",
            "linkedServiceOrderId": "ord-demo-1",
            "orderType": "Stop",
            "side": "sell",
            "qty": 1,
            "price": 5997.25,
            "status": "accepted",
            "action": "Custom Bridge (Bracket Stop Accepted)",
            "eventTimeUtc": now_iso,
            "seq": 0,
        }
    ]
    oev_res = client.push_order_events(source="custom-bridge", events=sample_order_events)
    print(f"Fills result: {fill_res}\nOrder events result: {oev_res}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
