#!/usr/bin/env python3
"""Yahoo Finance (`1m` provisional) zero-key market-data provider for Trading Journal.

Zero API key and zero third-party Python dependencies required: fetches 1-minute futures
candles from Yahoo Finance's chart endpoint for today and recent sessions (~7 days).
All bars are marked `provisional=True` (`resolution="1m"`), so if `databento-delayed` is
also running, Core automatically upgrades settled days to exact 1-second contract bars.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import (  # noqa: E402
    FetchOutcome,
    JournalIngestClient,
    MarketDataProviderRunner,
    load_env_defaults,
)

# CME futures roots (including micros mapped to their liquid parent continuous contract)
DEFAULT_YAHOO_TICKERS: Dict[str, str] = {
    "ES": "ES=F",
    "MES": "ES=F",
    "NQ": "NQ=F",
    "MNQ": "NQ=F",
    "YM": "YM=F",
    "MYM": "YM=F",
    "RTY": "RTY=F",
    "M2K": "RTY=F",
    "GC": "GC=F",
    "MGC": "GC=F",
    "SI": "SI=F",
    "SIL": "SI=F",
    "HG": "HG=F",
    "MHG": "HG=F",
    "PL": "PL=F",
    "PA": "PA=F",
    "CL": "CL=F",
    "MCL": "CL=F",
    "NG": "NG=F",
    "RB": "RB=F",
    "HO": "HO=F",
    "ZB": "ZB=F",
    "ZN": "ZN=F",
    "ZF": "ZF=F",
    "ZT": "ZT=F",
    "6E": "6E=F",
    "M6E": "6E=F",
    "6J": "6J=F",
    "6B": "6B=F",
    "M6B": "6B=F",
    "6A": "6A=F",
    "M6A": "6A=F",
    "6C": "6C=F",
    "6S": "6S=F",
    "BTC": "BTC=F",
    "MBT": "BTC=F",
    "ETH": "ETH=F",
    "MET": "ETH=F",
    "ZC": "ZC=F",
    "ZS": "ZS=F",
    "ZW": "ZW=F",
}

# Yahoo retains 1-minute bars for ~7–8 calendar days.
MAX_1M_LOOKBACK_DAYS = 7


def parse_iso_utc(iso_str: str) -> datetime:
    cleaned = iso_str.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def parse_symbol_overrides(raw: str) -> Dict[str, str]:
    """Parse `YAHOO_SYMBOL_MAP` env overrides, e.g. `FDAX=FDAX.DE,MES=MES=F`."""
    out: Dict[str, str] = {}
    for item in raw.split(","):
        item = item.strip()
        if not item or "=" not in item:
            continue
        root, ticker = item.split("=", 1)
        if root.strip() and ticker.strip():
            out[root.strip().upper()] = ticker.strip()
    return out


def parse_yahoo_chart_json(payload: Dict[str, Any], start_epoch: int, end_epoch: int) -> List[Dict[str, Any]]:
    """Extract sorted, valid 1m OHLCV bars from a Yahoo v8 chart JSON payload."""
    chart = payload.get("chart") or {}
    if chart.get("error"):
        err = chart["error"]
        raise RuntimeError(f"Yahoo chart error: {err.get('code')} - {err.get('description')}")

    results = chart.get("result") or []
    if not results:
        return []

    res0 = results[0] or {}
    timestamps = res0.get("timestamp") or []
    quote_list = ((res0.get("indicators") or {}).get("quote")) or []
    if not timestamps or not quote_list:
        return []

    quote = quote_list[0] or {}
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    bars: List[Dict[str, Any]] = []
    for idx, ts_val in enumerate(timestamps):
        if ts_val is None:
            continue
        ts = int(ts_val)
        if ts < start_epoch or ts > end_epoch:
            continue
        o = opens[idx] if idx < len(opens) else None
        h = highs[idx] if idx < len(highs) else None
        l = lows[idx] if idx < len(lows) else None
        c = closes[idx] if idx < len(closes) else None
        v = volumes[idx] if idx < len(volumes) else 0
        if any(x is None or not math.isfinite(float(x)) for x in (o, h, l, c)):
            continue
        vol = 0 if v is None or not math.isfinite(float(v)) else max(0, int(v))
        bars.append(
            {
                "ts": ts,
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": vol,
            }
        )
    return bars


class YahooOneMinuteFetcher:
    """Fetches provisional 1m futures candles from Yahoo Finance."""

    def __init__(
        self,
        symbol_overrides: Optional[Dict[str, str]] = None,
        http_get_json: Optional[Callable[[str], Dict[str, Any]]] = None,
    ) -> None:
        self.tickers: Dict[str, str] = {}
        self.set_symbol_overrides(symbol_overrides)
        self._http_get_json = http_get_json or self._default_http_get_json

    def set_symbol_overrides(self, symbol_overrides: Optional[Dict[str, str]] = None) -> None:
        """Rebuild the ticker map from defaults + user overrides."""
        self.tickers = dict(DEFAULT_YAHOO_TICKERS)
        if symbol_overrides:
            self.tickers.update(
                {
                    str(k).strip().upper(): str(v).strip()
                    for k, v in symbol_overrides.items()
                    if str(k).strip() and str(v).strip()
                }
            )

    @staticmethod
    def _default_http_get_json(url: str) -> Dict[str, Any]:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (compatible; TradingJournalProvider/0.1)",
                "Accept": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def resolve_ticker(self, req: Dict[str, Any]) -> str:
        root = str(req.get("symbolRoot") or "").upper()
        if root in self.tickers:
            return self.tickers[root]
        return f"{root}=F" if root else str(req["contractSymbol"])

    def fetch(self, req: Dict[str, Any]) -> FetchOutcome:
        win_start = parse_iso_utc(req["windowStartUtc"])
        win_end = parse_iso_utc(req["windowEndUtc"])
        now_utc = datetime.now(timezone.utc)

        if win_end < now_utc - timedelta(days=MAX_1M_LOOKBACK_DAYS):
            return FetchOutcome(
                status="skip",
                detail=f"older than Yahoo {MAX_1M_LOOKBACK_DAYS}-day 1m retention window",
            )
        if win_start >= now_utc:
            return FetchOutcome(status="skip", detail="session has not started yet")

        ticker = self.resolve_ticker(req)
        period1 = int(max(win_start, now_utc - timedelta(days=MAX_1M_LOOKBACK_DAYS)).timestamp())
        period2 = int(min(win_end, now_utc).timestamp()) + 60
        if period2 <= period1:
            return FetchOutcome(status="skip", detail="empty query range")

        encoded_ticker = urllib.parse.quote(ticker, safe="")
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded_ticker}"
            f"?period1={period1}&period2={period2}&interval=1m&includePrePost=true"
        )
        payload = self._http_get_json(url)
        bars = parse_yahoo_chart_json(payload, int(win_start.timestamp()), int(win_end.timestamp()))
        if not bars:
            if req.get("isToday"):
                return FetchOutcome(status="skip", detail=f"no 1m bars yet for {ticker}")
            return FetchOutcome(status="gap", resolution="1m", provisional=True, dataset=ticker)

        return FetchOutcome(
            status="ready",
            bars=bars,
            resolution="1m",
            provisional=True,
            dataset=ticker,
        )


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="Yahoo Finance (free 1m provisional) market-data provider")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument("--sweep-sec", type=float, default=None)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    fetcher = YahooOneMinuteFetcher(symbol_overrides={})

    def _apply_config(cfg: Dict[str, Any]) -> None:
        raw_map = cfg.get("symbolMap")
        if isinstance(raw_map, dict):
            fetcher.set_symbol_overrides(raw_map)
        elif isinstance(raw_map, str):
            fetcher.set_symbol_overrides(parse_symbol_overrides(raw_map))
        else:
            fetcher.set_symbol_overrides(None)
        sweep_val = args.sweep_sec if args.sweep_sec is not None else cfg.get("sweepSec")
        if sweep_val is not None:
            try:
                runner.sweep_interval_sec = max(15.0, float(sweep_val))
            except (TypeError, ValueError):
                pass

    runner = MarketDataProviderRunner(
        client=client,
        provider_id="yahoo",
        name="Yahoo Finance (1m provisional)",
        resolutions=["1m"],
        same_day=True,
        default_provisional=True,
        fetch_handler=fetcher.fetch,
        sweep_interval_sec=args.sweep_sec if args.sweep_sec is not None else 120.0,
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
