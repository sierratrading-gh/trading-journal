#!/usr/bin/env python3
"""Minimal custom market-data provider template for Trading Journal.

Copy this script (even into a separate private repository) to integrate any data feed
you have access to — Interactive Brokers TWS, Tradovate, ProjectX, IQFeed, local CSV/Parquet
archives, etc. Zero third-party Python dependencies are required to talk to the journal API.
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import (  # noqa: E402
    FetchOutcome,
    JournalIngestClient,
    MarketDataProviderRunner,
    load_env_defaults,
)


def parse_iso_epoch(iso_str: str) -> int:
    cleaned = iso_str.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


class LocalCsvBarsFetcher:
    """Example custom implementation: reads `{CUSTOM_BARS_DIR}/{contractSymbol}/{tradingDate}.csv`.

    Expected CSV columns: `ts,open,high,low,close,volume` (where `ts` is UTC epoch seconds).
    Replace `fetch()` with your own broker/vendor API call!
    """

    def __init__(self, bars_dir: Path, resolution: str = "1s", provisional: bool = False) -> None:
        self.bars_dir = bars_dir
        self.resolution = resolution
        self.provisional = provisional

    def fetch(self, req: Dict[str, Any]) -> FetchOutcome:
        contract = req["contractSymbol"]
        trading_date = req["tradingDate"]
        start_ts = parse_iso_epoch(req["windowStartUtc"])
        end_ts = parse_iso_epoch(req["windowEndUtc"])

        csv_path = self.bars_dir / contract / f"{trading_date}.csv"
        if not csv_path.is_file():
            # Returning `skip` leaves the request pending in Core so another provider
            # (or a later file drop) can fulfill it without marking it failed.
            return FetchOutcome(status="skip", detail=f"no local CSV at {csv_path}")

        bars: List[Dict[str, Any]] = []
        with csv_path.open("r", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                ts = int(float(row["ts"]))
                if start_ts <= ts <= end_ts:
                    bars.append(
                        {
                            "ts": ts,
                            "open": float(row["open"]),
                            "high": float(row["high"]),
                            "low": float(row["low"]),
                            "close": float(row["close"]),
                            "volume": max(0, int(float(row.get("volume", 0)))),
                        }
                    )

        if not bars:
            return FetchOutcome(status="gap", resolution=self.resolution, dataset="custom-csv")

        return FetchOutcome(
            status="ready",
            bars=bars,
            resolution=self.resolution,
            provisional=self.provisional or bool(req.get("isToday")),
            dataset="custom-csv",
        )


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="Custom market-data provider example")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument("--bars-dir", default=os.environ.get("CUSTOM_BARS_DIR", "./custom-bars"))
    parser.add_argument("--resolution", default="1s", choices=("1s", "5s", "1m"))
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    fetcher = LocalCsvBarsFetcher(Path(args.bars_dir).resolve(), resolution=args.resolution)
    runner = MarketDataProviderRunner(
        client=client,
        provider_id="custom-market-data",
        name="Custom Market Data Provider",
        resolutions=[args.resolution],
        same_day=True,
        default_provisional=False,
        fetch_handler=fetcher.fetch,
    )

    if args.once:
        runner.send_heartbeat()
        runner.drain_once()
        return 0

    runner.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
