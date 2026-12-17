"""Event-driven daemon/one-shot runner for external market-data providers."""

from __future__ import annotations

import signal
import sys
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional

from .client import IngestApiError, JournalIngestClient

_RES_SECONDS = {"1s": 1, "5s": 5, "1m": 60}


def resolution_seconds(resolution: Optional[str]) -> int:
    return _RES_SECONDS.get(resolution or "1s", 60)


def is_strictly_better_bars(
    existing_resolution: Optional[str],
    existing_provisional: bool,
    candidate_resolution: str,
    candidate_provisional: bool,
) -> bool:
    """Mirror of `@trading-journal/shared` `isStrictlyBetterBars`."""
    if existing_resolution is None:
        return True
    if existing_provisional and not candidate_provisional:
        return True
    if not existing_provisional and candidate_provisional:
        return False
    return resolution_seconds(candidate_resolution) < resolution_seconds(existing_resolution)


def can_fulfill_request(
    req: Dict[str, Any],
    offered_resolution: str,
    offered_provisional: bool,
    supports_same_day: bool,
) -> bool:
    """Decide whether a provider with `(offered_resolution, offered_provisional)` should claim `req`."""
    if req.get("isToday") and not supports_same_day:
        return False
    reason = req.get("reason")
    if reason == "missing":
        return True
    if reason == "upgrade":
        return is_strictly_better_bars(
            req.get("currentResolution"),
            bool(req.get("currentProvisional", True)),
            offered_resolution,
            offered_provisional,
        )
    return False


@dataclass
class FetchOutcome:
    """Result returned by a provider's `fetch_handler(request_dict)` callback.

    - `status="ready"` with non-empty `bars` pushes OHLCV bars to Core.
    - `status="gap"` reports an authoritative holiday/empty window.
    - `status="failed"` reports a fetch error.
    - `status="skip"` leaves the request untouched in Core (used when a session is
      still inside an upstream delay watermark or outside a provider's lookback window).
    """

    status: str  # 'ready' | 'gap' | 'failed' | 'skip'
    bars: Optional[List[Dict[str, Any]]] = None
    resolution: str = "1s"
    provisional: bool = False
    dataset: str = ""
    error: Optional[str] = None
    detail: Optional[str] = None


class MarketDataProviderRunner:
    """Coordinates heartbeats, SSE demand wakeups, and request fulfillment for a market-data provider."""

    def __init__(
        self,
        client: JournalIngestClient,
        provider_id: str,
        name: str,
        resolutions: List[str],
        same_day: bool,
        default_provisional: bool,
        fetch_handler: Callable[[Dict[str, Any]], FetchOutcome],
        sweep_interval_sec: float = 120.0,
        heartbeat_interval_sec: float = 30.0,
        on_config_update: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        self.client = client
        self.provider_id = provider_id
        self.name = name
        self.resolutions = resolutions
        self.same_day = same_day
        self.default_provisional = default_provisional
        self.fetch_handler = fetch_handler
        self.sweep_interval_sec = sweep_interval_sec
        self.heartbeat_interval_sec = heartbeat_interval_sec
        self.on_config_update = on_config_update

        self._stop = threading.Event()
        self._wake = threading.Event()
        self._health_status = "healthy"
        self._health_detail: Optional[str] = "Idle — ready for demand"
        self._config_version: Optional[str] = None
        self._config_lock = threading.Lock()

    def set_health(self, status: str, detail: Optional[str]) -> None:
        self._health_status = status
        self._health_detail = detail

    def sync_remote_config(self) -> bool:
        """Fetch DB-backed remote config from Core and invoke `on_config_update` if changed."""
        if not self.on_config_update or not hasattr(self.client, "get_provider_config"):
            return False
        with self._config_lock:
            try:
                payload = self.client.get_provider_config(self.provider_id)
            except Exception as exc:
                self.log(f"remote config fetch warning: {exc}")
                return False
            version = payload.get("version")
            if version is not None and version == self._config_version:
                return False
            self._config_version = str(version) if version is not None else None
            cfg = payload.get("config") or {}
            try:
                self.on_config_update(cfg)
            except Exception as exc:
                self.log(f"remote config apply error: {exc}")
                return False
            return True

    def log(self, msg: str) -> None:
        print(f"[{self.provider_id}] {msg}", file=sys.stderr, flush=True)

    def send_heartbeat(self) -> None:
        try:
            resp = self.client.heartbeat(
                provider_id=self.provider_id,
                kind="market-data",
                name=self.name,
                resolutions=self.resolutions,
                same_day=self.same_day,
                status=self._health_status,
                status_detail=self._health_detail,
            )
            remote_ver = resp.get("configVersion") if isinstance(resp, dict) else None
            if remote_ver and remote_ver != self._config_version and self.on_config_update:
                if self.sync_remote_config():
                    self._wake.set()
        except Exception as exc:
            self.log(f"heartbeat warning: {exc}")

    def drain_once(self) -> int:
        """Fetch and fulfill all currently eligible requests once. Returns count pushed."""
        best_res = min(self.resolutions, key=resolution_seconds)
        requests = self.client.list_requests(include_upgrades=True)
        fulfilled = 0

        for req in requests:
            if self._stop.is_set():
                break
            # For today's still-open session, bars are always provisional; for settled sessions,
            # use the provider's `default_provisional` capability.
            effective_prov = True if req.get("isToday") else self.default_provisional
            if not can_fulfill_request(req, best_res, effective_prov, self.same_day):
                continue

            contract = req["contractSymbol"]
            trading_date = req["tradingDate"]
            try:
                outcome = self.fetch_handler(req)
            except Exception as exc:
                self.log(f"error fetching {contract} {trading_date}: {exc}")
                self._health_status = "degraded"
                self._health_detail = f"Last error ({contract} {trading_date}): {str(exc)[:160]}"
                outcome = FetchOutcome(status="failed", resolution=best_res, error=str(exc)[:300])

            if outcome.status == "skip":
                if outcome.detail:
                    self.log(f"skipped {contract} {trading_date}: {outcome.detail}")
                continue

            res = self.client.push_bars(
                contract_symbol=contract,
                trading_date=trading_date,
                provider=self.provider_id,
                bars=outcome.bars if outcome.status == "ready" else None,
                resolution=outcome.resolution,
                dataset=outcome.dataset,
                provisional=outcome.provisional,
                status=outcome.status,
                error=outcome.error,
            )
            accepted = res.get("accepted", False)
            row_count = res.get("rowCount", 0)
            self.log(
                f"{contract} {trading_date} -> status={outcome.status} "
                f"rows={row_count} accepted={accepted}"
            )
            if outcome.status in ("ready", "gap"):
                fulfilled += 1
                self._health_status = "healthy"
                self._health_detail = f"Last sync: {contract} {trading_date} ({row_count} bars)"

        return fulfilled

    def _heartbeat_loop(self) -> None:
        while not self._stop.wait(self.heartbeat_interval_sec):
            self.send_heartbeat()

    def _sse_loop(self) -> None:
        backoff = 2.0
        while not self._stop.is_set():
            try:
                for event in self.client.iter_sse_events():
                    if self._stop.is_set():
                        return
                    backoff = 2.0
                    kind = event.get("kind")
                    if kind == "provider.config.updated":
                        target = event.get("providerId")
                        if target in (None, self.provider_id):
                            if self.sync_remote_config():
                                self.send_heartbeat()
                                self._wake.set()
                    elif kind in ("connected", "market-data.requested"):
                        self._wake.set()
            except Exception as exc:
                if self._stop.is_set():
                    return
                self.log(f"SSE stream disconnected ({exc}); reconnecting in {backoff:.0f}s")
                self._stop.wait(backoff)
                backoff = min(backoff * 2.0, 30.0)

    def run_forever(self) -> None:
        """Start background heartbeat + SSE listener and process demand until stopped."""
        def _handle_sig(_signum: int, _frame: Any) -> None:
            self.log("shutting down...")
            self._stop.set()
            self._wake.set()

        signal.signal(signal.SIGINT, _handle_sig)
        signal.signal(signal.SIGTERM, _handle_sig)

        self.log(f"starting ({self.name}) -> {self.client.base_url}")
        self.sync_remote_config()
        self.send_heartbeat()

        hb_thread = threading.Thread(target=self._heartbeat_loop, daemon=True)
        sse_thread = threading.Thread(target=self._sse_loop, daemon=True)
        hb_thread.start()
        sse_thread.start()

        self._wake.set()
        while not self._stop.is_set():
            self._wake.wait(timeout=self.sweep_interval_sec)
            self._wake.clear()
            if self._stop.is_set():
                break
            try:
                self.drain_once()
            except IngestApiError as exc:
                self._health_status = "degraded"
                self._health_detail = str(exc)[:200]
                self.log(f"API error during sweep: {exc}")
            except Exception as exc:
                self._health_status = "error"
                self._health_detail = str(exc)[:200]
                self.log(f"unexpected sweep error: {exc}")
            self.send_heartbeat()
