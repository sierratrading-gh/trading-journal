#!/usr/bin/env python3
"""Official DTC Protocol trade-activity provider for Sierra Chart -> Trading Journal.

Connects as a read-only client to Sierra Chart's built-in DTC Protocol Server
(`Global Settings -> Sierra Chart Server Settings -> DTC Protocol Server`), negotiates
standard JSON encoding (`JSON_ENCODING = 2`), backfills recent executions via
`HISTORICAL_ORDER_FILLS_REQUEST` (`Type 303`), snapshots working brackets/stops via
`OPEN_ORDERS_REQUEST` (`Type 300`), and streams real-time fills + order-lifecycle events
from `ORDER_UPDATE` (`Type 301`) into `/api/ingest/fills` and `/api/ingest/order-events`.

Compliance & safety:
- Uses only Sierra Chart's documented DTC Protocol Server (never touches binary
  `TradeActivityLogs/*.data` or `.scid` files on disk, and never requests market data).
- Strictly read-only on the trading socket: never sends order-submission, modification,
  or cancellation messages.
- Zero external dependencies (Python 3.9+ standard library + `tj_provider_sdk`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import signal
import socket
import ssl
import struct
import sys
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Deque, Dict, Iterable, List, Optional, Pattern, Set, Tuple, Union

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import IngestApiError, JournalIngestClient, load_env_defaults  # noqa: E402

# =============================================================================
# DTC Protocol Constants (`DTCProtocol.h`, CURRENT_VERSION = 8)
# =============================================================================

DTC_PROTOCOL_VERSION = 8

# EncodingEnum
BINARY_ENCODING = 0
BINARY_WITH_VARIABLE_LENGTH_STRINGS = 1
JSON_ENCODING = 2
JSON_COMPACT_ENCODING = 3
PROTOCOL_BUFFERS = 4

# DTCMessageType
LOGON_REQUEST = 1
LOGON_RESPONSE = 2
HEARTBEAT = 3
LOGOFF = 5
ENCODING_REQUEST = 6
ENCODING_RESPONSE = 7

OPEN_ORDERS_REQUEST = 300
ORDER_UPDATE = 301
OPEN_ORDERS_REJECT = 302
HISTORICAL_ORDER_FILLS_REQUEST = 303
HISTORICAL_ORDER_FILL_RESPONSE = 304
HISTORICAL_ORDER_FILLS_REJECT = 308

TRADE_ACCOUNTS_REQUEST = 400
TRADE_ACCOUNT_RESPONSE = 401

GENERAL_LOG_MESSAGE = 701

# LogonStatusEnum
LOGON_SUCCESS = 1

# BuySellEnum
BUY_SELL_BUY = 1
BUY_SELL_SELL = 2

# OrderTypeEnum
ORDER_TYPE_NAMES: Dict[int, str] = {
    1: "Market",
    2: "Limit",
    3: "Stop",
    4: "Stop Limit",
    5: "Market If Touched",
    6: "Limit If Touched",
}

# OrderStatusEnum
ORDER_STATUS_ORDER_SENT = 1
ORDER_STATUS_PENDING_OPEN = 2
ORDER_STATUS_PENDING_CHILD = 3
ORDER_STATUS_OPEN = 4
ORDER_STATUS_PENDING_CANCEL_REPLACE = 5
ORDER_STATUS_PENDING_CANCEL = 6
ORDER_STATUS_FILLED = 7
ORDER_STATUS_CANCELED = 8
ORDER_STATUS_REJECTED = 9
ORDER_STATUS_PARTIALLY_FILLED = 10

# OrderUpdateReasonEnum
REASON_UNSET = 0
REASON_OPEN_ORDERS_RESPONSE = 1
REASON_NEW_ORDER_ACCEPTED = 2
REASON_GENERAL_ORDER_UPDATE = 3
REASON_ORDER_FILLED = 4
REASON_ORDER_FILLED_PARTIALLY = 5
REASON_ORDER_CANCELED = 6
REASON_ORDER_CANCEL_REPLACE_COMPLETE = 7
REASON_NEW_ORDER_REJECTED = 8
REASON_ORDER_CANCEL_REJECTED = 9
REASON_ORDER_CANCEL_REPLACE_REJECTED = 10

# Binary `s_EncodingRequest` / `s_EncodingResponse`:
#   uint16 Size (16), uint16 Type (6 or 7), int32 ProtocolVersion, int32 Encoding, char ProtocolType[4] ("DTC\0")
_BINARY_HEADER = struct.Struct("<HH")
_ENCODING_PACKET = struct.Struct("<HHii4s")

# Numeric bounds for filtering DTC `DBL_MAX` / `FLT_MAX` unset sentinels.
_MAX_VALID_PRICE = 1e30
_MAX_VALID_QTY = 1e12
BATCH_CHUNK_SIZE = 2_000
MAX_PENDING_BUFFER = 50_000

# CME equity-index futures roots whose raw Rithmic/DTC feed in Sierra Chart can report ×100 prices.
_X100_STANDARD_INDEX_ROOTS = frozenset({"ES", "MES", "NQ", "MNQ", "RTY", "M2K"})
_X100_DOW_ROOTS = frozenset({"YM", "MYM"})
# COMEX gold futures roots whose raw Sierra Chart DTC feed can report ×10 prices.
_X10_GOLD_ROOTS = frozenset({"GC", "MGC"})

_LEADING_BRACKET_TAG_RE = re.compile(r"^(?:\[[^\]]*\]\s*)+")
_SIM_BRACKET_RE = re.compile(r"^\[(?:sim|m)\]", re.IGNORECASE)
_NORM_SYM_RE = re.compile(r"^[A-Z0-9]+")
_CONTRACT_RE = re.compile(r"^([A-Z0-9]{1,3})[FGHJKMNQUVXZ]\d{1,2}$")
_LEAD_ALPHA_RE = re.compile(r"^[A-Z]+")
_DEFAULT_SIM_ACCT_RE = re.compile(r"^sim(?:\d+|[-_\s].*)?$", re.IGNORECASE)


class DtcProtocolError(RuntimeError):
    """Raised on DTC transport, handshake, or logon failure."""


# =============================================================================
# Normalization Helpers (Timestamps, Symbols, Accounts, Prices, Dedup Keys)
# =============================================================================


def parse_price_scales_map(raw: Optional[str]) -> Dict[str, float]:
    """Parse optional `'ES=100,NQ=100,GC=1'` per-root divisor overrides."""
    out: Dict[str, float] = {}
    if not raw:
        return out
    for entry in raw.split(","):
        part = entry.strip()
        if not part or "=" not in part:
            continue
        root, val_s = part.split("=", 1)
        root = root.strip().upper()
        try:
            val = float(val_s.strip())
        except ValueError:
            continue
        if root and math.isfinite(val) and val > 0:
            out[root] = val
    return out


def parse_accounts_filter(raw: Optional[str]) -> Optional[Set[str]]:
    """Parse optional comma-separated Sierra Chart account allowlist (case-insensitive, strips `(sim)`)."""
    if not raw or not raw.strip():
        return None
    items: Set[str] = set()
    for part in raw.split(","):
        cleaned = re.sub(r"\s*\(sim\)$", "", part.strip(), flags=re.IGNORECASE).strip().lower()
        if cleaned:
            items.add(cleaned)
    return items or None


def extract_symbol_root(symbol: str) -> str:
    """Extract futures root matching `apps/api/src/symbology/futures.ts` `extractRoot`."""
    stripped = _LEADING_BRACKET_TAG_RE.sub("", symbol.strip()).upper()
    m_norm = _NORM_SYM_RE.match(stripped)
    token = m_norm.group(0) if m_norm else stripped
    m_contract = _CONTRACT_RE.match(token)
    if m_contract and any("A" <= ch <= "Z" for ch in m_contract.group(1)):
        return m_contract.group(1)
    m_alpha = _LEAD_ALPHA_RE.match(token)
    return m_alpha.group(0) if m_alpha else token


def clean_contract_symbol(raw_symbol: Any) -> Tuple[str, bool]:
    """Normalize a DTC symbol string and detect any `[Sim]` / `[M]` replay prefix.

    Core's `normalizeSymbol` matches `^[A-Z0-9]+`, so leading bracket prefixes like
    `"[Sim]MESZ26-CME"` must be stripped before sending to `/api/ingest/*`.
    Returns `(cleaned_symbol_upper, had_sim_prefix)`.
    """
    raw = str(raw_symbol or "").strip()
    if not raw:
        return "", False
    had_sim_prefix = bool(_SIM_BRACKET_RE.match(raw))
    cleaned = _LEADING_BRACKET_TAG_RE.sub("", raw).strip().upper()
    return cleaned, had_sim_prefix


def format_account_identifier(
    raw_account: Any,
    *,
    info_text: str = "",
    had_sim_symbol_prefix: bool = False,
    force_sim: bool = False,
    sim_account_pattern: Optional[Pattern[str]] = _DEFAULT_SIM_ACCT_RE,
) -> str:
    """Format a Sierra Chart `TradeAccount` for Trading Journal (`Sim1` -> `Sim1 (sim)`).

    Matches `TradingJournalEnforcer.cpp` and other trade-activity providers so simulated
    practice never contaminates a live account of the same name.
    """
    acct = str(raw_account or "").strip()
    if not acct:
        return ""
    if re.search(r"\(sim\)$", acct, flags=re.IGNORECASE):
        base = re.sub(r"\s*\(sim\)$", "", acct, flags=re.IGNORECASE).strip()
        return f"{base} (sim)"

    info_lower = (info_text or "").lower()
    is_sim = (
        force_sim
        or had_sim_symbol_prefix
        or "trade simulation" in info_lower
        or (sim_account_pattern is not None and bool(sim_account_pattern.match(acct)))
    )
    return f"{acct} (sim)" if is_sim else acct


def parse_dtc_timestamp_utc(raw_ts: Any) -> Optional[str]:
    """Convert a DTC timestamp (epoch seconds, float seconds, ms, or µs) to ISO-8601 UTC."""
    if raw_ts is None or isinstance(raw_ts, bool):
        return None
    if isinstance(raw_ts, str):
        s = raw_ts.strip()
        if not s:
            return None
        try:
            num = float(s)
        except ValueError:
            # Handle already-ISO strings if a custom DTC bridge sends them
            try:
                iso = s[:-1] + "+00:00" if s.endswith("Z") else s
                dt = datetime.fromisoformat(iso)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                else:
                    dt = dt.astimezone(timezone.utc)
                return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"
            except ValueError:
                return None
    elif isinstance(raw_ts, (int, float)):
        num = float(raw_ts)
    else:
        return None

    if not math.isfinite(num) or num <= 0.0 or num >= _MAX_VALID_PRICE:
        return None

    # Disambiguate epoch units (post-2001):
    #   > 1e14 -> microseconds since 1970
    #   > 1e11 -> milliseconds since 1970
    #   else   -> seconds (possibly with fractional ms) since 1970
    if num > 1e14:
        sec = num / 1_000_000.0
    elif num > 1e11:
        sec = num / 1_000.0
    else:
        sec = num

    # Reject implausible dates (before 1990 or after 2200)
    if sec < 631_152_000 or sec > 7_258_118_400:
        return None

    dt = datetime.fromtimestamp(sec, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def clean_dtc_price(
    raw_val: Any,
    symbol: str,
    *,
    price_scale_mode: str = "auto",
    price_scales: Optional[Dict[str, float]] = None,
) -> Optional[float]:
    """Filter DTC unset sentinels (`0`, `FLT_MAX`, `DBL_MAX`) and de-scale to real price."""
    if raw_val is None or isinstance(raw_val, bool):
        return None
    try:
        val = float(raw_val)
    except (TypeError, ValueError):
        return None

    if not math.isfinite(val) or val == 0.0 or abs(val) >= _MAX_VALID_PRICE:
        return None

    root = extract_symbol_root(symbol)
    if price_scales and root in price_scales:
        divisor = price_scales[root]
    elif price_scale_mode != "auto":
        divisor = float(price_scale_mode)
    else:
        if root in _X100_STANDARD_INDEX_ROOTS and abs(val) >= 50_000.0:
            divisor = 100.0
        elif root in _X100_DOW_ROOTS and abs(val) >= 200_000.0:
            divisor = 100.0
        elif root in _X10_GOLD_ROOTS and abs(val) >= 15_000.0:
            divisor = 10.0
        else:
            divisor = 1.0

    return round(val / divisor, 8)


def clean_dtc_qty(raw_val: Any) -> Optional[Union[int, float]]:
    """Filter unset/non-positive DTC quantities and return an `int` when integral."""
    if raw_val is None or isinstance(raw_val, bool):
        return None
    try:
        val = float(raw_val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val <= 0.0 or val >= _MAX_VALID_QTY:
        return None
    rounded = round(val, 8)
    return int(rounded) if rounded.is_integer() else rounded


def parse_buy_sell(raw_val: Any) -> Optional[str]:
    """Map DTC `BuySellEnum` (`1`/`2` or string) to `'buy'` | `'sell'`."""
    if raw_val in (BUY_SELL_BUY, "1"):
        return "buy"
    if raw_val in (BUY_SELL_SELL, "2"):
        return "sell"
    if isinstance(raw_val, str):
        low = raw_val.strip().lower()
        if low in ("buy", "b", "buy_sell_buy"):
            return "buy"
        if low in ("sell", "s", "buy_sell_sell"):
            return "sell"
    return None


def parse_order_type(raw_val: Any) -> Optional[str]:
    """Map DTC `OrderTypeEnum` to human-readable labels expected by `risk-attribution.ts`."""
    if raw_val is None or isinstance(raw_val, bool):
        return None
    if isinstance(raw_val, (int, float)):
        code = int(raw_val)
        return ORDER_TYPE_NAMES.get(code)
    if isinstance(raw_val, str):
        s = raw_val.strip()
        if not s or s == "0":
            return None
        if s.isdigit():
            return ORDER_TYPE_NAMES.get(int(s))
        cleaned = re.sub(r"^ORDER_TYPE_", "", s, flags=re.IGNORECASE).replace("_", " ").strip()
        if cleaned.lower() == "unset":
            return None
        return cleaned.title()
    return None


def classify_order_update(reason_code: int, status_code: int) -> Tuple[str, str]:
    """Map `(OrderUpdateReasonEnum, OrderStatusEnum)` to `(OrderEventStatus, action_label)`.

    Crucially maps `ORDER_STATUS_PENDING_CHILD` (`3`) to `'held'` so `risk-attribution.ts`
    identifies Sierra Chart client-held bracket stops/targets at trade entry.
    """
    if status_code == ORDER_STATUS_PENDING_CHILD and reason_code in (
        REASON_UNSET,
        REASON_OPEN_ORDERS_RESPONSE,
        REASON_NEW_ORDER_ACCEPTED,
        REASON_GENERAL_ORDER_UPDATE,
    ):
        suffix = "Open Order Snapshot - Held" if reason_code == REASON_OPEN_ORDERS_RESPONSE else "Held"
        return "held", f"SierraChart DTC ({suffix})"

    if reason_code == REASON_NEW_ORDER_ACCEPTED:
        return "accepted", "SierraChart DTC (New)"
    if reason_code == REASON_ORDER_FILLED:
        return "filled", "SierraChart DTC (Filled)"
    if reason_code == REASON_ORDER_FILLED_PARTIALLY:
        return "partial_fill", "SierraChart DTC (Partial fill)"
    if reason_code == REASON_ORDER_CANCELED:
        return "canceled", "SierraChart DTC (Canceled)"
    if reason_code == REASON_ORDER_CANCEL_REPLACE_COMPLETE:
        return "replaced", "SierraChart DTC (Cancel/Replace complete)"
    if reason_code == REASON_NEW_ORDER_REJECTED:
        return "rejected", "SierraChart DTC (New order rejected)"
    if reason_code == REASON_ORDER_CANCEL_REJECTED:
        return "rejected", "SierraChart DTC (Cancel rejected)"
    if reason_code == REASON_ORDER_CANCEL_REPLACE_REJECTED:
        return "rejected", "SierraChart DTC (Cancel/Replace rejected)"

    # Fallback / `OPEN_ORDERS_REQUEST_RESPONSE` (`1`) / `GENERAL_ORDER_UPDATE` (`3`):
    status_map: Dict[int, Tuple[str, str]] = {
        ORDER_STATUS_ORDER_SENT: ("submitted", "User order entry"),
        ORDER_STATUS_PENDING_OPEN: ("submitted", "Pending open"),
        ORDER_STATUS_PENDING_CHILD: ("held", "Held"),
        ORDER_STATUS_OPEN: (
            "accepted" if reason_code == REASON_OPEN_ORDERS_RESPONSE else "modified",
            "Open Order Snapshot" if reason_code == REASON_OPEN_ORDERS_RESPONSE else "Order update",
        ),
        ORDER_STATUS_PENDING_CANCEL_REPLACE: ("modified", "Pending cancel/replace"),
        ORDER_STATUS_PENDING_CANCEL: ("other", "Pending cancel"),
        ORDER_STATUS_FILLED: ("filled", "Filled"),
        ORDER_STATUS_CANCELED: ("canceled", "Canceled"),
        ORDER_STATUS_REJECTED: ("rejected", "Rejected"),
        ORDER_STATUS_PARTIALLY_FILLED: ("partial_fill", "Partial fill"),
    }
    if status_code in status_map:
        st, label = status_map[status_code]
        return st, f"SierraChart DTC ({label})"
    if reason_code == REASON_GENERAL_ORDER_UPDATE:
        return "modified", "SierraChart DTC (Order update)"
    return "other", "SierraChart DTC (Status update)"


def _js_num_str(val: Optional[Union[int, float]]) -> str:
    """Format numbers identically to JavaScript `String(n)` for dedup key parity."""
    if val is None:
        return ""
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, int):
        return str(val)
    if math.isfinite(val) and val.is_integer() and abs(val) < 1e21:
        return str(int(val))
    return repr(val)


def build_fill_dedup_key(fill: Dict[str, Any]) -> str:
    """Mirror of `apps/api/src/common/fills.ts` `buildDedupKey`."""
    order_id = str(fill.get("orderId") or "").strip()
    fill_id = str(fill.get("fillId") or "").strip()
    if order_id and fill_id:
        return f"oid:{order_id}:{fill_id}"
    ext_id = str(fill.get("externalId") or "").strip()
    if ext_id:
        return f"ext:{ext_id}"
    return (
        f"syn:{fill['contractSymbol']}|{fill['execTimeUtc']}|"
        f"{fill['side']}|{fill['qty']}|{_js_num_str(fill['price'])}"
    )


def build_order_event_dedup_key(ev: Dict[str, Any]) -> str:
    """Mirror of `apps/api/src/common/orders.ts` `buildOrderEventDedupKey`."""
    parts = "|".join(
        [
            str(ev["accountIdentifier"]),
            str(ev["contractSymbol"]),
            str(ev["action"]),
            str(ev["eventTimeUtc"]),
            str(ev.get("transTimeUtc") or ""),
            str(ev.get("internalOrderId") or ""),
            str(ev.get("serviceOrderId") or ""),
            str(ev.get("orderType") or ""),
            str(ev.get("side") or ""),
            _js_num_str(ev.get("qty")),
            _js_num_str(ev.get("filledQty")),
            _js_num_str(ev.get("price")),
            _js_num_str(ev.get("price2")),
            _js_num_str(ev.get("fillPrice")),
            _js_num_str(ev.get("statusCode")),
            str(ev.get("fillExecutionId") or ""),
            str(ev.get("linkedServiceOrderId") or ""),
            _js_num_str(ev.get("positionQty")),
            str(ev.get("note") or ""),
        ]
    )
    digest = hashlib.sha1(parts.encode("utf-8")).hexdigest()
    prefix = ev.get("internalOrderId") or ev.get("serviceOrderId") or "?"
    return f"oev:{prefix}:{digest}"


def _parse_seq(exec_id: str, fallback: int) -> Union[int, float]:
    s = (exec_id or "").strip()
    if s:
        try:
            iv = int(s, 10)
            if iv > 0:
                return iv
        except ValueError:
            pass
    return fallback


def _first_present(msg: Dict[str, Any], keys: Iterable[str]) -> Any:
    for k in keys:
        if k in msg and msg[k] is not None and msg[k] != "":
            return msg[k]
    return None


def _clean_id(raw: Any) -> Optional[str]:
    if raw is None or isinstance(raw, bool):
        return None
    s = str(raw).strip()
    if not s or s == "0":
        return None
    return s


# =============================================================================
# Stateful DTC -> Trading Journal Message Normalizer
# =============================================================================


class DtcMessageNormalizer:
    """Converts DTC `HISTORICAL_ORDER_FILL_RESPONSE` and `ORDER_UPDATE` payloads into
    Trading Journal `NormalizedFill` and `NormalizedOrderEvent` dicts.
    """

    def __init__(
        self,
        *,
        source: str = "sierrachart-dtc",
        price_scale_mode: str = "auto",
        price_scales: Optional[Dict[str, float]] = None,
        accounts_filter: Optional[Set[str]] = None,
        force_sim: bool = False,
        sim_account_pattern: Optional[Pattern[str]] = _DEFAULT_SIM_ACCT_RE,
        now_fn: Optional[Callable[[], datetime]] = None,
    ) -> None:
        self.source = source
        self.price_scale_mode = price_scale_mode
        self.price_scales = price_scales or {}
        self.accounts_filter = accounts_filter
        self.force_sim = force_sim
        self.sim_account_pattern = sim_account_pattern
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))

        self._seq = 0
        # Track seen `(accountIdentifier, orderId, fillExecutionId)` and highest cumulative
        # filled quantity per `(accountIdentifier, orderId)` so coalesced rapid partial fills
        # with distinct `LastFillExecutionID` are preserved while duplicate Rithmic `(Filled)`
        # status echoes are suppressed.
        self._seen_exec_ids: Set[Tuple[str, str, str]] = set()
        self._hist_seen_fills: Set[Tuple[str, str, str]] = set()
        self._hist_cum_by_order: Dict[Tuple[str, str], float] = {}
        self._max_cum_filled: Dict[Tuple[str, str], float] = {}

    def _next_seq(self) -> int:
        self._seq += 1
        return self._seq

    def _now_iso(self) -> str:
        dt = self._now_fn().astimezone(timezone.utc)
        return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"

    def is_account_allowed(self, raw_account: Any) -> bool:
        acct = str(raw_account or "").strip()
        if not acct:
            return False
        if self.accounts_filter is None:
            return True
        base = re.sub(r"\s*\(sim\)$", "", acct, flags=re.IGNORECASE).strip().lower()
        return base in self.accounts_filter

    def normalize_historical_fill(self, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Convert `HISTORICAL_ORDER_FILL_RESPONSE` (`Type 304`) to `NormalizedFill`."""
        if int(msg.get("NoOrderFills") or 0) != 0:
            return None

        raw_account = msg.get("TradeAccount")
        if not self.is_account_allowed(raw_account):
            return None

        symbol, had_sim_prefix = clean_contract_symbol(msg.get("Symbol"))
        side = parse_buy_sell(msg.get("BuySell"))
        qty = clean_dtc_qty(msg.get("Quantity"))
        price = clean_dtc_price(
            msg.get("Price"),
            symbol,
            price_scale_mode=self.price_scale_mode,
            price_scales=self.price_scales,
        )
        exec_time_utc = parse_dtc_timestamp_utc(msg.get("DateTime"))
        info_text = str(msg.get("InfoText") or "").strip()
        account_id = format_account_identifier(
            raw_account,
            info_text=info_text,
            had_sim_symbol_prefix=had_sim_prefix,
            force_sim=self.force_sim,
            sim_account_pattern=self.sim_account_pattern,
        )

        if not (symbol and account_id and side and qty is not None and price is not None and exec_time_utc):
            return None

        order_id = _clean_id(msg.get("ServerOrderID"))
        fill_id = _clean_id(_first_present(msg, ("UniqueExecutionID", "ExecutionID")))
        seq = _parse_seq(fill_id or "", self._next_seq())

        fill: Dict[str, Any] = {
            "source": self.source,
            "accountIdentifier": account_id,
            "contractSymbol": symbol,
            "side": side,
            "qty": qty,
            "price": price,
            "execTimeUtc": exec_time_utc,
            "seq": seq,
        }
        if order_id:
            fill["orderId"] = order_id
        if fill_id:
            fill["fillId"] = fill_id
            if order_id:
                self._seen_exec_ids.add((account_id, order_id, fill_id))
        elif order_id:
            # Ensure deterministic `oid:` dedup key if a venue omits UniqueExecutionID
            fill["fillId"] = f"{exec_time_utc}:{side}:{qty}:{_js_num_str(price)}"

        if order_id and fill.get("fillId"):
            hkey = (account_id, order_id, str(fill["fillId"]))
            if hkey not in self._hist_seen_fills:
                self._hist_seen_fills.add(hkey)
                order_key = (account_id, order_id)
                new_hist_cum = round(self._hist_cum_by_order.get(order_key, 0.0) + float(qty), 8)
                self._hist_cum_by_order[order_key] = new_hist_cum
                if new_hist_cum > self._max_cum_filled.get(order_key, 0.0):
                    self._max_cum_filled[order_key] = new_hist_cum
        return fill

    def normalize_order_update(
        self, msg: Dict[str, Any]
    ) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """Convert `ORDER_UPDATE` (`Type 301`) to `(optional_fill, optional_order_event)`."""
        if int(msg.get("NoOrders") or 0) != 0:
            return None, None

        raw_account = msg.get("TradeAccount")
        if not self.is_account_allowed(raw_account):
            return None, None

        symbol, had_sim_prefix = clean_contract_symbol(msg.get("Symbol"))
        if not symbol:
            return None, None

        info_text = str(msg.get("InfoText") or "").strip()
        free_form = str(msg.get("FreeFormText") or "").strip()
        account_id = format_account_identifier(
            raw_account,
            info_text=f"{info_text} {free_form}".strip(),
            had_sim_symbol_prefix=had_sim_prefix,
            force_sim=self.force_sim,
            sim_account_pattern=self.sim_account_pattern,
        )
        if not account_id:
            return None, None

        server_order_id = _clean_id(msg.get("ServerOrderID"))
        client_order_id = _clean_id(msg.get("ClientOrderID"))
        internal_order_id = _clean_id(msg.get("InternalOrderID"))
        if not server_order_id and not client_order_id and not internal_order_id:
            return None, None

        reason_code = int(msg.get("OrderUpdateReason") or 0)
        status_code = int(msg.get("OrderStatus") or 0)
        status, action = classify_order_update(reason_code, status_code)

        side = parse_buy_sell(msg.get("BuySell"))
        order_type = parse_order_type(msg.get("OrderType"))
        order_qty = clean_dtc_qty(_first_present(msg, ("OrderQuantity", "Quantity")))
        filled_qty = clean_dtc_qty(msg.get("FilledQuantity"))

        price1 = clean_dtc_price(
            _first_present(msg, ("Price1", "Price")),
            symbol,
            price_scale_mode=self.price_scale_mode,
            price_scales=self.price_scales,
        )
        price2 = clean_dtc_price(
            msg.get("Price2"),
            symbol,
            price_scale_mode=self.price_scale_mode,
            price_scales=self.price_scales,
        )
        last_fill_price = clean_dtc_price(
            msg.get("LastFillPrice"),
            symbol,
            price_scale_mode=self.price_scale_mode,
            price_scales=self.price_scales,
        )
        avg_fill_price = clean_dtc_price(
            msg.get("AverageFillPrice"),
            symbol,
            price_scale_mode=self.price_scale_mode,
            price_scales=self.price_scales,
        )
        fill_exec_id = _clean_id(_first_present(msg, ("LastFillExecutionID", "UniqueExecutionID")))
        parent_order_id = _clean_id(msg.get("ParentServerOrderID"))

        trans_time_utc = parse_dtc_timestamp_utc(msg.get("LatestTransactionDateTime"))
        last_fill_time_utc = parse_dtc_timestamp_utc(msg.get("LastFillDateTime"))
        event_time_utc = (
            trans_time_utc
            or last_fill_time_utc
            or parse_dtc_timestamp_utc(msg.get("OrderReceivedDateTime"))
            or parse_dtc_timestamp_utc(msg.get("LastModificationDateTime"))
            or parse_dtc_timestamp_utc(msg.get("CreationDateTime"))
            or self._now_iso()
        )

        seq = self._next_seq()
        order_event: Dict[str, Any] = {
            "source": self.source,
            "accountIdentifier": account_id,
            "contractSymbol": symbol,
            "status": status,
            "action": action,
            "eventTimeUtc": event_time_utc,
            "seq": seq,
        }
        if internal_order_id:
            order_event["internalOrderId"] = internal_order_id
        if server_order_id:
            order_event["serviceOrderId"] = server_order_id
        if client_order_id:
            order_event["clientOrderId"] = client_order_id
        if parent_order_id:
            order_event["linkedServiceOrderId"] = parent_order_id
        if fill_exec_id:
            order_event["fillExecutionId"] = fill_exec_id
        if order_type:
            order_event["orderType"] = order_type
        if side:
            order_event["side"] = side
        if order_qty is not None:
            order_event["qty"] = order_qty
        if filled_qty is not None:
            order_event["filledQty"] = filled_qty
        if price1 is not None:
            order_event["price"] = price1
        if price2 is not None:
            order_event["price2"] = price2

        ev_fill_price = last_fill_price if last_fill_price is not None else avg_fill_price
        if ev_fill_price is not None and status in ("filled", "partial_fill"):
            order_event["fillPrice"] = ev_fill_price
        if status_code > 0:
            order_event["statusCode"] = status_code

        note_parts = [p for p in (free_form, info_text) if p]
        if note_parts:
            order_event["note"] = " | ".join(note_parts)[:256]
        if trans_time_utc:
            order_event["transTimeUtc"] = trans_time_utc

        # Seed cumulative fill watermark on open-order snapshots without emitting a duplicate live fill
        order_key = (account_id, server_order_id or client_order_id or "")
        if reason_code == REASON_OPEN_ORDERS_RESPONSE:
            if filled_qty is not None and order_key[1]:
                prev = self._max_cum_filled.get(order_key, 0.0)
                if float(filled_qty) > prev:
                    self._max_cum_filled[order_key] = float(filled_qty)
            return None, order_event

        # Extract live fill when this update represents an execution
        is_fill_update = reason_code in (REASON_ORDER_FILLED, REASON_ORDER_FILLED_PARTIALLY) or (
            reason_code == REASON_UNSET
            and status_code in (ORDER_STATUS_FILLED, ORDER_STATUS_PARTIALLY_FILLED)
        )
        if not is_fill_update or not side:
            return None, order_event

        last_fill_qty = clean_dtc_qty(msg.get("LastFillQuantity"))
        prev_cum = self._max_cum_filled.get(order_key, 0.0)
        fill_qty: Optional[Union[int, float]] = None

        if fill_exec_id and order_key[1]:
            exec_key = (account_id, order_key[1], fill_exec_id)
            if exec_key in self._seen_exec_ids:
                return None, order_event
            if last_fill_qty is not None:
                fill_qty = last_fill_qty
                self._seen_exec_ids.add(exec_key)
                new_cum = float(filled_qty) if filled_qty is not None else (prev_cum + float(last_fill_qty))
                if new_cum > prev_cum:
                    self._max_cum_filled[order_key] = new_cum
            elif filled_qty is not None and float(filled_qty) > prev_cum:
                cum_f = float(filled_qty)
                delta = round(cum_f - prev_cum, 8)
                self._seen_exec_ids.add(exec_key)
                self._max_cum_filled[order_key] = cum_f
                fill_qty = int(delta) if delta.is_integer() else delta
        elif filled_qty is not None and order_key[1]:
            cum_f = float(filled_qty)
            if cum_f <= prev_cum:
                return None, order_event
            delta = round(cum_f - prev_cum, 8)
            self._max_cum_filled[order_key] = cum_f
            fill_qty = last_fill_qty if last_fill_qty is not None else (
                int(delta) if delta.is_integer() else delta
            )
        elif last_fill_qty is not None:
            fill_qty = last_fill_qty

        exec_price = last_fill_price if last_fill_price is not None else avg_fill_price
        if fill_qty is None or exec_price is None:
            return None, order_event

        fill_time = last_fill_time_utc or trans_time_utc or event_time_utc
        effective_order_id = server_order_id or client_order_id
        effective_fill_id = fill_exec_id
        if not effective_fill_id and effective_order_id:
            if filled_qty is not None:
                effective_fill_id = f"{effective_order_id}:cum:{_js_num_str(filled_qty)}"
            else:
                effective_fill_id = f"{effective_order_id}:{fill_time}:{_js_num_str(fill_qty)}"

        live_fill: Dict[str, Any] = {
            "source": self.source,
            "accountIdentifier": account_id,
            "contractSymbol": symbol,
            "side": side,
            "qty": fill_qty,
            "price": exec_price,
            "execTimeUtc": fill_time,
            "seq": _parse_seq(fill_exec_id or "", seq),
        }
        if effective_order_id:
            live_fill["orderId"] = effective_order_id
        if effective_fill_id:
            live_fill["fillId"] = effective_fill_id

        return live_fill, order_event


# =============================================================================
# Raw TCP / TLS DTC JSON Transport (`ENCODING_REQUEST` + `\0`-framed JSON)
# =============================================================================


class DtcJsonConnection:
    """Client socket speaking DTC binary `ENCODING_REQUEST` followed by `\0`-terminated JSON."""

    def __init__(
        self,
        host: str,
        port: int,
        *,
        use_tls: bool = False,
        tls_verify: bool = True,
        connect_timeout_sec: float = 10.0,
        skip_encoding_request: bool = False,
    ) -> None:
        self.host = host
        self.port = port
        self.use_tls = use_tls
        self.tls_verify = tls_verify
        self.connect_timeout_sec = connect_timeout_sec
        self.skip_encoding_request = skip_encoding_request

        self._sock: Optional[socket.socket] = None
        self._rx_buf = bytearray()
        self._send_lock = threading.Lock()

    def connect(self) -> None:
        raw_sock = socket.create_connection((self.host, self.port), timeout=self.connect_timeout_sec)
        try:
            raw_sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass

        if self.use_tls:
            ctx = ssl.create_default_context()
            if not self.tls_verify:
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
            sock: socket.socket = ctx.wrap_socket(raw_sock, server_hostname=self.host)
        else:
            sock = raw_sock

        self._sock = sock
        self._rx_buf.clear()

        if not self.skip_encoding_request:
            self._negotiate_json_encoding()

    def _recv_exact_or_into_buf(self, min_bytes: int, timeout_sec: float) -> None:
        assert self._sock is not None
        self._sock.settimeout(timeout_sec)
        deadline = time.monotonic() + timeout_sec
        while len(self._rx_buf) < min_bytes:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise DtcProtocolError("Timed out waiting for DTC ENCODING_RESPONSE")
            self._sock.settimeout(remaining)
            chunk = self._sock.recv(4096)
            if not chunk:
                raise DtcProtocolError(
                    "Sierra Chart closed the DTC socket during handshake "
                    "(check Allowed Incoming IPs and Enable DTC Protocol Server)."
                )
            self._rx_buf.extend(chunk)

    def _negotiate_json_encoding(self) -> None:
        """Send 16-byte binary `ENCODING_REQUEST` for `JSON_ENCODING (2)` and verify reply."""
        assert self._sock is not None
        pkt = _ENCODING_PACKET.pack(
            _ENCODING_PACKET.size,
            ENCODING_REQUEST,
            DTC_PROTOCOL_VERSION,
            JSON_ENCODING,
            b"DTC\x00",
        )
        with self._send_lock:
            self._sock.sendall(pkt)

        self._recv_exact_or_into_buf(4, self.connect_timeout_sec)

        # Support both standard binary `s_EncodingResponse` and pre-set JSON `\0` reply
        first_non_ws = next((b for b in self._rx_buf if b not in (0x20, 0x09, 0x0D, 0x0A)), None)
        if first_non_ws == ord("{"):
            msg = self.recv_json(timeout_sec=self.connect_timeout_sec)
            if msg is None or int(msg.get("Type") or 0) != ENCODING_RESPONSE:
                raise DtcProtocolError(f"Unexpected JSON handshake response: {msg!r}")
            enc = int(msg.get("Encoding") or JSON_ENCODING)
            if enc not in (JSON_ENCODING, JSON_COMPACT_ENCODING):
                raise DtcProtocolError(f"Server rejected JSON encoding (returned Encoding={enc})")
            return

        size, msg_type = _BINARY_HEADER.unpack_from(self._rx_buf, 0)
        if size < 4 or size > 1024:
            raise DtcProtocolError(
                f"Invalid binary DTC header size={size} type={msg_type} on {self.host}:{self.port}"
            )
        self._recv_exact_or_into_buf(size, self.connect_timeout_sec)
        frame = bytes(self._rx_buf[:size])
        del self._rx_buf[:size]

        if msg_type != ENCODING_RESPONSE:
            raise DtcProtocolError(f"Expected ENCODING_RESPONSE (7), received Type={msg_type}")
        if len(frame) >= 12:
            _sz, _tp, _ver, encoding = struct.unpack_from("<HHii", frame, 0)
            if encoding not in (JSON_ENCODING, JSON_COMPACT_ENCODING):
                raise DtcProtocolError(
                    f"Sierra Chart DTC Server declined JSON encoding (returned Encoding={encoding})"
                )

    def send_json(self, payload: Dict[str, Any]) -> None:
        if self._sock is None:
            raise DtcProtocolError("DTC socket is not connected")
        wire = json.dumps(payload, separators=(",", ":")).encode("utf-8") + b"\x00"
        with self._send_lock:
            self._sock.sendall(wire)

    def recv_json(self, timeout_sec: float = 1.0) -> Optional[Dict[str, Any]]:
        """Return the next `\0`-delimited JSON message, or `None` on read timeout.

        Raises `DtcProtocolError` when the remote peer closes the TCP connection.
        """
        if self._sock is None:
            raise DtcProtocolError("DTC socket is not connected")

        while True:
            nul_idx = self._rx_buf.find(b"\x00")
            if nul_idx != -1:
                raw_frame = bytes(self._rx_buf[:nul_idx])
                del self._rx_buf[: nul_idx + 1]
                text = raw_frame.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                try:
                    obj = json.loads(text)
                except json.JSONDecodeError as exc:
                    raise DtcProtocolError(f"Malformed DTC JSON frame: {text[:160]!r}") from exc
                if isinstance(obj, dict):
                    return obj
                continue

            self._sock.settimeout(timeout_sec)
            try:
                chunk = self._sock.recv(16_384)
            except socket.timeout:
                return None
            if not chunk:
                raise DtcProtocolError("Sierra Chart DTC Server closed the connection")
            self._rx_buf.extend(chunk)

    def close(self) -> None:
        sock, self._sock = self._sock, None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass


# =============================================================================
# Sierra Chart DTC Provider Daemon / One-Shot Sync Runner
# =============================================================================


class SierraChartDtcProvider:
    """Manages DTC session lifecycle, historical fill backfill, live `ORDER_UPDATE`
    streaming, pause-safe buffering, and Trading Journal provider heartbeats.
    """

    def __init__(
        self,
        client: JournalIngestClient,
        *,
        dtc_host: str = "127.0.0.1",
        dtc_port: int = 11099,
        username: str = "",
        password: str = "",
        use_tls: bool = False,
        tls_verify: bool = True,
        skip_encoding_request: bool = False,
        backfill_days: int = 7,
        dtc_heartbeat_sec: int = 15,
        journal_heartbeat_sec: float = 30.0,
        reconnect_min_sec: float = 2.0,
        reconnect_max_sec: float = 30.0,
        batch_idle_sec: float = 0.08,
        batch_max_sec: float = 0.25,
        price_scale_mode: str = "auto",
        price_scales: Optional[Dict[str, float]] = None,
        accounts_filter: Optional[Set[str]] = None,
        force_sim: bool = False,
        sim_account_pattern: Optional[Pattern[str]] = _DEFAULT_SIM_ACCT_RE,
        provider_id: str = "sierrachart-dtc",
        provider_name: str = "Sierra Chart (DTC Protocol)",
        source_label: str = "sierrachart-dtc",
        connection_factory: Optional[Callable[[], DtcJsonConnection]] = None,
    ) -> None:
        self.client = client
        self._default_dtc_host = dtc_host
        self.dtc_host = dtc_host
        self.dtc_port = int(dtc_port)
        self.username = username
        self.password = password
        self.use_tls = use_tls
        self.tls_verify = tls_verify
        self.skip_encoding_request = skip_encoding_request
        self.backfill_days = max(0, int(backfill_days))
        self.dtc_heartbeat_sec = max(5, int(dtc_heartbeat_sec))
        self.journal_heartbeat_sec = max(5.0, float(journal_heartbeat_sec))
        self.reconnect_min_sec = max(0.05, float(reconnect_min_sec))
        self.reconnect_max_sec = max(self.reconnect_min_sec, float(reconnect_max_sec))
        self.batch_idle_sec = max(0.0, float(batch_idle_sec))
        self.batch_max_sec = max(self.batch_idle_sec, float(batch_max_sec))
        self.provider_id = provider_id
        self.provider_name = provider_name
        self.source_label = source_label

        self.normalizer = DtcMessageNormalizer(
            source=source_label,
            price_scale_mode=price_scale_mode,
            price_scales=price_scales,
            accounts_filter=accounts_filter,
            force_sim=force_sim,
            sim_account_pattern=sim_account_pattern,
        )
        self._connection_factory = connection_factory or self._default_connection

        self._stop = threading.Event()
        self._reconnect_requested = False
        self._config_version: Optional[str] = None
        self._req_id = 0
        self._last_session_logged_on = False
        self._last_journal_hb_mono = 0.0
        self._health_status = "healthy"
        self._health_detail = f"Connecting to {self.dtc_host}:{self.dtc_port}"

        self._seen_fill_keys: Set[str] = set()
        self._seen_event_keys: Set[str] = set()
        self._pending_backfill_fills: Deque[Tuple[str, Dict[str, Any]]] = deque()
        self._pending_live_fills: Deque[Tuple[str, Dict[str, Any]]] = deque()
        self._pending_order_events: Deque[Tuple[str, Dict[str, Any]]] = deque()

        self.total_fills_inserted = 0
        self.total_events_inserted = 0
        self.connected_accounts: List[str] = []

    def _default_connection(self) -> DtcJsonConnection:
        return DtcJsonConnection(
            self.dtc_host,
            self.dtc_port,
            use_tls=self.use_tls,
            tls_verify=self.tls_verify,
            skip_encoding_request=self.skip_encoding_request,
        )

    def _next_request_id(self) -> int:
        self._req_id += 1
        return self._req_id

    def log(self, msg: str) -> None:
        print(f"[{self.provider_id}] {msg}", file=sys.stderr, flush=True)

    def apply_remote_config(self, cfg: Dict[str, Any]) -> bool:
        """Apply DB-backed config fields; returns True if connection settings changed."""
        prev_conn = (
            self.dtc_host,
            self.dtc_port,
            self.username,
            self.password,
            self.use_tls,
            self.tls_verify,
            self.skip_encoding_request,
            self.backfill_days,
            frozenset(self.normalizer.accounts_filter or ()),
        )

        raw_host = str(cfg.get("dtcHost") or "").strip()
        self.dtc_host = raw_host if raw_host else self._default_dtc_host
        if cfg.get("dtcPort") is not None:
            try:
                port = int(cfg["dtcPort"])
                if 1 <= port <= 65535:
                    self.dtc_port = port
            except (TypeError, ValueError):
                pass
        if isinstance(cfg.get("username"), str):
            self.username = cfg["username"]
        if isinstance(cfg.get("password"), str):
            self.password = cfg["password"]
        if cfg.get("backfillDays") is not None:
            try:
                self.backfill_days = max(0, int(cfg["backfillDays"]))
            except (TypeError, ValueError):
                pass
        if isinstance(cfg.get("tls"), bool):
            self.use_tls = cfg["tls"]
        if isinstance(cfg.get("tlsInsecure"), bool):
            self.tls_verify = not cfg["tlsInsecure"]
        if isinstance(cfg.get("skipEncodingRequest"), bool):
            self.skip_encoding_request = cfg["skipEncodingRequest"]

        raw_accounts = cfg.get("accounts")
        if isinstance(raw_accounts, list):
            cleaned = {str(a).strip() for a in raw_accounts if str(a).strip()}
            self.normalizer.accounts_filter = cleaned if cleaned else None
        elif isinstance(raw_accounts, str):
            self.normalizer.accounts_filter = parse_accounts_filter(raw_accounts)

        if isinstance(cfg.get("priceScale"), str) and cfg["priceScale"].strip():
            self.normalizer.price_scale_mode = cfg["priceScale"].strip()
        raw_scales = cfg.get("priceScales")
        if isinstance(raw_scales, dict):
            parsed_scales: Dict[str, float] = {}
            for k, v in raw_scales.items():
                try:
                    n = float(v)
                    if str(k).strip() and n > 0:
                        parsed_scales[str(k).strip().upper()] = n
                except (TypeError, ValueError):
                    pass
            self.normalizer.price_scales = parsed_scales
        elif isinstance(raw_scales, str):
            self.normalizer.price_scales = parse_price_scales_map(raw_scales)

        if isinstance(cfg.get("forceSim"), bool):
            self.normalizer.force_sim = cfg["forceSim"]
        if isinstance(cfg.get("simAccountRegex"), str):
            raw_re = cfg["simAccountRegex"].strip()
            if raw_re:
                try:
                    self.normalizer.sim_account_pattern = re.compile(raw_re, re.IGNORECASE)
                except re.error as exc:
                    self.log(f"ignoring invalid simAccountRegex {raw_re!r}: {exc}")
            else:
                self.normalizer.sim_account_pattern = None

        next_conn = (
            self.dtc_host,
            self.dtc_port,
            self.username,
            self.password,
            self.use_tls,
            self.tls_verify,
            self.skip_encoding_request,
            self.backfill_days,
            frozenset(self.normalizer.accounts_filter or ()),
        )
        return next_conn != prev_conn

    def sync_remote_config(self) -> bool:
        """Fetch remote config from Core and request a clean DTC reconnect if needed."""
        if not hasattr(self.client, "get_provider_config"):
            return False
        try:
            payload = self.client.get_provider_config(self.provider_id)
        except Exception as exc:
            self.log(f"remote config warning: {exc}")
            return False
        ver = payload.get("version")
        if ver is not None and ver == self._config_version:
            return False
        first_load = self._config_version is None
        self._config_version = str(ver) if ver is not None else None
        changed_conn = self.apply_remote_config(payload.get("config") or {})
        if changed_conn and not first_load:
            self.log(f"config updated -> reconnecting to {self.dtc_host}:{self.dtc_port}")
            self._reconnect_requested = True
        return True

    def send_journal_heartbeat(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and (now - self._last_journal_hb_mono) < self.journal_heartbeat_sec:
            return
        self._last_journal_hb_mono = now
        try:
            resp = self.client.heartbeat(
                provider_id=self.provider_id,
                kind="trade-activity",
                name=self.provider_name,
                resolutions=[],
                same_day=True,
                status=self._health_status,
                status_detail=self._health_detail[:450] if self._health_detail else None,
            )
            remote_ver = resp.get("configVersion") if isinstance(resp, dict) else None
            if remote_ver and remote_ver != self._config_version:
                self.sync_remote_config()
        except Exception as exc:
            self.log(f"heartbeat warning: {exc}")

    # --- Queueing & Pause-Safe Flushing to Core `/api/ingest/*` ----------------

    def _enqueue_fill(self, fill: Dict[str, Any], *, mode: str) -> None:
        dkey = f"{fill['accountIdentifier']}|{build_fill_dedup_key(fill)}"
        if dkey in self._seen_fill_keys:
            return
        target = self._pending_backfill_fills if mode == "backfill" else self._pending_live_fills
        if len(target) >= MAX_PENDING_BUFFER:
            target.popleft()
        target.append((dkey, fill))

    def _enqueue_order_event(self, ev: Dict[str, Any]) -> None:
        dkey = f"{ev['accountIdentifier']}|{build_order_event_dedup_key(ev)}"
        if dkey in self._seen_event_keys:
            return
        if len(self._pending_order_events) >= MAX_PENDING_BUFFER:
            self._pending_order_events.popleft()
        self._pending_order_events.append((dkey, ev))

    def flush_pending(self) -> Tuple[int, int, bool]:
        """Push queued backfill fills, live fills, and order events to Core.

        If Core reports `{"paused": true}` (`Settings -> Reconcile -> Pause live ingestion`),
        live items stay queued in memory so executions occurring during a pause are delivered
        intact once resumed.
        Returns `(fills_inserted, events_inserted, is_paused)`.
        """
        fills_inserted = 0
        events_inserted = 0
        is_paused = False

        # 1. Backfill fills (exempt from Core's `liveIngestPaused` forward-only guard)
        while self._pending_backfill_fills:
            batch_pairs = [
                self._pending_backfill_fills.popleft()
                for _ in range(min(BATCH_CHUNK_SIZE, len(self._pending_backfill_fills)))
            ]
            try:
                resp = self.client.push_fills(
                    source=self.source_label,
                    fills=[p[1] for p in batch_pairs],
                    mode="backfill",
                )
            except Exception:
                for pair in reversed(batch_pairs):
                    self._pending_backfill_fills.appendleft(pair)
                raise

            for dkey, _ in batch_pairs:
                self._seen_fill_keys.add(dkey)
            ins = int(resp.get("inserted", 0))
            dups = int(resp.get("duplicatesSkipped", 0))
            skipped = int(resp.get("skipped", 0))
            fills_inserted += ins
            self.total_fills_inserted += ins
            if ins > 0 or skipped > 0:
                self.log(f"backfill: +{ins} fill(s) ({dups} dup, {skipped} skipped)")

        # 2. Live fills
        while self._pending_live_fills:
            batch_pairs = [
                self._pending_live_fills.popleft()
                for _ in range(min(BATCH_CHUNK_SIZE, len(self._pending_live_fills)))
            ]
            try:
                resp = self.client.push_fills(
                    source=self.source_label,
                    fills=[p[1] for p in batch_pairs],
                    mode="live",
                )
            except Exception:
                for pair in reversed(batch_pairs):
                    self._pending_live_fills.appendleft(pair)
                raise

            if resp.get("paused") is True:
                for pair in reversed(batch_pairs):
                    self._pending_live_fills.appendleft(pair)
                is_paused = True
                break

            for dkey, _ in batch_pairs:
                self._seen_fill_keys.add(dkey)
            ins = int(resp.get("inserted", 0))
            dups = int(resp.get("duplicatesSkipped", 0))
            skipped = int(resp.get("skipped", 0))
            stale = int(resp.get("staleSkipped", 0))
            fills_inserted += ins
            self.total_fills_inserted += ins
            if ins > 0 or skipped > 0 or stale > 0:
                self.log(f"live: +{ins} fill(s) ({dups} dup, {skipped} skipped, {stale} stale)")

        # 3. Order-lifecycle events
        while self._pending_order_events:
            batch_pairs = [
                self._pending_order_events.popleft()
                for _ in range(min(BATCH_CHUNK_SIZE, len(self._pending_order_events)))
            ]
            try:
                resp = self.client.push_order_events(
                    source=self.source_label,
                    events=[p[1] for p in batch_pairs],
                )
            except Exception:
                for pair in reversed(batch_pairs):
                    self._pending_order_events.appendleft(pair)
                raise

            if resp.get("paused") is True:
                for pair in reversed(batch_pairs):
                    self._pending_order_events.appendleft(pair)
                is_paused = True
                break

            for dkey, _ in batch_pairs:
                self._seen_event_keys.add(dkey)
            ins_ev = int(resp.get("inserted", 0))
            events_inserted += ins_ev
            self.total_events_inserted += ins_ev
            if ins_ev > 0:
                self.log(f"live: +{ins_ev} order event(s)")

        return fills_inserted, events_inserted, is_paused

    # --- DTC Session Handshake & Synchronization ------------------------------

    def _logon(self, conn: DtcJsonConnection) -> Dict[str, Any]:
        conn.send_json(
            {
                "Type": LOGON_REQUEST,
                "ProtocolVersion": DTC_PROTOCOL_VERSION,
                "Username": self.username,
                "Password": self.password,
                "GeneralTextData": "TradingJournal-DTC-ReadOnly",
                "HeartbeatIntervalInSeconds": self.dtc_heartbeat_sec,
                "ClientName": "Trading Journal DTC Bridge",
            }
        )
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            msg = conn.recv_json(timeout_sec=max(0.2, deadline - time.monotonic()))
            if msg is None:
                continue
            mtype = int(msg.get("Type") or 0)
            if mtype == HEARTBEAT:
                continue
            if mtype == LOGON_RESPONSE:
                result = int(msg.get("Result") or 0)
                if result != LOGON_SUCCESS:
                    reason = msg.get("ResultText") or f"Result={result}"
                    raise DtcProtocolError(f"Sierra Chart DTC logon rejected: {reason}")
                if int(msg.get("TradingIsSupported") or 0) == 0:
                    self.log(
                        "warning: Sierra Chart DTC Server reported TradingIsSupported=0 — "
                        "enable 'Allow Trading = Yes' under DTC Protocol Server Settings so "
                        "Sierra Chart exposes Trade Accounts, Historical Fills, and Order Updates."
                    )
                return msg
            if mtype == LOGOFF:
                raise DtcProtocolError(f"Sierra Chart sent LOGOFF during logon: {msg.get('Reason', '')}")
        raise DtcProtocolError("Timed out waiting for DTC LOGON_RESPONSE")

    def _handle_async_message(self, msg: Dict[str, Any]) -> None:
        mtype = int(msg.get("Type") or 0)
        if mtype == HISTORICAL_ORDER_FILL_RESPONSE:
            fill = self.normalizer.normalize_historical_fill(msg)
            if fill is not None:
                self._enqueue_fill(fill, mode="backfill")
        elif mtype == ORDER_UPDATE:
            live_fill, order_ev = self.normalizer.normalize_order_update(msg)
            if live_fill is not None:
                self._enqueue_fill(live_fill, mode="live")
            if order_ev is not None:
                self._enqueue_order_event(order_ev)
        elif mtype == GENERAL_LOG_MESSAGE:
            text = str(msg.get("MessageText") or "").strip()
            if text:
                self.log(f"server message: {text}")
        elif mtype in (OPEN_ORDERS_REJECT, HISTORICAL_ORDER_FILLS_REJECT):
            rej = str(msg.get("RejectText") or "").strip()
            self.log(f"request rejected (Type={mtype}): {rej or 'unspecified'} — check 'Allow Trading = Yes'")

    def _discover_accounts(self, conn: DtcJsonConnection, timeout_sec: float = 5.0) -> List[str]:
        req_id = self._next_request_id()
        conn.send_json({"Type": TRADE_ACCOUNTS_REQUEST, "RequestID": req_id})

        accounts: List[str] = []
        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            msg = conn.recv_json(timeout_sec=min(1.0, max(0.1, deadline - time.monotonic())))
            if msg is None:
                if accounts:
                    break
                continue
            mtype = int(msg.get("Type") or 0)
            if mtype == TRADE_ACCOUNT_RESPONSE:
                acct = str(msg.get("TradeAccount") or "").strip()
                if acct and self.normalizer.is_account_allowed(acct) and acct not in accounts:
                    accounts.append(acct)
                total = int(msg.get("TotalNumberMessages") or 0)
                num = int(msg.get("MessageNumber") or 0)
                if total <= 0 or (num >= total and total > 0):
                    break
            elif mtype == LOGOFF:
                raise DtcProtocolError(f"Server logged off: {msg.get('Reason', '')}")
            else:
                self._handle_async_message(msg)
        return accounts

    def _backfill_historical_fills(
        self,
        conn: DtcJsonConnection,
        accounts: List[str],
        timeout_sec: float = 15.0,
    ) -> None:
        if self.backfill_days <= 0:
            return

        targets = accounts if accounts else [""]
        for acct in targets:
            req_id = self._next_request_id()
            payload: Dict[str, Any] = {
                "Type": HISTORICAL_ORDER_FILLS_REQUEST,
                "RequestID": req_id,
                "NumberOfDays": self.backfill_days,
            }
            if acct:
                payload["TradeAccount"] = acct
            conn.send_json(payload)

            hard_deadline = time.monotonic() + max(timeout_sec, 120.0)
            idle_deadline = time.monotonic() + timeout_sec
            while time.monotonic() < min(hard_deadline, idle_deadline):
                wait_s = min(1.0, max(0.1, min(hard_deadline, idle_deadline) - time.monotonic()))
                msg = conn.recv_json(timeout_sec=wait_s)
                if msg is None:
                    break
                idle_deadline = time.monotonic() + timeout_sec
                mtype = int(msg.get("Type") or 0)
                if mtype == HISTORICAL_ORDER_FILL_RESPONSE and int(msg.get("RequestID") or req_id) == req_id:
                    self._handle_async_message(msg)
                    if int(msg.get("NoOrderFills") or 0) != 0:
                        break
                    total = int(msg.get("TotalNumberMessages") or 0)
                    num = int(msg.get("MessageNumber") or 0)
                    if total > 0 and num >= total:
                        break
                elif mtype == HISTORICAL_ORDER_FILLS_REJECT and int(msg.get("RequestID") or req_id) == req_id:
                    self._handle_async_message(msg)
                    break
                elif mtype == LOGOFF:
                    raise DtcProtocolError(f"Server logged off: {msg.get('Reason', '')}")
                else:
                    self._handle_async_message(msg)

    def _request_open_orders(self, conn: DtcJsonConnection, timeout_sec: float = 5.0) -> None:
        req_id = self._next_request_id()
        conn.send_json(
            {
                "Type": OPEN_ORDERS_REQUEST,
                "RequestID": req_id,
                "RequestAllOrders": 1,
            }
        )
        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            msg = conn.recv_json(timeout_sec=min(0.75, max(0.1, deadline - time.monotonic())))
            if msg is None:
                break
            mtype = int(msg.get("Type") or 0)
            if mtype == ORDER_UPDATE and int(msg.get("RequestID") or 0) == req_id:
                self._handle_async_message(msg)
                if int(msg.get("NoOrders") or 0) != 0:
                    break
                total = int(msg.get("TotalNumberMessages") or 0)
                num = int(msg.get("MessageNumber") or 0)
                if total > 0 and num >= total:
                    break
            elif mtype == OPEN_ORDERS_REJECT and int(msg.get("RequestID") or req_id) == req_id:
                self._handle_async_message(msg)
                break
            elif mtype == LOGOFF:
                raise DtcProtocolError(f"Server logged off: {msg.get('Reason', '')}")
            else:
                self._handle_async_message(msg)

    def _update_healthy_detail(self, *, is_paused: bool = False) -> None:
        self._health_status = "healthy"
        if is_paused:
            queued = len(self._pending_live_fills) + len(self._pending_order_events)
            self._health_detail = (
                f"Paused in Settings -> Reconcile ({queued} live item(s) buffered in memory)"
            )
            return
        acct_note = (
            f"{len(self.connected_accounts)} account(s)"
            if self.connected_accounts
            else f"{self.dtc_host}:{self.dtc_port}"
        )
        self._health_detail = (
            f"Connected ({acct_note}; {self.total_fills_inserted} fills, "
            f"{self.total_events_inserted} order events synced)"
        )

    def sync_once(self) -> Tuple[int, int]:
        """Connect, backfill historical fills + current working orders once, flush, and disconnect."""
        conn = self._connection_factory()
        try:
            conn.connect()
            self._logon(conn)
            self.connected_accounts = self._discover_accounts(conn)
            self._backfill_historical_fills(conn, self.connected_accounts)
            self._request_open_orders(conn)
            fills_ins, events_ins, is_paused = self.flush_pending()
            self._update_healthy_detail(is_paused=is_paused)
            self.send_journal_heartbeat(force=True)
            return fills_ins, events_ins
        finally:
            conn.close()

    def _run_session(self, conn: DtcJsonConnection) -> None:
        self._last_session_logged_on = False
        conn.connect()
        logon_resp = self._logon(conn)
        self._last_session_logged_on = True
        server_name = str(logon_resp.get("ServerName") or "Sierra Chart DTC").strip()
        self.connected_accounts = self._discover_accounts(conn)
        self.log(
            f"connected to {server_name} ({self.dtc_host}:{self.dtc_port}); "
            f"accounts={self.connected_accounts or ['<all>']}"
        )

        self._backfill_historical_fills(conn, self.connected_accounts)
        self._request_open_orders(conn)
        _, _, is_paused = self.flush_pending()
        self._update_healthy_detail(is_paused=is_paused)
        self.send_journal_heartbeat(force=True)

        last_dtc_hb = time.monotonic()
        last_flush_attempt = time.monotonic()

        while not self._stop.is_set():
            msg = conn.recv_json(timeout_sec=1.0)
            now = time.monotonic()

            if msg is not None:
                mtype = int(msg.get("Type") or 0)
                if mtype == HEARTBEAT:
                    pass
                elif mtype == LOGOFF:
                    raise DtcProtocolError(f"Sierra Chart sent LOGOFF: {msg.get('Reason', '')}")
                else:
                    self._handle_async_message(msg)
                    # Micro-batching: drain follow-up frames from a multi-account copy burst
                    # before making a blocking HTTP POST to Core so all 7 accounts flush together.
                    if self.batch_idle_sec > 0.0:
                        burst_deadline = time.monotonic() + self.batch_max_sec
                        while not self._stop.is_set():
                            queued = (
                                len(self._pending_live_fills)
                                + len(self._pending_backfill_fills)
                                + len(self._pending_order_events)
                            )
                            if queued >= BATCH_CHUNK_SIZE:
                                break
                            remaining = burst_deadline - time.monotonic()
                            if remaining <= 0.0:
                                break
                            nxt = conn.recv_json(timeout_sec=min(self.batch_idle_sec, remaining))
                            if nxt is None:
                                break
                            nt = int(nxt.get("Type") or 0)
                            if nt == HEARTBEAT:
                                continue
                            if nt == LOGOFF:
                                raise DtcProtocolError(f"Sierra Chart sent LOGOFF: {nxt.get('Reason', '')}")
                            self._handle_async_message(nxt)
                        now = time.monotonic()

            # Periodically send DTC HEARTBEAT so Sierra Chart never drops an idle socket
            if (now - last_dtc_hb) >= self.dtc_heartbeat_sec:
                conn.send_json({"Type": HEARTBEAT, "CurrentDateTime": int(time.time())})
                last_dtc_hb = now

            has_pending = bool(
                self._pending_backfill_fills
                or self._pending_live_fills
                or self._pending_order_events
            )
            # Flush immediately on fresh data, or retry every 5s when paused / recovering
            if has_pending and (msg is not None or (now - last_flush_attempt) >= 5.0):
                last_flush_attempt = now
                try:
                    fills_ins, events_ins, is_paused = self.flush_pending()
                    self._update_healthy_detail(is_paused=is_paused)
                    if fills_ins > 0 or events_ins > 0:
                        self.send_journal_heartbeat(force=True)
                except IngestApiError as exc:
                    self._health_status = "degraded"
                    self._health_detail = f"Journal API error (buffering in memory): {exc}"[:240]
                    self.log(self._health_detail)

            self.send_journal_heartbeat(force=False)
            if self._reconnect_requested:
                self._reconnect_requested = False
                return

    def run_forever(self) -> None:
        """Maintain a persistent DTC connection with exponential-backoff auto-reconnect."""

        def _handle_sig(_signum: int, _frame: Any) -> None:
            self.log("shutting down...")
            self._stop.set()

        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGINT, _handle_sig)
            signal.signal(signal.SIGTERM, _handle_sig)

        self.log(
            f"starting ({self.provider_name}) DTC={self.dtc_host}:{self.dtc_port} -> {self.client.base_url}"
        )
        self.send_journal_heartbeat(force=True)

        backoff = self.reconnect_min_sec
        while not self._stop.is_set():
            conn = self._connection_factory()
            try:
                self._run_session(conn)
                backoff = self.reconnect_min_sec
            except Exception as exc:
                if self._stop.is_set():
                    break
                if self._last_session_logged_on:
                    backoff = self.reconnect_min_sec
                self._health_status = "degraded"
                self._health_detail = (
                    f"DTC offline ({self.dtc_host}:{self.dtc_port}): {exc} — retrying in {backoff:.1f}s"
                )[:240]
                self.log(self._health_detail)
                self.send_journal_heartbeat(force=True)
                self._stop.wait(backoff)
                backoff = min(backoff * 2.0, self.reconnect_max_sec)
            finally:
                conn.close()


# =============================================================================
# CLI Entrypoint
# =============================================================================


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(
        description="Official Sierra Chart DTC Protocol trade-activity provider for Trading Journal"
    )
    parser.add_argument("--api-url", default=None, help="Trading Journal URL (default: JOURNAL_API_URL)")
    parser.add_argument("--ingest-key", default=None, help="Ingest API key (default: INGEST_API_KEY)")
    parser.add_argument(
        "--dtc-host",
        default=os.environ.get("SIERRACHART_DTC_HOST", "127.0.0.1"),
        help="Sierra Chart DTC Protocol Server host (default: 127.0.0.1)",
    )
    parser.add_argument(
        "--dtc-port",
        type=int,
        default=int(os.environ.get("SIERRACHART_DTC_PORT", "11099")),
        help="Sierra Chart DTC Protocol Server port (default: 11099)",
    )
    parser.add_argument(
        "--dtc-username",
        default=os.environ.get("SIERRACHART_DTC_USERNAME", ""),
        help="Optional DTC username (leave blank for local Sierra Chart default)",
    )
    parser.add_argument(
        "--dtc-password",
        default=os.environ.get("SIERRACHART_DTC_PASSWORD", ""),
        help="Optional DTC password (leave blank for local Sierra Chart default)",
    )
    parser.add_argument(
        "--backfill-days",
        type=int,
        default=int(os.environ.get("SIERRACHART_BACKFILL_DAYS", "7")),
        help="Days of historical order fills to backfill on connect (0 to disable, default: 7)",
    )
    parser.add_argument(
        "--accounts",
        default=os.environ.get("SIERRACHART_ACCOUNTS", ""),
        help="Optional comma-separated Sierra Chart TradeAccount allowlist (blank = all accounts)",
    )
    parser.add_argument(
        "--price-scale",
        default=os.environ.get("SIERRACHART_PRICE_SCALE", "auto"),
        help="Price divisor mode: 'auto' (default) or explicit divisor such as '1' or '100'",
    )
    parser.add_argument(
        "--price-scales",
        default=os.environ.get("SIERRACHART_PRICE_SCALES", ""),
        help="Optional per-root price divisor overrides, e.g. 'ES=100,NQ=100'",
    )
    parser.add_argument(
        "--sim-account-regex",
        default=os.environ.get("SIERRACHART_SIM_ACCOUNT_REGEX", r"^sim(?:\d+|[-_\s].*)?$"),
        help=r"Regex matching simulated account names to suffix with ' (sim)' (default: ^sim(?:\d+|[-_\s].*)?$)",
    )
    parser.add_argument(
        "--force-sim",
        action="store_true",
        default=_env_bool("SIERRACHART_FORCE_SIM", False),
        help="Tag all ingested accounts from this instance with ' (sim)'",
    )
    parser.add_argument(
        "--tls",
        action="store_true",
        default=_env_bool("SIERRACHART_DTC_TLS", False),
        help="Use TLS when connecting to the DTC server",
    )
    parser.add_argument(
        "--tls-insecure",
        action="store_true",
        default=_env_bool("SIERRACHART_DTC_TLS_INSECURE", False),
        help="Skip TLS certificate verification (for self-signed local certificates)",
    )
    parser.add_argument(
        "--skip-encoding-request",
        action="store_true",
        default=_env_bool("SIERRACHART_DTC_SKIP_ENCODING_REQUEST", False),
        help="Skip binary ENCODING_REQUEST if connecting to a pre-set JSON DTC proxy",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="Connect once, backfill historical fills + open orders, push to Journal, and exit",
    )
    args = parser.parse_args(argv)

    sim_re = re.compile(args.sim_account_regex, re.IGNORECASE) if args.sim_account_regex else None
    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    provider = SierraChartDtcProvider(
        client=client,
        dtc_host=args.dtc_host,
        dtc_port=args.dtc_port,
        username=args.dtc_username,
        password=args.dtc_password,
        use_tls=args.tls,
        tls_verify=not args.tls_insecure,
        skip_encoding_request=args.skip_encoding_request,
        backfill_days=args.backfill_days,
        price_scale_mode=args.price_scale,
        price_scales=parse_price_scales_map(args.price_scales),
        accounts_filter=parse_accounts_filter(args.accounts),
        force_sim=args.force_sim,
        sim_account_pattern=sim_re,
    )
    provider.sync_remote_config()

    if args.once:
        fills_ins, events_ins = provider.sync_once()
        provider.log(f"one-shot sync complete (+{fills_ins} fills, +{events_ins} order events)")
        return 0

    provider.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
