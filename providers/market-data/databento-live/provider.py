#!/usr/bin/env python3
"""Databento Live + Historical (`ohlcv-1s`) external market-data provider.

Designed for users with a Databento Standard/Live subscription on `GLBX.MDP3`:
- Uses Databento Historical (`provisional=False`) for settled windows already inside the
  Historical dataset watermark.
- Uses Databento Live intraday replay (`db.Live`, `ohlcv-1s`, `start=...`) for today's
  session and recent windows within the last 24 hours so trade charts and MFE/MAE are
  populated immediately after a trade closes (on-demand session fetch, not live charting).
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

# Reuse canonical helpers from sibling `databento-delayed`.
_DELAYED_PATH = Path(__file__).resolve().parent.parent / "databento-delayed" / "provider.py"
_SPEC = importlib.util.spec_from_file_location("databento_delayed_provider", _DELAYED_PATH)
assert _SPEC and _SPEC.loader
_DELAYED_MOD = importlib.util.module_from_spec(_SPEC)
sys.modules["databento_delayed_provider"] = _DELAYED_MOD
_SPEC.loader.exec_module(_DELAYED_MOD)

from tj_provider_sdk import (  # noqa: E402
    FetchOutcome,
    JournalIngestClient,
    MarketDataProviderRunner,
    load_env_defaults,
)

FIXED_POINT_SCALE = _DELAYED_MOD.FIXED_POINT_SCALE
OHLCV_SCHEMA = _DELAYED_MOD.OHLCV_SCHEMA
DatabentoDelayedFetcher = _DELAYED_MOD.DatabentoDelayedFetcher
parse_iso_utc = _DELAYED_MOD.parse_iso_utc
symbol_candidates = _DELAYED_MOD.symbol_candidates


class DatabentoLiveFetcher:
    """Combines Databento Historical (settled) with Databento Live 24h intraday replay."""

    def __init__(self, api_key: str, dataset: str = "GLBX.MDP3", replay_timeout_sec: float = 15.0) -> None:
        if not api_key:
            raise ValueError("DATABENTO_API_KEY is required for databento-live provider")
        self.api_key = api_key
        self.dataset = dataset
        self.replay_timeout_sec = replay_timeout_sec
        self.historical = DatabentoDelayedFetcher(api_key=api_key, dataset=dataset)

    def _fetch_intraday_replay(
        self,
        symbol: str,
        replay_start: datetime,
        start_epoch: int,
        cutoff_epoch: int,
    ) -> List[Dict[str, Any]]:
        import databento as db

        live = db.Live(key=self.api_key)
        bars: List[Dict[str, Any]] = []
        live.subscribe(
            dataset=self.dataset,
            schema=OHLCV_SCHEMA,
            stype_in="raw_symbol",
            symbols=[symbol],
            start=replay_start.isoformat(),
        )
        live.start()
        try:
            deadline = datetime.now(timezone.utc).timestamp() + self.replay_timeout_sec
            for record in live:
                now_ts = datetime.now(timezone.utc).timestamp()
                ts_event = getattr(record, "ts_event", None)
                if ts_event is not None and hasattr(record, "open"):
                    sec = int(ts_event) // 1_000_000_000
                    if start_epoch <= sec <= cutoff_epoch:
                        bars.append(
                            {
                                "ts": sec,
                                "open": float(record.open) / FIXED_POINT_SCALE,
                                "high": float(record.high) / FIXED_POINT_SCALE,
                                "low": float(record.low) / FIXED_POINT_SCALE,
                                "close": float(record.close) / FIXED_POINT_SCALE,
                                "volume": max(0, int(record.volume)),
                            }
                        )
                    if sec >= cutoff_epoch:
                        break
                if now_ts >= deadline:
                    break
        finally:
            try:
                live.stop()
            except Exception:
                pass
        return bars

    def fetch(self, req: Dict[str, Any]) -> FetchOutcome:
        win_start = parse_iso_utc(req["windowStartUtc"])
        win_end = parse_iso_utc(req["windowEndUtc"])
        now_utc = datetime.now(timezone.utc)

        watermark = self.historical.get_available_end()
        if watermark is not None and win_end <= watermark:
            return self.historical.fetch(req)

        # Session overlaps the last 24h Live intraday replay window.
        replay_floor = now_utc - timedelta(hours=23, minutes=50)
        replay_start = max(win_start, replay_floor)
        cutoff = min(win_end, now_utc - timedelta(seconds=2))
        if cutoff <= replay_start:
            return FetchOutcome(status="skip", detail="session has not started yet")

        start_epoch = int(win_start.timestamp())
        cutoff_epoch = int(cutoff.timestamp())
        provisional = bool(req.get("isToday")) or (win_end > now_utc)

        last_err: Optional[Exception] = None
        for sym in symbol_candidates(req):
            try:
                bars = self._fetch_intraday_replay(sym, replay_start, start_epoch, cutoff_epoch)
                if bars:
                    return FetchOutcome(
                        status="ready",
                        bars=bars,
                        resolution="1s",
                        provisional=provisional,
                        dataset=self.dataset,
                    )
            except Exception as exc:
                last_err = exc
                continue

        if last_err is not None:
            return FetchOutcome(
                status="failed",
                resolution="1s",
                dataset=self.dataset,
                error=f"Databento Live replay error: {last_err}"[:400],
            )
        return FetchOutcome(status="skip", detail="no intraday bars replayed yet")


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="Databento Live + Historical (1s) market-data provider")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument("--databento-key", default=None)
    parser.add_argument("--dataset", default=None)
    parser.add_argument("--sweep-sec", type=float, default=None)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    state: Dict[str, Any] = {
        "api_key": (args.databento_key or "").strip(),
        "dataset": (args.dataset or "GLBX.MDP3").strip() or "GLBX.MDP3",
        "fetcher": None,
    }
    if state["api_key"]:
        state["fetcher"] = DatabentoLiveFetcher(api_key=state["api_key"], dataset=state["dataset"])

    def _fetch(req: Dict[str, Any]) -> FetchOutcome:
        fetcher: Optional[DatabentoLiveFetcher] = state["fetcher"]
        if fetcher is None:
            runner.set_health("degraded", "Waiting for Databento API key in Settings → Data")
            return FetchOutcome(status="skip", detail="DATABENTO_API_KEY not configured in Settings → Data")
        return fetcher.fetch(req)

    def _apply_config(cfg: Dict[str, Any]) -> None:
        api_key = (args.databento_key or str(cfg.get("apiKey") or "")).strip()
        dataset = (args.dataset or str(cfg.get("dataset") or "GLBX.MDP3")).strip() or "GLBX.MDP3"
        sweep_val = args.sweep_sec if args.sweep_sec is not None else cfg.get("sweepSec")
        if sweep_val is not None:
            try:
                runner.sweep_interval_sec = max(10.0, float(sweep_val))
            except (TypeError, ValueError):
                pass
        runner.name = f"Databento Live + Historical 1s ({dataset})"
        if api_key != state["api_key"] or dataset != state["dataset"] or state["fetcher"] is None:
            state["api_key"] = api_key
            state["dataset"] = dataset
            if api_key:
                state["fetcher"] = DatabentoLiveFetcher(api_key=api_key, dataset=dataset)
                runner.set_health("healthy", f"Ready ({dataset})")
            else:
                state["fetcher"] = None
                runner.set_health("degraded", "Waiting for Databento API key in Settings → Data")

    runner = MarketDataProviderRunner(
        client=client,
        provider_id="databento-live",
        name=f"Databento Live + Historical 1s ({state['dataset']})",
        resolutions=["1s"],
        same_day=True,
        default_provisional=False,
        fetch_handler=_fetch,
        sweep_interval_sec=args.sweep_sec if args.sweep_sec is not None else 60.0,
        on_config_update=_apply_config,
    )

    if args.once:
        runner.sync_remote_config()
        runner.send_heartbeat()
        runner.drain_once()
        return 0

    runner.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
