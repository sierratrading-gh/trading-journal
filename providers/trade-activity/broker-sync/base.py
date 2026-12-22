"""Shared base classes, HTTP helpers, signing primitives, and fill builders for broker-sync."""

from __future__ import annotations

import base64
import dataclasses
import datetime as dt
import hashlib
import hmac
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional


class BrokerAdapterError(RuntimeError):
    """Raised when a broker API returns an auth or transport error."""

    def __init__(self, message: str, status_code: Optional[int] = None) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclasses.dataclass
class ConnectionSpec:
    id: str
    broker_id: str
    label: str
    environment: str
    statement_timezone: str
    poll_interval_sec: int
    backfill_days: int
    credentials: Dict[str, str]
    cursor: Dict[str, Any]


@dataclasses.dataclass
class SyncBatchResult:
    fills: List[Dict[str, Any]] = dataclasses.field(default_factory=list)
    order_events: List[Dict[str, Any]] = dataclasses.field(default_factory=list)
    accounts: List[str] = dataclasses.field(default_factory=list)
    cursor: Optional[Dict[str, Any]] = None
    rotated_credentials: Optional[Dict[str, str]] = None


def utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def ms_to_iso(ms: int | float) -> str:
    return (
        dt.datetime.fromtimestamp(float(ms) / 1000.0, tz=dt.timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def sec_to_iso(sec: int | float) -> str:
    return (
        dt.datetime.fromtimestamp(float(sec), tz=dt.timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def normalize_iso(raw: Any) -> Optional[str]:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        val = float(raw)
        if val > 1e12:
            return ms_to_iso(val)
        if val > 1e9:
            return sec_to_iso(val)
        return None
    s = str(raw).strip()
    if not s:
        return None
    if s.isdigit():
        num = int(s)
        return ms_to_iso(num) if len(s) >= 13 else sec_to_iso(num)
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except ValueError:
        return None


def make_fill(
    *,
    source: str,
    account_identifier: str,
    contract_symbol: str,
    side: str,
    qty: float,
    price: float,
    exec_time_utc: str,
    asset_class: str = "equity",
    order_id: Optional[str] = None,
    fill_id: Optional[str] = None,
    external_id: Optional[str] = None,
    seq: Optional[int] = None,
) -> Dict[str, Any]:
    fill: Dict[str, Any] = {
        "source": source,
        "accountIdentifier": str(account_identifier).strip(),
        "contractSymbol": str(contract_symbol).strip().upper(),
        "side": "buy" if str(side).lower() in ("buy", "b", "bid", "long") else "sell",
        "qty": abs(float(qty)),
        "price": float(price),
        "execTimeUtc": exec_time_utc,
        "assetClass": asset_class,
    }
    if order_id:
        fill["orderId"] = str(order_id).strip()
    if fill_id:
        fill["fillId"] = str(fill_id).strip()
    if external_id:
        fill["externalId"] = str(external_id).strip()
    if seq is not None:
        fill["seq"] = int(seq)
    return fill


def http_request(
    method: str,
    url: str,
    *,
    headers: Optional[Dict[str, str]] = None,
    body: Optional[bytes] = None,
    timeout_sec: float = 20.0,
) -> bytes:
    req = urllib.request.Request(
        url,
        data=body,
        headers={"User-Agent": "TradingJournal-BrokerSync/1.0", **(headers or {})},
        method=method.upper(),
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise BrokerAdapterError(f"HTTP {exc.code}: {detail or exc.reason}", status_code=exc.code) from exc
    except urllib.error.URLError as exc:
        raise BrokerAdapterError(f"Network error: {exc.reason}") from exc


def http_json(
    method: str,
    url: str,
    *,
    headers: Optional[Dict[str, str]] = None,
    json_body: Any = None,
    form_body: Optional[Dict[str, str]] = None,
    timeout_sec: float = 20.0,
) -> Any:
    hdrs = dict(headers or {})
    body: Optional[bytes] = None
    if json_body is not None:
        body = json.dumps(json_body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    elif form_body is not None:
        body = urllib.parse.urlencode(form_body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/x-www-form-urlencoded")
    hdrs.setdefault("Accept", "application/json")
    raw = http_request(method, url, headers=hdrs, body=body, timeout_sec=timeout_sec)
    if not raw:
        return {}
    try:
        return json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise BrokerAdapterError(f"Invalid JSON response from {url}") from exc


def hmac_sha256_hex(secret: str, message: str) -> str:
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def hmac_sha256_b64(secret: str, message: str) -> str:
    return base64.b64encode(
        hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).digest()
    ).decode("ascii")


def hmac_sha384_hex(secret: str, message: str) -> str:
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha384).hexdigest()


def hmac_sha512_b64(secret_bytes: bytes, message: bytes) -> str:
    return base64.b64encode(hmac.new(secret_bytes, message, hashlib.sha512).digest()).decode("ascii")


class BrokerAdapter:
    """Base interface implemented by every native broker adapter."""

    broker_id: str = ""
    supports_websocket: bool = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        """Perform read-only broker API I/O and return raw provider payload."""
        raise NotImplementedError

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        """Pure, deterministic normalization from raw payload to fills/order-events."""
        raise NotImplementedError

    def sync(self, spec: ConnectionSpec, *, mode: str = "backfill") -> SyncBatchResult:
        raw = self.fetch_raw(spec, mode=mode)
        return self.normalize(raw, spec)

    def stream_live(
        self,
        spec: ConnectionSpec,
        on_batch: Callable[[SyncBatchResult], None],
        stop_flag: Any,
    ) -> bool:
        """
        Optional live WebSocket streaming loop. Returns True if streaming ran until
        stop_flag was set; returns False to fall back to fast polling.
        """
        return False
