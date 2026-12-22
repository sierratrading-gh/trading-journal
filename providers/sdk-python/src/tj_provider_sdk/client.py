"""Authenticated HTTP + SSE client for the Trading Journal `/api/ingest/*` endpoints.

Pure Python standard library (`urllib.request`, `json`) so lightweight providers and
custom user scripts run out of the box without requiring a virtualenv.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional


class IngestApiError(RuntimeError):
    """Raised when the journal API rejects or fails an ingest call."""

    def __init__(self, message: str, status_code: Optional[int] = None) -> None:
        super().__init__(message)
        self.status_code = status_code


def load_env_defaults(start_file: Optional[str] = None) -> None:
    """Populate unset environment variables from the nearest `.env` file up the tree.

    Zero-dependency replacement for `python-dotenv` so standalone host scripts pick up
    `INGEST_API_KEY`, `JOURNAL_API_URL`, and `DATABENTO_API_KEY` automatically.
    Never overwrites variables already present in `os.environ`.
    """
    anchor = Path(start_file).resolve() if start_file else Path.cwd().resolve()
    cur = anchor if anchor.is_dir() else anchor.parent
    for directory in [cur, *cur.parents]:
        env_file = directory / ".env"
        if env_file.is_file():
            try:
                for raw_line in env_file.read_text(encoding="utf-8").splitlines():
                    line = raw_line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, val = line.split("=", 1)
                    key = key.strip()
                    val = val.strip()
                    if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                        val = val[1:-1]
                    if key and key not in os.environ:
                        os.environ[key] = val
            except OSError:
                pass
            return


def _resolve_api_key(api_key: Optional[str]) -> str:
    direct = (api_key or os.environ.get("INGEST_API_KEY") or "").strip()
    if len(direct) >= 16:
        return direct
    key_file = (os.environ.get("INGEST_API_KEY_FILE") or "").strip()
    if key_file:
        try:
            content = Path(key_file).read_text(encoding="utf-8").strip()
            if len(content) >= 16:
                return content
        except OSError:
            pass
    return direct


class JournalIngestClient:
    """Client for `/api/ingest/*`, authenticated with `x-api-key`."""

    def __init__(
        self,
        api_url: Optional[str] = None,
        api_key: Optional[str] = None,
        timeout_sec: float = 30.0,
    ) -> None:
        raw_url = (api_url or os.environ.get("JOURNAL_API_URL") or "http://127.0.0.1:3001").strip()
        self.base_url = raw_url.rstrip("/")
        self.api_key = _resolve_api_key(api_key)
        self.timeout_sec = timeout_sec
        if len(self.api_key) < 16:
            raise ValueError(
                "INGEST_API_KEY must be set and at least 16 characters long "
                "(set INGEST_API_KEY / INGEST_API_KEY_FILE or copy the key from Settings → Data)."
            )

    def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        headers = {
            "x-api-key": self.api_key,
            "Accept": "application/json",
            "User-Agent": "trading-journal-provider/0.1",
        }
        if extra:
            headers.update(extra)
        return headers

    def _request_json(
        self,
        method: str,
        path: str,
        payload: Optional[Dict[str, Any]] = None,
        query: Optional[Dict[str, Any]] = None,
    ) -> Any:
        url = f"{self.base_url}{path}"
        if query:
            filtered = {k: str(v) for k, v in query.items() if v is not None}
            if filtered:
                url = f"{url}?{urllib.parse.urlencode(filtered)}"

        body: Optional[bytes] = None
        extra_headers: Dict[str, str] = {}
        if payload is not None:
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            extra_headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=body, headers=self._headers(extra_headers), method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                detail = exc.read().decode("utf-8", errors="replace")[:300]
            except Exception:
                pass
            raise IngestApiError(
                f"{method} {path} failed with HTTP {exc.code}: {detail or exc.reason}",
                status_code=exc.code,
            ) from exc
        except urllib.error.URLError as exc:
            raise IngestApiError(f"{method} {path} connection error: {exc.reason}") from exc

    def heartbeat(
        self,
        provider_id: str,
        kind: str,
        name: str,
        resolutions: Optional[List[str]] = None,
        same_day: bool = False,
        status: str = "healthy",
        status_detail: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "id": provider_id,
            "kind": kind,
            "name": name,
            "resolutions": resolutions or [],
            "sameDay": bool(same_day),
            "status": status,
            "statusDetail": status_detail,
        }
        return self._request_json("POST", "/api/ingest/providers/heartbeat", payload=payload)

    def get_manifest(self) -> Dict[str, Any]:
        """Fetch built-in provider enable flags and config versions (`GET /api/ingest/providers/manifest`)."""
        return dict(self._request_json("GET", "/api/ingest/providers/manifest") or {})

    def get_provider_config(self, provider_id: str) -> Dict[str, Any]:
        """Fetch provider-scoped DB config + decrypted secrets (`GET /api/ingest/providers/:id/config`)."""
        quoted = urllib.parse.quote(provider_id, safe="")
        return dict(self._request_json("GET", f"/api/ingest/providers/{quoted}/config") or {})

    def list_requests(
        self,
        include_upgrades: bool = True,
        same_day: Optional[bool] = None,
        limit: int = 250,
    ) -> List[Dict[str, Any]]:
        query: Dict[str, Any] = {
            "includeUpgrades": "true" if include_upgrades else "false",
            "limit": limit,
        }
        if same_day is not None:
            query["sameDay"] = "true" if same_day else "false"
        res = self._request_json("GET", "/api/ingest/market-data/requests", query=query)
        return list(res or [])

    def push_bars(
        self,
        contract_symbol: str,
        trading_date: str,
        provider: str,
        bars: Optional[List[Dict[str, Any]]] = None,
        resolution: str = "1s",
        dataset: str = "",
        provisional: bool = False,
        status: str = "ready",
        error: Optional[str] = None,
        force: bool = False,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "contractSymbol": contract_symbol,
            "tradingDate": trading_date,
            "provider": provider,
            "dataset": dataset,
            "resolution": resolution,
            "provisional": bool(provisional),
            "status": status,
            "force": bool(force),
        }
        if error is not None:
            payload["error"] = error
        if bars is not None:
            payload["bars"] = bars
        return self._request_json("POST", "/api/ingest/bars", payload=payload)

    def push_fills(
        self,
        source: str,
        fills: List[Dict[str, Any]],
        mode: str = "live",
    ) -> Dict[str, Any]:
        return self._request_json(
            "POST",
            "/api/ingest/fills",
            payload={"source": source, "mode": mode, "fills": fills},
        )

    def push_order_events(
        self,
        source: str,
        events: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        return self._request_json(
            "POST",
            "/api/ingest/order-events",
            payload={"source": source, "events": events},
        )

    def get_broker_connections(self) -> List[Dict[str, Any]]:
        """Fetch enabled broker connections with decrypted credentials for `broker-sync`."""
        res = self._request_json("GET", "/api/ingest/broker-connections")
        return list(res or [])

    def update_broker_connection_state(
        self,
        connection_id: str,
        status: Optional[str] = None,
        error: Optional[str] = None,
        last_sync_at: Optional[str] = None,
        cursor: Optional[Dict[str, Any]] = None,
        rotated_credentials: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {}
        if status is not None:
            payload["status"] = status
        if error is not None:
            payload["error"] = error
        if last_sync_at is not None:
            payload["lastSyncAt"] = last_sync_at
        if cursor is not None:
            payload["cursor"] = cursor
        if rotated_credentials:
            payload["rotatedCredentials"] = rotated_credentials
        return self._request_json(
            "POST",
            f"/api/ingest/broker-connections/{urllib.parse.quote(connection_id, safe='')}/state",
            payload=payload,
        )

    def iter_sse_events(self, read_timeout_sec: float = 65.0) -> Iterator[Dict[str, Any]]:
        """Stream real-time demand frames from `GET /api/ingest/stream` (SSE)."""
        url = f"{self.base_url}/api/ingest/stream"
        req = urllib.request.Request(
            url,
            headers=self._headers({"Accept": "text/event-stream", "Cache-Control": "no-cache"}),
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=read_timeout_sec) as resp:
            data_lines: List[str] = []
            for raw_bytes in resp:
                line = raw_bytes.decode("utf-8", errors="replace").rstrip("\r\n")
                if not line:
                    if data_lines:
                        raw_payload = "\n".join(data_lines)
                        data_lines.clear()
                        try:
                            yield json.loads(raw_payload)
                        except json.JSONDecodeError:
                            print(f"[sdk] ignored malformed SSE payload: {raw_payload[:120]}", file=sys.stderr)
                    continue
                if line.startswith("data:"):
                    data_lines.append(line[5:].lstrip())
