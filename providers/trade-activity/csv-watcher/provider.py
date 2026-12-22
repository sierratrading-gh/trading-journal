#!/usr/bin/env python3
"""Folder-watching CSV/TSV trade-activity provider for Trading Journal.

Watches a local directory (`CSV_WATCH_DIR`) for `.csv`, `.tsv`, or `.txt` execution
exports, normalizes new/updated files into `NormalizedFill` records, and pushes them to
`POST /api/ingest/fills` (`mode="backfill"` by default so historical files sync freely
while Core's `(accountId, dedupKey)` constraint prevents duplicates).
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence
from zoneinfo import ZoneInfo

_SDK_SRC = Path(__file__).resolve().parents[2] / "sdk-python" / "src"
if str(_SDK_SRC) not in sys.path:
    sys.path.insert(0, str(_SDK_SRC))

from tj_provider_sdk import JournalIngestClient, load_env_defaults  # noqa: E402

WATCH_EXTENSIONS = {".csv", ".tsv", ".txt"}
BATCH_SIZE = 2000

ACCOUNT_COLS = ("accountidentifier", "tradeaccount", "account", "acct")
SYMBOL_COLS = ("contractsymbol", "symbol", "contract", "instrument")
SIDE_COLS = ("side", "buysell", "action", "b/s")
QTY_COLS = ("filledquantity", "qty", "quantity", "fillqty", "size")
PRICE_COLS = ("fillprice", "avgfillprice", "price", "execprice")
TIME_COLS = ("exectimeutc", "datetime", "transdatetime", "timestamp", "time", "filltime")
ORDER_ID_COLS = ("orderid", "serviceorderid", "exchangeorderid", "internalorderid")
FILL_ID_COLS = ("fillid", "fillexecutionserviceid", "executionid", "execid")

X100_INDEX_ROOTS = {"ES", "MES", "NQ", "MNQ", "RTY", "M2K", "YM", "MYM"}


def _norm_header(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", h.strip().lower())


def _pick_col(header_map: Dict[str, str], candidates: Sequence[str]) -> Optional[str]:
    for c in candidates:
        if c in header_map:
            return header_map[c]
    return None


def _extract_root(symbol: str) -> str:
    cleaned = re.match(r"^[A-Z0-9]+", symbol.strip().upper())
    token = cleaned.group(0) if cleaned else symbol.strip().upper()
    m = re.match(r"^([A-Z0-9]{1,3})[FGHJKMNQUVXZ]\d{1,2}$", token)
    if m and re.search(r"[A-Z]", m.group(1)):
        return m.group(1)
    lead = re.match(r"^[A-Z]+", token)
    return lead.group(0) if lead else token


def parse_timestamp_utc(raw: str, source_tz: ZoneInfo) -> str:
    s = raw.strip()
    if not s:
        raise ValueError("empty timestamp")
    # Collapse double spaces seen in some desktop exports (e.g. "2026-03-23  11:28:46.940122")
    s = re.sub(r"\s+", " ", s)
    if s.endswith("Z"):
        dt = datetime.fromisoformat(s[:-1] + "+00:00")
    else:
        try:
            dt = datetime.fromisoformat(s)
        except ValueError:
            for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M:%S"):
                try:
                    dt = datetime.strptime(s, fmt)
                    break
                except ValueError:
                    continue
            else:
                raise ValueError(f"unrecognized timestamp format: {raw!r}")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=source_tz)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_fills_text(
    content: str,
    source_tz_name: str = "UTC",
    price_scale: str = "auto",
    default_account: str = "DEFAULT",
) -> List[Dict[str, Any]]:
    """Parse a CSV/TSV fill export string into normalized fill dicts."""
    lines = [ln for ln in content.splitlines() if ln.strip()]
    if len(lines) < 2:
        return []

    first = lines[0]
    if "\t" in first:
        delimiter = "\t"
    elif first.count(";") > first.count(","):
        delimiter = ";"
    else:
        delimiter = ","

    reader = csv.DictReader(lines, delimiter=delimiter)
    if not reader.fieldnames:
        return []

    header_map = {_norm_header(h): h for h in reader.fieldnames if h}
    acct_col = _pick_col(header_map, ACCOUNT_COLS)
    sym_col = _pick_col(header_map, SYMBOL_COLS)
    side_col = _pick_col(header_map, SIDE_COLS)
    qty_col = _pick_col(header_map, QTY_COLS)
    price_col = _pick_col(header_map, PRICE_COLS)
    time_col = _pick_col(header_map, TIME_COLS)
    order_col = _pick_col(header_map, ORDER_ID_COLS)
    fill_col = _pick_col(header_map, FILL_ID_COLS)
    activity_col = header_map.get("activitytype")
    status_col = header_map.get("orderstatus")

    if not all([sym_col, side_col, qty_col, price_col, time_col]):
        raise ValueError(
            f"missing required fill columns in header {reader.fieldnames}; "
            "need symbol, side, qty, price, and timestamp"
        )

    tz = ZoneInfo(source_tz_name)
    is_tal_export = "fillexecutionserviceid" in header_map or "activitytype" in header_map
    explicit_scale = None if price_scale == "auto" else float(price_scale)

    fills: List[Dict[str, Any]] = []
    for seq, row in enumerate(reader):
        if activity_col and (row.get(activity_col) or "").strip().lower() not in ("", "fills", "fill"):
            continue
        if status_col and not activity_col:
            st = (row.get(status_col) or "").strip().lower()
            if st and "fill" not in st:
                continue

        raw_side = (row.get(side_col or "") or "").strip().lower()
        if raw_side in ("buy", "b", "long", "bot"):
            side = "buy"
        elif raw_side in ("sell", "s", "short", "sld"):
            side = "sell"
        else:
            continue

        raw_qty = (row.get(qty_col or "") or "").strip()
        raw_price = (row.get(price_col or "") or "").strip()
        raw_sym = (row.get(sym_col or "") or "").strip()
        raw_time = (row.get(time_col or "") or "").strip()
        if not (raw_qty and raw_price and raw_sym and raw_time):
            continue

        qty = float(raw_qty)
        price = float(raw_price)
        if qty <= 0:
            continue

        if explicit_scale is not None:
            price = price / explicit_scale
        elif is_tal_export and _extract_root(raw_sym) in X100_INDEX_ROOTS and price > 50_000:
            price = price / 100.0

        acct = ((row.get(acct_col) if acct_col else None) or default_account).strip() or default_account
        exec_time_utc = parse_timestamp_utc(raw_time, tz)

        fill: Dict[str, Any] = {
            "accountIdentifier": acct,
            "contractSymbol": raw_sym,
            "side": side,
            "qty": int(qty) if qty.is_integer() else qty,
            "price": round(price, 8),
            "execTimeUtc": exec_time_utc,
            "seq": seq,
        }
        if order_col and (row.get(order_col) or "").strip():
            fill["orderId"] = (row.get(order_col) or "").strip()
        if fill_col and (row.get(fill_col) or "").strip():
            fill["fillId"] = (row.get(fill_col) or "").strip()
        fills.append(fill)

    return fills


class CsvFolderWatcher:
    """Polls a folder of CSV/TSV fill exports and pushes new/modified files to Core."""

    def __init__(
        self,
        client: JournalIngestClient,
        watch_dir: Path,
        state_file: Path,
        source_tz: str = "UTC",
        price_scale: str = "auto",
        ingest_mode: str = "backfill",
    ) -> None:
        self.client = client
        self.watch_dir = watch_dir
        self.state_file = state_file
        self.source_tz = source_tz
        self.price_scale = price_scale
        self.ingest_mode = ingest_mode
        self.state: Dict[str, Dict[str, Any]] = self._load_state()

    def _load_state(self) -> Dict[str, Dict[str, Any]]:
        if self.state_file.is_file():
            try:
                return json.loads(self.state_file.read_text(encoding="utf-8"))
            except Exception:
                return {}
        return {}

    def _save_state(self) -> None:
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            self.state_file.write_text(json.dumps(self.state, indent=2), encoding="utf-8")
        except OSError as exc:
            print(f"[csv-watcher] warning: could not save state file: {exc}", file=sys.stderr)

    def _read_incremental(self, path: Path, size: int, prev: Optional[Dict[str, Any]]) -> tuple[str, int, str]:
        """Read only newly appended bytes when a file grew; fall back to full read on new/truncated files."""
        prev_size = int(prev.get("size", -1)) if isinstance(prev, dict) else -1
        prev_offset = int(prev.get("offset", -1)) if isinstance(prev, dict) else -1
        prev_header = prev.get("header") if isinstance(prev, dict) else None

        if (
            isinstance(prev_header, str)
            and prev_header
            and 0 < prev_offset <= prev_size < size
        ):
            with path.open("rb") as fh:
                fh.seek(prev_offset)
                raw = fh.read()
            new_offset = prev_offset + len(raw)
            appended = raw.decode("utf-8", errors="replace")
            if not appended.strip():
                return "", new_offset, prev_header
            return f"{prev_header}\n{appended}", new_offset, prev_header

        raw = path.read_bytes()
        text = raw.decode("utf-8", errors="replace")
        header = ""
        for ln in text.splitlines():
            if ln.strip():
                header = ln
                break
        return text, len(raw), header

    def scan_once(self) -> int:
        if not self.watch_dir.is_dir():
            return 0

        total_inserted = 0
        changed_state = False
        # os.scandir() reads size + mtime from the directory entry on Windows without extra stat() syscalls.
        with os.scandir(self.watch_dir) as it:
            entries = sorted(
                (
                    e
                    for e in it
                    if e.is_file(follow_symlinks=False)
                    and Path(e.name).suffix.lower() in WATCH_EXTENSIONS
                ),
                key=lambda e: e.name,
            )

        for entry in entries:
            st = entry.stat(follow_symlinks=False)
            prev = self.state.get(entry.name)
            if (
                isinstance(prev, dict)
                and prev.get("size") == st.st_size
                and prev.get("mtime_ns") == st.st_mtime_ns
            ):
                continue

            path = Path(entry.path)
            content, new_offset, header = self._read_incremental(path, st.st_size, prev)
            fills = (
                parse_fills_text(content, source_tz_name=self.source_tz, price_scale=self.price_scale)
                if content.strip()
                else []
            )
            inserted = 0
            for i in range(0, len(fills), BATCH_SIZE):
                chunk = fills[i : i + BATCH_SIZE]
                res = self.client.push_fills(source="csv-watcher", fills=chunk, mode=self.ingest_mode)
                inserted += int(res.get("inserted", 0))

            if fills or inserted:
                print(
                    f"[csv-watcher] {entry.name}: parsed={len(fills)} inserted={inserted}",
                    file=sys.stderr,
                    flush=True,
                )
            self.state[entry.name] = {
                "size": st.st_size,
                "mtime_ns": st.st_mtime_ns,
                "offset": new_offset,
                "header": header,
            }
            changed_state = True
            total_inserted += inserted

        if changed_state:
            self._save_state()
        return total_inserted


def main(argv: Optional[List[str]] = None) -> int:
    load_env_defaults(__file__)
    parser = argparse.ArgumentParser(description="CSV/TSV folder-watching trade-activity provider")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument("--watch-dir", default=os.environ.get("CSV_WATCH_DIR", "./data/csv-drop"))
    parser.add_argument(
        "--state-file",
        default=os.environ.get("CSV_STATE_FILE", "./data/csv-watcher-state.json"),
    )
    parser.add_argument("--source-tz", default=None)
    parser.add_argument("--price-scale", default=None)
    parser.add_argument("--mode", default=None, choices=("live", "backfill"))
    parser.add_argument("--poll-sec", type=float, default=None)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    watch_dir = Path(args.watch_dir).resolve()
    watch_dir.mkdir(parents=True, exist_ok=True)
    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    watcher = CsvFolderWatcher(
        client=client,
        watch_dir=watch_dir,
        state_file=Path(args.state_file).resolve(),
        source_tz=args.source_tz or "UTC",
        price_scale=args.price_scale or "auto",
        ingest_mode=args.mode or "backfill",
    )
    poll_sec = args.poll_sec if args.poll_sec is not None else 5.0
    config_version: Optional[str] = None

    def _sync_remote_config() -> None:
        nonlocal poll_sec, config_version
        try:
            payload = client.get_provider_config("csv-watcher")
        except Exception as exc:
            print(f"[csv-watcher] remote config warning: {exc}", file=sys.stderr, flush=True)
            return
        ver = payload.get("version")
        if ver is not None and ver == config_version:
            return
        config_version = str(ver) if ver is not None else None
        cfg = payload.get("config") or {}
        if args.source_tz is None and isinstance(cfg.get("sourceTz"), str) and cfg["sourceTz"].strip():
            watcher.source_tz = cfg["sourceTz"].strip()
        if args.price_scale is None and isinstance(cfg.get("priceScale"), str) and cfg["priceScale"].strip():
            watcher.price_scale = cfg["priceScale"].strip()
        if args.mode is None and cfg.get("ingestMode") in ("live", "backfill"):
            watcher.ingest_mode = cfg["ingestMode"]
        if args.poll_sec is None and cfg.get("pollSec") is not None:
            try:
                poll_sec = max(0.5, float(cfg["pollSec"]))
            except (TypeError, ValueError):
                pass

    _sync_remote_config()

    if args.once:
        inserted = watcher.scan_once()
        client.heartbeat(
            provider_id="csv-watcher",
            kind="trade-activity",
            name="CSV Drop-Folder Watcher",
            status="healthy",
            status_detail=f"Watching {watch_dir.name} (+{inserted} fills)",
        )
        return 0

    stop = False

    def _on_sig(_signum: int, _frame: Any) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, _on_sig)
    signal.signal(signal.SIGTERM, _on_sig)

    print(f"[csv-watcher] watching {watch_dir} -> {client.base_url}", file=sys.stderr, flush=True)
    last_hb = 0.0
    last_activity = 0.0
    last_detail = f"Watching {watch_dir}"

    while not stop:
        now = time.monotonic()
        try:
            inserted = watcher.scan_once()
            if inserted > 0:
                last_activity = now
                last_detail = f"Ingested {inserted} new fill(s)"
            if now - last_hb >= 30.0 or inserted > 0:
                resp = client.heartbeat(
                    provider_id="csv-watcher",
                    kind="trade-activity",
                    name="CSV Drop-Folder Watcher",
                    status="healthy",
                    status_detail=last_detail,
                )
                remote_ver = resp.get("configVersion") if isinstance(resp, dict) else None
                if remote_ver and remote_ver != config_version:
                    _sync_remote_config()
                last_hb = now
        except Exception as exc:
            print(f"[csv-watcher] error: {exc}", file=sys.stderr, flush=True)
            try:
                client.heartbeat(
                    provider_id="csv-watcher",
                    kind="trade-activity",
                    name="CSV Drop-Folder Watcher",
                    status="degraded",
                    status_detail=str(exc)[:200],
                )
                last_hb = now
            except Exception:
                pass
        # Adaptive poll: stay brisk (<= 1s) for 30s after fills arrive so sibling account files
        # are picked up quickly, then relax back to the configured poll_sec when idle.
        effective_sleep = min(poll_sec, 1.0) if (now - last_activity) < 30.0 else poll_sec
        time.sleep(max(0.5, effective_sleep))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
