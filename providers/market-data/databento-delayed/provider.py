#!/usr/bin/env python3
"""Databento Historical (`ohlcv-1s`) external market-data provider for Trading Journal.

Pay-as-you-go (no monthly subscription required; new Databento accounts include $125
in free historical credits, and `ohlcv-1s` queries cost fractions of a cent per session).
Respects Databento's dataset availability watermark (~8h delay on `GLBX.MDP3`) so recent
sessions wait quietly and backfill automatically once released.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Allow running directly as a standalone script without `pip install` of sdk-python.
_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import (  # noqa: E402
    FetchOutcome,
    JournalIngestClient,
    MarketDataProviderRunner,
    load_env_defaults,
)

FIXED_POINT_SCALE = 1_000_000_000.0
OHLCV_SCHEMA = "ohlcv-1s"


def parse_iso_utc(iso_str: str) -> datetime:
    cleaned = iso_str.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def symbol_candidates(req: Dict[str, Any]) -> List[str]:
    """Produce single-digit then two-digit CME raw_symbol candidates (e.g. ['ESM6', 'ESM26'])."""
    decoded = req.get("decoded")
    if isinstance(decoded, dict) and decoded.get("root") and decoded.get("monthCode") and decoded.get("year"):
        root = str(decoded["root"])
        mc = str(decoded["monthCode"])
        year = int(decoded["year"])
        single = f"{root}{mc}{year % 10}"
        double = f"{root}{mc}{year % 100:02d}"
        return [single] if single == double else [single, double]
    return [str(req["contractSymbol"])]


def records_to_bars(data: Any, start_epoch: int, end_epoch: int) -> List[Dict[str, Any]]:
    """Normalize a Databento DBNStore / DataFrame response into `{ts, open, high, low, close, volume}`."""
    try:
        df = data.to_df(price_type="float")
    except TypeError:
        df = data.to_df()

    if df is None or len(df) == 0:
        return []

    import numpy as np
    import pandas as pd

    ts_series = None
    for cand in ("ts_event", "ts_recv"):
        if cand in df.columns:
            ts_series = pd.to_datetime(df[cand], utc=True)
            break
    if ts_series is None:
        idx = df.index
        if isinstance(idx, pd.DatetimeIndex):
            ts_idx = idx.tz_convert("UTC") if idx.tz is not None else idx.tz_localize("UTC")
            ts_series = pd.Series(ts_idx, index=df.index)
        else:
            raise RuntimeError("Databento response missing timestamp index/column")

    ts_ns = ts_series.dt.tz_convert("UTC").dt.tz_localize(None).to_numpy(dtype="datetime64[ns]")
    ts_sec = (ts_ns.astype("int64") // 1_000_000_000).tolist()

    scale = 1.0 if np.issubdtype(df["open"].dtype, np.floating) else FIXED_POINT_SCALE
    opens = (df["open"].to_numpy(dtype="float64") / scale).tolist()
    highs = (df["high"].to_numpy(dtype="float64") / scale).tolist()
    lows = (df["low"].to_numpy(dtype="float64") / scale).tolist()
    closes = (df["close"].to_numpy(dtype="float64") / scale).tolist()
    vols = df["volume"].to_numpy(dtype="int64").tolist()

    bars: List[Dict[str, Any]] = []
    for ts, o, h, l, c, v in zip(ts_sec, opens, highs, lows, closes, vols):
        t = int(ts)
        if start_epoch <= t <= end_epoch:
            bars.append(
                {
                    "ts": t,
                    "open": float(o),
                    "high": float(h),
                    "low": float(l),
                    "close": float(c),
                    "volume": max(0, int(v)),
                }
            )
    return bars


class DatabentoDelayedFetcher:
    """Fetches 1s bars from Databento Historical, clamping to the dataset's live watermark."""

    def __init__(
        self,
        api_key: str,
        dataset: str = "GLBX.MDP3",
        watermark_ttl_sec: float = 300.0,
        historical_client: Any = None,
    ) -> None:
        if not api_key:
            raise ValueError("DATABENTO_API_KEY is required for databento-delayed provider")
        self.api_key = api_key
        self.dataset = dataset
        self.watermark_ttl_sec = watermark_ttl_sec
        self._client = historical_client
        self._cached_watermark: Optional[Tuple[float, datetime]] = None

    def _get_client(self) -> Any:
        if self._client is None:
            import databento as db

            self._client = db.Historical(self.api_key)
        return self._client

    def get_available_end(self) -> Optional[datetime]:
        now = time.monotonic()
        if self._cached_watermark and (now - self._cached_watermark[0]) < self.watermark_ttl_sec:
            return self._cached_watermark[1]
        client = self._get_client()
        try:
            rng = client.metadata.get_dataset_range(dataset=self.dataset)
            end_val = rng.get("end") if isinstance(rng, dict) else getattr(rng, "end", None)
            if end_val:
                end_dt = end_val if isinstance(end_val, datetime) else parse_iso_utc(str(end_val))
                if end_dt.tzinfo is None:
                    end_dt = end_dt.replace(tzinfo=timezone.utc)
                self._cached_watermark = (now, end_dt)
                return end_dt
        except Exception:
            return None
        return None

    def fetch(self, req: Dict[str, Any]) -> FetchOutcome:
        win_start = parse_iso_utc(req["windowStartUtc"])
        win_end = parse_iso_utc(req["windowEndUtc"])

        watermark = self.get_available_end()
        provisional = bool(req.get("isToday"))
        query_end = win_end

        if watermark is not None:
            if win_start >= watermark:
                return FetchOutcome(
                    status="skip",
                    detail=f"awaiting Databento Historical watermark ({watermark.isoformat()})",
                )
            if watermark < win_end:
                query_end = watermark
                provisional = True
                # If this is an upgrade request and we can still only offer provisional data
                # when Core already has 1s provisional bars, wait until the full window settles.
                if (
                    req.get("reason") == "upgrade"
                    and req.get("currentResolution") == "1s"
                    and req.get("currentProvisional")
                ):
                    return FetchOutcome(
                        status="skip",
                        detail="full session not yet past Historical watermark for final upgrade",
                    )

        client = self._get_client()
        candidates = symbol_candidates(req)
        start_epoch = int(win_start.timestamp())
        end_epoch = int(win_end.timestamp())

        last_err: Optional[Exception] = None
        any_ok = False
        for sym in candidates:
            try:
                data = client.timeseries.get_range(
                    dataset=self.dataset,
                    schema=OHLCV_SCHEMA,
                    symbols=[sym],
                    stype_in="raw_symbol",
                    start=win_start.isoformat(),
                    end=query_end.isoformat(),
                )
                any_ok = True
                bars = records_to_bars(data, start_epoch, end_epoch)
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

        if not any_ok and last_err is not None:
            return FetchOutcome(
                status="failed",
                resolution="1s",
                dataset=self.dataset,
                error=f"Databento query error: {last_err}"[:400],
            )
        if provisional:
            # Window isn't settled yet and returned 0 rows so far — retry later rather than stamping a permanent gap.
            return FetchOutcome(status="skip", detail="0 bars in partial watermark window")
        return FetchOutcome(status="gap", resolution="1s", dataset=self.dataset)


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="Databento Historical (delayed 1s) market-data provider")
    parser.add_argument("--api-url", default=None, help="Trading Journal URL (default: JOURNAL_API_URL)")
    parser.add_argument("--ingest-key", default=None, help="Ingest secret (default: INGEST_API_KEY)")
    parser.add_argument("--databento-key", default=None, help="Optional CLI override for Databento API key")
    parser.add_argument("--dataset", default=None, help="Optional CLI override for Databento dataset")
    parser.add_argument("--sweep-sec", type=float, default=None, help="Optional CLI override for sweep seconds")
    parser.add_argument("--once", action="store_true", help="Fulfill open requests once and exit")
    args = parser.parse_args(argv)

    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    state: Dict[str, Any] = {
        "api_key": (args.databento_key or "").strip(),
        "dataset": (args.dataset or "GLBX.MDP3").strip() or "GLBX.MDP3",
        "fetcher": None,
    }
    if state["api_key"]:
        state["fetcher"] = DatabentoDelayedFetcher(api_key=state["api_key"], dataset=state["dataset"])

    def _fetch(req: Dict[str, Any]) -> FetchOutcome:
        fetcher: Optional[DatabentoDelayedFetcher] = state["fetcher"]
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
        runner.name = f"Databento Historical 1s ({dataset})"
        if api_key != state["api_key"] or dataset != state["dataset"] or state["fetcher"] is None:
            state["api_key"] = api_key
            state["dataset"] = dataset
            if api_key:
                state["fetcher"] = DatabentoDelayedFetcher(api_key=api_key, dataset=dataset)
                runner.set_health("healthy", f"Ready ({dataset})")
            else:
                state["fetcher"] = None
                runner.set_health("degraded", "Waiting for Databento API key in Settings → Data")

    runner = MarketDataProviderRunner(
        client=client,
        provider_id="databento-delayed",
        name=f"Databento Historical 1s ({state['dataset']})",
        resolutions=["1s"],
        same_day=True,  # Can serve earlier intraday hours once past the ~8h watermark
        default_provisional=False,
        fetch_handler=_fetch,
        sweep_interval_sec=args.sweep_sec if args.sweep_sec is not None else 180.0,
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
