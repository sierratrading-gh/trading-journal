import importlib.util
import io
import json
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

ROOT = Path(__file__).resolve().parents[2]
PROVIDERS_DIR = ROOT / "providers"
SDK_SRC = PROVIDERS_DIR / "sdk-python" / "src"
if str(SDK_SRC) not in sys.path:
    sys.path.insert(0, str(SDK_SRC))

from tj_provider_sdk import (  # noqa: E402
    JournalIngestClient,
    MarketDataProviderRunner,
    can_fulfill_request,
    is_strictly_better_bars,
)


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


yahoo_mod = _load_module("yahoo_provider", PROVIDERS_DIR / "market-data" / "yahoo" / "provider.py")
db_delayed_mod = _load_module(
    "db_delayed_provider", PROVIDERS_DIR / "market-data" / "databento-delayed" / "provider.py"
)
custom_md_mod = _load_module(
    "custom_md_provider", PROVIDERS_DIR / "market-data" / "custom-example" / "provider.py"
)
csv_watcher_mod = _load_module(
    "csv_watcher_provider", PROVIDERS_DIR / "trade-activity" / "csv-watcher" / "provider.py"
)
sc_dtc_mod = _load_module(
    "sc_dtc_provider", PROVIDERS_DIR / "trade-activity" / "sierrachart-dtc" / "provider.py"
)


class _MockIngestState:
    def __init__(self, api_key: str) -> None:
        self.api_key = api_key
        self.paused = False
        self.heartbeats: List[Dict[str, Any]] = []
        self.requests: List[Dict[str, Any]] = []
        self.bars_pushed: List[Dict[str, Any]] = []
        self.fills_pushed: List[Dict[str, Any]] = []
        self.order_events_pushed: List[Dict[str, Any]] = []


@contextmanager
def _mock_urlopen(state: _MockIngestState) -> Iterator[str]:
    """In-memory `urllib.request.urlopen` interceptor exercising `JournalIngestClient` wire requests."""
    base_url = "http://127.0.0.1:3001"
    orig_urlopen = urllib.request.urlopen

    class _FakeResp:
        def __init__(self, payload: Any) -> None:
            self._buf = io.BytesIO(json.dumps(payload).encode("utf-8"))

        def read(self) -> bytes:
            return self._buf.read()

        def __enter__(self) -> "_FakeResp":
            return self

        def __exit__(self, *exc: Any) -> None:
            return None

    def fake_urlopen(req: urllib.request.Request, timeout: float = 30.0) -> _FakeResp:
        headers = {k.lower(): v for k, v in req.header_items()}
        if headers.get("x-api-key") != state.api_key:
            raise urllib.error.HTTPError(
                req.full_url, 401, "Unauthorized", None, io.BytesIO(b'{"message":"invalid api key"}')  # type: ignore[arg-type]
            )
        parsed = urllib.parse.urlsplit(req.full_url)
        method = req.get_method()
        body = json.loads(req.data.decode("utf-8")) if req.data else {}

        if method == "GET" and parsed.path == "/api/ingest/market-data/requests":
            return _FakeResp(state.requests)
        if method == "POST" and parsed.path == "/api/ingest/providers/heartbeat":
            state.heartbeats.append(body)
            return _FakeResp({**body, "online": True})
        if method == "POST" and parsed.path == "/api/ingest/bars":
            state.bars_pushed.append(body)
            rows = len(body.get("bars") or [])
            return _FakeResp(
                {
                    "accepted": True,
                    "contractSymbol": body["contractSymbol"],
                    "tradingDate": body["tradingDate"],
                    "status": body.get("status", "ready"),
                    "rowCount": rows,
                    "resolution": body.get("resolution", "1s"),
                    "provisional": body.get("provisional", False),
                }
            )
        if method == "POST" and parsed.path == "/api/ingest/fills":
            if state.paused and body.get("mode", "live") == "live":
                return _FakeResp(
                    {
                        "received": len(body["fills"]),
                        "inserted": 0,
                        "duplicatesSkipped": 0,
                        "skipped": 0,
                        "staleSkipped": 0,
                        "paused": True,
                    }
                )
            state.fills_pushed.append(body)
            return _FakeResp({"received": len(body["fills"]), "inserted": len(body["fills"])})
        if method == "POST" and parsed.path == "/api/ingest/order-events":
            if state.paused:
                return _FakeResp(
                    {
                        "received": len(body["events"]),
                        "inserted": 0,
                        "duplicatesSkipped": 0,
                        "paused": True,
                    }
                )
            state.order_events_pushed.append(body)
            return _FakeResp({"received": len(body["events"]), "inserted": len(body["events"])})

        raise urllib.error.HTTPError(req.full_url, 404, "Not Found", None, io.BytesIO(b"{}"))  # type: ignore[arg-type]

    urllib.request.urlopen = fake_urlopen  # type: ignore[assignment]
    try:
        yield base_url
    finally:
        urllib.request.urlopen = orig_urlopen  # type: ignore[assignment]


class ProviderSdkAndAdaptersTest(unittest.TestCase):
    API_KEY = "test-secret-key-1234567890abcdef"

    def test_precedence_and_upgrade_guard(self) -> None:
        self.assertFalse(is_strictly_better_bars("1m", True, "1m", True))
        self.assertTrue(is_strictly_better_bars("1m", True, "1s", True))
        self.assertTrue(is_strictly_better_bars("1m", True, "1s", False))

        upgrade_req = {
            "isToday": False,
            "reason": "upgrade",
            "currentResolution": "1m",
            "currentProvisional": True,
        }
        # Yahoo (1m, provisional=True) must NOT re-claim its own settled provisional bars
        self.assertFalse(can_fulfill_request(upgrade_req, "1m", True, supports_same_day=True))
        # Databento Historical (1s, provisional=False) MUST claim and upgrade them
        self.assertTrue(can_fulfill_request(upgrade_req, "1s", False, supports_same_day=False))

    def test_yahoo_provider_maps_micros_and_pushes_bars(self) -> None:
        now = datetime.now(timezone.utc)
        win_start = (now - timedelta(hours=4)).replace(microsecond=0)
        win_end = (now + timedelta(hours=2)).replace(microsecond=0)
        bar_ts = int((now - timedelta(hours=1)).timestamp())

        fake_yahoo_json = {
            "chart": {
                "result": [
                    {
                        "timestamp": [bar_ts, bar_ts + 60],
                        "indicators": {
                            "quote": [
                                {
                                    "open": [20100.25, 20102.0],
                                    "high": [20105.0, 20104.5],
                                    "low": [20099.0, 20101.0],
                                    "close": [20102.0, 20103.75],
                                    "volume": [450, 380],
                                }
                            ]
                        },
                    }
                ],
                "error": None,
            }
        }

        state = _MockIngestState(self.API_KEY)
        state.requests.append(
            {
                "id": "req_1",
                "contractSymbol": "MNQU26",
                "symbolRoot": "MNQ",
                "decoded": {"root": "MNQ", "monthCode": "U", "month": 9, "year": 2026},
                "tradingDate": now.strftime("%Y-%m-%d"),
                "windowStartUtc": win_start.isoformat().replace("+00:00", "Z"),
                "windowEndUtc": win_end.isoformat().replace("+00:00", "Z"),
                "isToday": True,
                "reason": "missing",
                "currentResolution": None,
                "currentProvisional": False,
            }
        )
        with _mock_urlopen(state) as url:
            client = JournalIngestClient(api_url=url, api_key=self.API_KEY)
            fetcher = yahoo_mod.YahooOneMinuteFetcher(http_get_json=lambda _u: fake_yahoo_json)
            self.assertEqual(fetcher.resolve_ticker(state.requests[0]), "NQ=F")

            runner = MarketDataProviderRunner(
                client=client,
                provider_id="yahoo",
                name="Yahoo Finance (1m provisional)",
                resolutions=["1m"],
                same_day=True,
                default_provisional=True,
                fetch_handler=fetcher.fetch,
            )
            runner.send_heartbeat()
            count = runner.drain_once()
            self.assertEqual(count, 1)
            self.assertEqual(len(state.heartbeats), 1)
            self.assertEqual(len(state.bars_pushed), 1)
            pushed = state.bars_pushed[0]
            self.assertEqual(pushed["resolution"], "1m")
            self.assertTrue(pushed["provisional"])
            self.assertEqual(pushed["dataset"], "NQ=F")
            self.assertEqual(len(pushed["bars"]), 2)

    def test_yahoo_provider_symbol_overrides_update_tickers(self) -> None:
        fetcher = yahoo_mod.YahooOneMinuteFetcher()
        req = {"contractSymbol": "MNQU26", "symbolRoot": "MNQ"}
        self.assertEqual(fetcher.resolve_ticker(req), "NQ=F")

        # Live config updates must update `self.tickers` (not a dead attribute)
        fetcher.set_symbol_overrides({"mnq": "QQQ", "FOO": "BAR=F"})
        self.assertEqual(fetcher.resolve_ticker(req), "QQQ")
        self.assertEqual(fetcher.resolve_ticker({"contractSymbol": "FOOU26", "symbolRoot": "FOO"}), "BAR=F")

        # Clearing overrides restores default ticker mapping
        fetcher.set_symbol_overrides(None)
        self.assertEqual(fetcher.resolve_ticker(req), "NQ=F")

    def test_databento_delayed_respects_watermark_skip(self) -> None:
        class StubMeta:
            @staticmethod
            def get_dataset_range(dataset: str):
                return {"end": "2026-06-10T10:00:00Z"}

        class StubClient:
            metadata = StubMeta()

        fetcher = db_delayed_mod.DatabentoDelayedFetcher(
            api_key="db-stub-key",
            historical_client=StubClient(),
        )
        # Window starts AFTER watermark -> cleanly skipped without querying timeseries
        outcome = fetcher.fetch(
            {
                "contractSymbol": "ESM26",
                "decoded": {"root": "ES", "monthCode": "M", "month": 6, "year": 2026},
                "windowStartUtc": "2026-06-10T12:00:00Z",
                "windowEndUtc": "2026-06-10T21:05:00Z",
                "isToday": True,
                "reason": "missing",
            }
        )
        self.assertEqual(outcome.status, "skip")
        self.assertEqual(
            db_delayed_mod.symbol_candidates(
                {"contractSymbol": "ESM26", "decoded": {"root": "ES", "monthCode": "M", "month": 6, "year": 2026}}
            ),
            ["ESM6", "ESM26"],
        )

    def test_databento_records_to_bars_with_pandas(self) -> None:
        try:
            import pandas as pd
        except ImportError:
            self.skipTest("pandas not installed in stdlib-only environment")

        class StubStore:
            def to_df(self, price_type: str = "float"):
                idx = pd.to_datetime(["2026-06-10T13:30:00Z", "2026-06-10T13:30:01Z"], utc=True)
                return pd.DataFrame(
                    {
                        "open": [6000.25, 6000.50],
                        "high": [6001.00, 6001.25],
                        "low": [6000.00, 6000.25],
                        "close": [6000.50, 6001.00],
                        "volume": [12, 18],
                    },
                    index=idx,
                )

        start_epoch = int(datetime(2026, 6, 10, 13, 30, 0, tzinfo=timezone.utc).timestamp())
        end_epoch = start_epoch + 10
        bars = db_delayed_mod.records_to_bars(StubStore(), start_epoch, end_epoch)
        self.assertEqual(len(bars), 2)
        self.assertEqual(bars[0]["ts"], start_epoch)
        self.assertAlmostEqual(bars[0]["close"], 6000.50)
        self.assertEqual(bars[1]["volume"], 18)

    def test_custom_csv_bars_and_csv_trade_watcher_end_to_end(self) -> None:
        sample_tal = (ROOT / "apps" / "api" / "sample-data" / "sierra-sample.txt").read_text(encoding="utf-8")
        parsed_sample = csv_watcher_mod.parse_fills_text(sample_tal)
        self.assertEqual(len(parsed_sample), 5)
        self.assertEqual(parsed_sample[0]["accountIdentifier"], "APEX-3333-5")
        self.assertEqual(parsed_sample[0]["contractSymbol"], "MESM6.CME")
        self.assertAlmostEqual(parsed_sample[0]["price"], 6667.75)

        state = _MockIngestState(self.API_KEY)
        with _mock_urlopen(state) as url:
            client = JournalIngestClient(api_url=url, api_key=self.API_KEY)

            with tempfile.TemporaryDirectory() as tmp:
                tmp_path = Path(tmp)
                drop_dir = tmp_path / "drop"
                drop_dir.mkdir()
                (drop_dir / "sample.txt").write_text(sample_tal, encoding="utf-8")

                watcher = csv_watcher_mod.CsvFolderWatcher(
                    client=client,
                    watch_dir=drop_dir,
                    state_file=tmp_path / "state.json",
                )
                self.assertEqual(watcher.scan_once(), 5)
                # Second scan skips unchanged file
                self.assertEqual(watcher.scan_once(), 0)
                self.assertEqual(len(state.fills_pushed), 1)
                self.assertEqual(state.fills_pushed[0]["mode"], "backfill")

                # Custom CSV bars provider
                bars_dir = tmp_path / "bars" / "MESM26"
                bars_dir.mkdir(parents=True)
                (bars_dir / "2026-03-23.csv").write_text(
                    "ts,open,high,low,close,volume\n1774265326,6667.50,6668.75,6664.00,6668.50,120\n",
                    encoding="utf-8",
                )
                state.requests.append(
                    {
                        "id": "req_csv",
                        "contractSymbol": "MESM26",
                        "symbolRoot": "MES",
                        "decoded": None,
                        "tradingDate": "2026-03-23",
                        "windowStartUtc": "2026-03-22T21:55:00Z",
                        "windowEndUtc": "2026-03-23T21:05:00Z",
                        "isToday": False,
                        "reason": "missing",
                        "currentResolution": None,
                        "currentProvisional": False,
                    }
                )
                custom_fetcher = custom_md_mod.LocalCsvBarsFetcher(tmp_path / "bars")
                runner = MarketDataProviderRunner(
                    client=client,
                    provider_id="custom-market-data",
                    name="Custom CSV Bars",
                    resolutions=["1s"],
                    same_day=True,
                    default_provisional=False,
                    fetch_handler=custom_fetcher.fetch,
                )
                self.assertEqual(runner.drain_once(), 1)
                self.assertEqual(state.bars_pushed[0]["bars"][0]["close"], 6668.50)


class _MockDtcServer:
    """Loopback TCP server speaking binary DTC `ENCODING_REQUEST` + `\\0`-framed JSON."""

    def __init__(self, handler) -> None:
        self._handler = handler
        self._srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(("127.0.0.1", 0))
        self._srv.listen(4)
        self.port = self._srv.getsockname()[1]
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._accept_loop, daemon=True)
        self.errors: List[Exception] = []

    def start(self) -> "_MockDtcServer":
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        try:
            self._srv.close()
        except OSError:
            pass
        self._thread.join(timeout=3.0)

    def __enter__(self) -> "_MockDtcServer":
        return self.start()

    def __exit__(self, *exc: Any) -> None:
        self.stop()

    def _accept_loop(self) -> None:
        self._srv.settimeout(0.25)
        while not self._stop.is_set():
            try:
                conn, _addr = self._srv.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                self._handler(conn, self._stop)
            except Exception as exc:
                self.errors.append(exc)
            finally:
                try:
                    conn.close()
                except OSError:
                    pass


def _dtc_negotiate_server_json(conn: socket.socket) -> bytearray:
    """Verify incoming 16-byte binary `s_EncodingRequest` and reply with `s_EncodingResponse`."""
    conn.settimeout(5.0)
    buf = bytearray()
    while len(buf) < 16:
        chunk = conn.recv(1024)
        if not chunk:
            raise RuntimeError("client closed before ENCODING_REQUEST completed")
        buf.extend(chunk)
    size, mtype, version, encoding, proto = struct.unpack_from("<HHii4s", buf, 0)
    assert size == 16 and mtype == 6, f"unexpected header: size={size} type={mtype}"
    assert version == 8 and encoding == 2 and proto == b"DTC\x00"
    del buf[:16]
    conn.sendall(struct.pack("<HHii4s", 16, 7, 8, 2, b"DTC\x00"))
    return buf


def _dtc_recv_json(conn: socket.socket, rx_buf: bytearray, timeout: float = 5.0) -> Dict[str, Any]:
    conn.settimeout(timeout)
    while True:
        idx = rx_buf.find(b"\x00")
        if idx != -1:
            raw = bytes(rx_buf[:idx]).decode("utf-8")
            del rx_buf[: idx + 1]
            if raw.strip():
                return json.loads(raw)
            continue
        chunk = conn.recv(4096)
        if not chunk:
            raise EOFError("client closed DTC connection")
        rx_buf.extend(chunk)


def _dtc_send_json(conn: socket.socket, payload: Dict[str, Any]) -> None:
    conn.sendall(json.dumps(payload, separators=(",", ":")).encode("utf-8") + b"\x00")


class SierraChartDtcProviderTest(unittest.TestCase):
    API_KEY = "test-secret-key-1234567890abcdef"

    def test_symbols_sim_accounts_timestamps_and_price_scaling(self) -> None:
        # [Sim] and [M] chart replay prefixes stripped and flagged as sim
        sym, had_sim = sc_dtc_mod.clean_contract_symbol("[Sim]MESZ26-CME")
        self.assertEqual(sym, "MESZ26-CME")
        self.assertTrue(had_sim)
        self.assertEqual(sc_dtc_mod.extract_symbol_root("[Sim]MNQU6.CME"), "MNQ")

        # Account formatting: Sim* accounts, InfoText simulation fills, and idempotency
        self.assertEqual(sc_dtc_mod.format_account_identifier("Sim1"), "Sim1 (sim)")
        self.assertEqual(sc_dtc_mod.format_account_identifier("SIM-2"), "SIM-2 (sim)")
        self.assertEqual(sc_dtc_mod.format_account_identifier("Sim1 (sim)"), "Sim1 (sim)")
        self.assertEqual(sc_dtc_mod.format_account_identifier("APEX-12345"), "APEX-12345")
        self.assertEqual(
            sc_dtc_mod.format_account_identifier(
                "APEX-12345", info_text="Trade simulation fill (Sim)"
            ),
            "APEX-12345 (sim)",
        )
        self.assertEqual(
            sc_dtc_mod.format_account_identifier("APEX-12345", had_sim_symbol_prefix=True),
            "APEX-12345 (sim)",
        )

        # Timestamps across s, float s, ms, µs, ISO, and DBL_MAX/0 sentinels
        self.assertEqual(sc_dtc_mod.parse_dtc_timestamp_utc(1773955200), "2026-03-19T21:20:00.000Z")
        self.assertEqual(
            sc_dtc_mod.parse_dtc_timestamp_utc(1773955200.442), "2026-03-19T21:20:00.442Z"
        )
        self.assertEqual(
            sc_dtc_mod.parse_dtc_timestamp_utc(1773955200442), "2026-03-19T21:20:00.442Z"
        )
        self.assertEqual(
            sc_dtc_mod.parse_dtc_timestamp_utc(1773955200442900), "2026-03-19T21:20:00.442Z"
        )
        self.assertIsNone(sc_dtc_mod.parse_dtc_timestamp_utc(0))
        self.assertIsNone(sc_dtc_mod.parse_dtc_timestamp_utc(1.7976931348623157e308))

        # Price scaling & DBL_MAX/FLT_MAX filtering
        self.assertIsNone(sc_dtc_mod.clean_dtc_price(1.7976931348623157e308, "MESZ26"))
        self.assertIsNone(sc_dtc_mod.clean_dtc_price(3.402823466e38, "MESZ26"))
        self.assertIsNone(sc_dtc_mod.clean_dtc_price(0.0, "MESZ26"))
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(600025.0, "MESZ26-CME"), 6000.25)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(6000.25, "MESZ26-CME"), 6000.25)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(4412500.0, "YMZ26-CBOT"), 44125.0)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(44125.0, "YMZ26-CBOT"), 44125.0)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(2950.4, "GCZ26"), 2950.4)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(36710.0, "MGCG7.COMEX"), 3671.0)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(42764.0, "GCZ5.COMEX"), 4276.4)
        self.assertAlmostEqual(sc_dtc_mod.clean_dtc_price(3671.0, "MGCG7.COMEX"), 3671.0)
        self.assertAlmostEqual(
            sc_dtc_mod.clean_dtc_price(29504.0, "GCZ26", price_scales={"GC": 10.0}),
            2950.4,
        )

    def test_partial_fills_duplicate_echoes_and_bracket_stop_events(self) -> None:
        norm = sc_dtc_mod.DtcMessageNormalizer()

        # Client-held attached bracket stop (`ORDER_STATUS_PENDING_CHILD = 3`)
        fill_0, ev_stop = norm.normalize_order_update(
            {
                "Type": 301,
                "OrderUpdateReason": 2,  # NEW_ORDER_ACCEPTED
                "OrderStatus": 3,  # ORDER_STATUS_PENDING_CHILD -> 'held'
                "ServerOrderID": "1002",
                "ParentServerOrderID": "1001",
                "ClientOrderID": "55.2",
                "Symbol": "MNQZ26-CME",
                "TradeAccount": "APEX-777",
                "BuySell": 2,  # SELL
                "OrderType": 3,  # Stop
                "OrderQuantity": 2,
                "Price1": 2105025,  # x100 scaled -> 21050.25
                "Price2": 1.7976931348623157e308,  # DBL_MAX unset -> omitted
                "LatestTransactionDateTime": 1773955200.125,
                "FreeFormText": "SimpleBracket.twconfig",
            }
        )
        self.assertIsNone(fill_0)
        assert ev_stop is not None
        self.assertEqual(ev_stop["status"], "held")
        self.assertEqual(ev_stop["serviceOrderId"], "1002")
        self.assertEqual(ev_stop["linkedServiceOrderId"], "1001")
        self.assertEqual(ev_stop["orderType"], "Stop")
        self.assertEqual(ev_stop["side"], "sell")
        self.assertEqual(ev_stop["qty"], 2)
        self.assertAlmostEqual(ev_stop["price"], 21050.25)
        self.assertNotIn("price2", ev_stop)
        self.assertEqual(ev_stop["note"], "SimpleBracket.twconfig")

        # Two rapid partial fills where Sierra Chart already stamped FilledQuantity=2 on both,
        # distinguished by LastFillExecutionID ("1001.1" and "1001.2").
        f1, _ = norm.normalize_order_update(
            {
                "Type": 301,
                "OrderUpdateReason": 5,  # ORDER_FILLED_PARTIALLY
                "OrderStatus": 10,
                "ServerOrderID": "1001",
                "Symbol": "MNQZ26-CME",
                "TradeAccount": "APEX-777",
                "BuySell": 1,
                "OrderType": 2,
                "OrderQuantity": 2,
                "FilledQuantity": 2,
                "LastFillQuantity": 1,
                "LastFillPrice": 2106050,
                "LastFillExecutionID": "1001.1",
                "LastFillDateTime": 1773955201.100,
            }
        )
        f2, _ = norm.normalize_order_update(
            {
                "Type": 301,
                "OrderUpdateReason": 4,  # ORDER_FILLED
                "OrderStatus": 7,
                "ServerOrderID": "1001",
                "Symbol": "MNQZ26-CME",
                "TradeAccount": "APEX-777",
                "BuySell": 1,
                "OrderType": 2,
                "OrderQuantity": 2,
                "FilledQuantity": 2,
                "LastFillQuantity": 1,
                "LastFillPrice": 2106075,
                "LastFillExecutionID": "1001.2",
                "LastFillDateTime": 1773955201.105,
            }
        )
        # Duplicate Rithmic `(Filled)` echo carrying the same LastFillExecutionID / cumulative qty
        f_dup, ev_dup = norm.normalize_order_update(
            {
                "Type": 301,
                "OrderUpdateReason": 4,
                "OrderStatus": 7,
                "ServerOrderID": "1001",
                "Symbol": "MNQZ26-CME",
                "TradeAccount": "APEX-777",
                "BuySell": 1,
                "OrderType": 2,
                "OrderQuantity": 2,
                "FilledQuantity": 2,
                "LastFillQuantity": 1,
                "LastFillPrice": 2106075,
                "LastFillExecutionID": "1001.2",
                "LastFillDateTime": 1773955201.200,
            }
        )
        assert f1 is not None and f2 is not None
        self.assertEqual(f1["qty"], 1)
        self.assertAlmostEqual(f1["price"], 21060.50)
        self.assertEqual(sc_dtc_mod.build_fill_dedup_key(f1), "oid:1001:1001.1")
        self.assertEqual(f2["qty"], 1)
        self.assertAlmostEqual(f2["price"], 21060.75)
        self.assertEqual(sc_dtc_mod.build_fill_dedup_key(f2), "oid:1001:1001.2")
        self.assertIsNone(f_dup)
        self.assertIsNotNone(ev_dup)

    def test_one_shot_sync_over_tcp_with_chunked_frames(self) -> None:
        def server_handler(conn: socket.socket, _stop: threading.Event) -> None:
            rx = _dtc_negotiate_server_json(conn)

            logon = _dtc_recv_json(conn, rx)
            self.assertEqual(logon["Type"], 1)
            _dtc_send_json(
                conn,
                {
                    "Type": 2,
                    "ProtocolVersion": 8,
                    "Result": 1,
                    "TradingIsSupported": 1,
                    "ServerName": "Sierra Chart Mock DTC",
                },
            )

            acct_req = _dtc_recv_json(conn, rx)
            self.assertEqual(acct_req["Type"], 400)
            # Send two `\0`-terminated JSON frames coalesced + split across two TCP writes
            frame1 = json.dumps(
                {
                    "Type": 401,
                    "RequestID": acct_req["RequestID"],
                    "TotalNumberMessages": 2,
                    "MessageNumber": 1,
                    "TradeAccount": "Sim1",
                }
            ).encode("utf-8") + b"\x00"
            frame2 = json.dumps(
                {
                    "Type": 401,
                    "RequestID": acct_req["RequestID"],
                    "TotalNumberMessages": 2,
                    "MessageNumber": 2,
                    "TradeAccount": "APEX-555",
                }
            ).encode("utf-8") + b"\x00"
            combined = frame1 + frame2
            conn.sendall(combined[:25])
            time.sleep(0.01)
            conn.sendall(combined[25:])

            # Historical fill requests for Sim1 and APEX-555
            for _ in range(2):
                hreq = _dtc_recv_json(conn, rx)
                self.assertEqual(hreq["Type"], 303)
                self.assertEqual(hreq["NumberOfDays"], 5)
                if hreq.get("TradeAccount") == "Sim1":
                    _dtc_send_json(
                        conn,
                        {
                            "Type": 304,
                            "RequestID": hreq["RequestID"],
                            "TotalNumberMessages": 1,
                            "MessageNumber": 1,
                            "NoOrderFills": 0,
                            "TradeAccount": "Sim1",
                            "Symbol": "[Sim]MESZ26-CME",
                            "BuySell": 1,
                            "Quantity": 2,
                            "Price": 6012.50,
                            "DateTime": 1773955200,
                            "ServerOrderID": "205411",
                            "UniqueExecutionID": "205411.1",
                            "InfoText": "Trade simulation fill",
                        },
                    )
                else:
                    _dtc_send_json(
                        conn,
                        {
                            "Type": 304,
                            "RequestID": hreq["RequestID"],
                            "NoOrderFills": 1,
                        },
                    )

            # Open orders request
            oreq = _dtc_recv_json(conn, rx)
            self.assertEqual(oreq["Type"], 300)
            _dtc_send_json(
                conn,
                {
                    "Type": 301,
                    "RequestID": oreq["RequestID"],
                    "TotalNumberMessages": 1,
                    "MessageNumber": 1,
                    "NoOrders": 0,
                    "OrderUpdateReason": 1,  # OPEN_ORDERS_REQUEST_RESPONSE
                    "OrderStatus": 4,  # OPEN
                    "ServerOrderID": "3001",
                    "ParentServerOrderID": "205411",
                    "TradeAccount": "Sim1",
                    "Symbol": "MESZ26-CME",
                    "BuySell": 2,
                    "OrderType": 3,  # Stop
                    "OrderQuantity": 2,
                    "Price1": 6008.50,
                    "Price2": 1.7976931348623157e308,
                    "LatestTransactionDateTime": 1773955202,
                },
            )

        state = _MockIngestState(self.API_KEY)
        with _MockDtcServer(server_handler) as srv, _mock_urlopen(state) as api_url:
            rc = sc_dtc_mod.main(
                [
                    "--api-url",
                    api_url,
                    "--ingest-key",
                    self.API_KEY,
                    "--dtc-host",
                    "127.0.0.1",
                    "--dtc-port",
                    str(srv.port),
                    "--backfill-days",
                    "5",
                    "--once",
                ]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(srv.errors, [])

        self.assertEqual(len(state.fills_pushed), 1)
        backfill_batch = state.fills_pushed[0]
        self.assertEqual(backfill_batch["mode"], "backfill")
        self.assertEqual(len(backfill_batch["fills"]), 1)
        bf_fill = backfill_batch["fills"][0]
        self.assertEqual(bf_fill["accountIdentifier"], "Sim1 (sim)")
        self.assertEqual(bf_fill["contractSymbol"], "MESZ26-CME")
        self.assertEqual(bf_fill["orderId"], "205411")
        self.assertEqual(bf_fill["fillId"], "205411.1")
        self.assertAlmostEqual(bf_fill["price"], 6012.50)

        self.assertEqual(len(state.order_events_pushed), 1)
        ev = state.order_events_pushed[0]["events"][0]
        self.assertEqual(ev["accountIdentifier"], "Sim1 (sim)")
        self.assertEqual(ev["serviceOrderId"], "3001")
        self.assertEqual(ev["linkedServiceOrderId"], "205411")
        self.assertEqual(ev["orderType"], "Stop")
        self.assertEqual(ev["status"], "accepted")
        self.assertAlmostEqual(ev["price"], 6008.50)

        self.assertGreaterEqual(len(state.heartbeats), 1)
        self.assertEqual(state.heartbeats[-1]["id"], "sierrachart-dtc")
        self.assertEqual(state.heartbeats[-1]["kind"], "trade-activity")
        self.assertEqual(state.heartbeats[-1]["status"], "healthy")

    def test_live_streaming_buffers_while_paused_and_flushes_on_resume(self) -> None:
        live_pushed_gate = threading.Event()
        unpause_gate = threading.Event()

        def server_handler(conn: socket.socket, stop_ev: threading.Event) -> None:
            rx = _dtc_negotiate_server_json(conn)
            _dtc_recv_json(conn, rx)  # LOGON_REQUEST
            _dtc_send_json(conn, {"Type": 2, "Result": 1, "TradingIsSupported": 1})

            acct_req = _dtc_recv_json(conn, rx)  # TRADE_ACCOUNTS_REQUEST
            _dtc_send_json(
                conn,
                {
                    "Type": 401,
                    "RequestID": acct_req["RequestID"],
                    "TotalNumberMessages": 1,
                    "MessageNumber": 1,
                    "TradeAccount": "APEX-900",
                },
            )
            oreq = _dtc_recv_json(conn, rx)  # OPEN_ORDERS_REQUEST (backfill_days=0)
            _dtc_send_json(conn, {"Type": 301, "RequestID": oreq["RequestID"], "NoOrders": 1})

            # Stream a live entry fill while Core has live ingestion PAUSED
            _dtc_send_json(
                conn,
                {
                    "Type": 301,
                    "OrderUpdateReason": 4,  # ORDER_FILLED
                    "OrderStatus": 7,
                    "ServerOrderID": "8001",
                    "TradeAccount": "APEX-900",
                    "Symbol": "ESZ26-CME",
                    "BuySell": 1,
                    "OrderType": 1,
                    "OrderQuantity": 1,
                    "FilledQuantity": 1,
                    "LastFillQuantity": 1,
                    "LastFillPrice": 6050.25,
                    "LastFillExecutionID": "8001.1",
                    "LastFillDateTime": 1773955300,
                },
            )
            live_pushed_gate.set()

            # Wait until test unpauses Core, then send a closing fill to trigger immediate flush
            unpause_gate.wait(timeout=5.0)
            _dtc_send_json(
                conn,
                {
                    "Type": 301,
                    "OrderUpdateReason": 4,
                    "OrderStatus": 7,
                    "ServerOrderID": "8002",
                    "TradeAccount": "APEX-900",
                    "Symbol": "ESZ26-CME",
                    "BuySell": 2,
                    "OrderType": 2,
                    "OrderQuantity": 1,
                    "FilledQuantity": 1,
                    "LastFillQuantity": 1,
                    "LastFillPrice": 6052.50,
                    "LastFillExecutionID": "8002.1",
                    "LastFillDateTime": 1773955315,
                },
            )
            stop_ev.wait(timeout=3.0)

        state = _MockIngestState(self.API_KEY)
        state.paused = True

        with _MockDtcServer(server_handler) as srv, _mock_urlopen(state) as api_url:
            client = JournalIngestClient(api_url=api_url, api_key=self.API_KEY)
            provider = sc_dtc_mod.SierraChartDtcProvider(
                client=client,
                dtc_host="127.0.0.1",
                dtc_port=srv.port,
                backfill_days=0,
                dtc_heartbeat_sec=10,
                journal_heartbeat_sec=5.0,
            )
            t = threading.Thread(target=provider.run_forever, daemon=True)
            t.start()
            try:
                self.assertTrue(live_pushed_gate.wait(timeout=5.0))
                # Give provider loop a moment to attempt the paused flush
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline and "Paused" not in (provider._health_detail or ""):
                    time.sleep(0.05)

                # Nothing lost and nothing written to Core while paused!
                self.assertEqual(len(state.fills_pushed), 0)
                self.assertEqual(len(state.order_events_pushed), 0)
                self.assertIn("Paused", provider._health_detail)

                # Unpause Core and release second fill
                state.paused = False
                unpause_gate.set()

                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline and provider.total_fills_inserted < 2:
                    time.sleep(0.05)

                all_fills = [f for batch in state.fills_pushed for f in batch["fills"]]
                all_events = [e for batch in state.order_events_pushed for e in batch["events"]]
                self.assertEqual(len(all_fills), 2)
                self.assertEqual([f["orderId"] for f in all_fills], ["8001", "8002"])
                self.assertEqual(len(all_events), 2)
                self.assertEqual(srv.errors, [])
            finally:
                provider._stop.set()
                t.join(timeout=3.0)

    def test_auto_reconnect_and_cross_session_deduplication(self) -> None:
        session_count = 0
        reconnected_done = threading.Event()

        def server_handler(conn: socket.socket, stop_ev: threading.Event) -> None:
            nonlocal session_count
            session_count += 1
            cur_session = session_count

            rx = _dtc_negotiate_server_json(conn)
            _dtc_recv_json(conn, rx)
            _dtc_send_json(conn, {"Type": 2, "Result": 1, "TradingIsSupported": 1})

            acct_req = _dtc_recv_json(conn, rx)
            _dtc_send_json(
                conn,
                {
                    "Type": 401,
                    "RequestID": acct_req["RequestID"],
                    "TotalNumberMessages": 1,
                    "MessageNumber": 1,
                    "TradeAccount": "APEX-321",
                },
            )

            hreq = _dtc_recv_json(conn, rx)
            if cur_session == 1:
                # Session 1: backfill 5000.1, stream live 5001.1, then drop connection!
                _dtc_send_json(
                    conn,
                    {
                        "Type": 304,
                        "RequestID": hreq["RequestID"],
                        "TotalNumberMessages": 1,
                        "MessageNumber": 1,
                        "TradeAccount": "APEX-321",
                        "Symbol": "MESZ26-CME",
                        "BuySell": 1,
                        "Quantity": 1,
                        "Price": 6000.0,
                        "DateTime": 1773955100,
                        "ServerOrderID": "5000",
                        "UniqueExecutionID": "5000.1",
                    },
                )
                oreq = _dtc_recv_json(conn, rx)
                _dtc_send_json(conn, {"Type": 301, "RequestID": oreq["RequestID"], "NoOrders": 1})
                _dtc_send_json(
                    conn,
                    {
                        "Type": 301,
                        "OrderUpdateReason": 4,
                        "OrderStatus": 7,
                        "ServerOrderID": "5001",
                        "TradeAccount": "APEX-321",
                        "Symbol": "MESZ26-CME",
                        "BuySell": 2,
                        "OrderType": 1,
                        "OrderQuantity": 1,
                        "FilledQuantity": 1,
                        "LastFillQuantity": 1,
                        "LastFillPrice": 6002.0,
                        "LastFillExecutionID": "5001.1",
                        "LastFillDateTime": 1773955120,
                    },
                )
                time.sleep(0.15)
                return  # Abruptly close Session 1 socket to trigger reconnect!

            # Session 2: historical backfill returns 5000.1 & 5001.1 (already ingested!) + 5002.1 (missed during outage)
            fills_s2 = [
                ("5000", "5000.1", 1, 6000.0, 1773955100),
                ("5001", "5001.1", 2, 6002.0, 1773955120),
                ("5002", "5002.1", 1, 6001.5, 1773955140),
            ]
            for idx, (oid, fid, bs, prc, dt_s) in enumerate(fills_s2, start=1):
                _dtc_send_json(
                    conn,
                    {
                        "Type": 304,
                        "RequestID": hreq["RequestID"],
                        "TotalNumberMessages": len(fills_s2),
                        "MessageNumber": idx,
                        "TradeAccount": "APEX-321",
                        "Symbol": "MESZ26-CME",
                        "BuySell": bs,
                        "Quantity": 1,
                        "Price": prc,
                        "DateTime": dt_s,
                        "ServerOrderID": oid,
                        "UniqueExecutionID": fid,
                    },
                )
            oreq = _dtc_recv_json(conn, rx)
            _dtc_send_json(conn, {"Type": 301, "RequestID": oreq["RequestID"], "NoOrders": 1})
            reconnected_done.set()
            stop_ev.wait(timeout=3.0)

        state = _MockIngestState(self.API_KEY)
        with _MockDtcServer(server_handler) as srv, _mock_urlopen(state) as api_url:
            client = JournalIngestClient(api_url=api_url, api_key=self.API_KEY)
            provider = sc_dtc_mod.SierraChartDtcProvider(
                client=client,
                dtc_host="127.0.0.1",
                dtc_port=srv.port,
                backfill_days=7,
                reconnect_min_sec=0.05,
                reconnect_max_sec=0.2,
            )
            t = threading.Thread(target=provider.run_forever, daemon=True)
            t.start()
            try:
                self.assertTrue(reconnected_done.wait(timeout=5.0))
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline and (
                    provider.total_fills_inserted < 3 or provider._health_status != "healthy"
                ):
                    time.sleep(0.05)

                all_fills = [f for batch in state.fills_pushed for f in batch["fills"]]
                # 5000.1 and 5001.1 were NOT re-pushed on reconnect; only 5002.1 was backfilled!
                self.assertEqual([f["fillId"] for f in all_fills], ["5000.1", "5001.1", "5002.1"])
                self.assertEqual(srv.errors, [])
                self.assertEqual(provider._health_status, "healthy")
                self.assertTrue(any(hb["status"] == "degraded" for hb in state.heartbeats))
            finally:
                provider._stop.set()
                t.join(timeout=3.0)


class RemoteConfigAndKeyFileTests(unittest.TestCase):
    API_KEY = "test-remote-config-key-0123456789abcdef"

    def test_client_reads_ingest_api_key_file_fallback(self) -> None:
        import os

        with tempfile.TemporaryDirectory() as tmp:
            key_path = Path(tmp) / "ingest.key"
            key_path.write_text(f"{self.API_KEY}\n", encoding="utf-8")
            old_key = os.environ.pop("INGEST_API_KEY", None)
            old_file = os.environ.get("INGEST_API_KEY_FILE")
            os.environ["INGEST_API_KEY_FILE"] = str(key_path)
            try:
                client = JournalIngestClient(api_url="http://127.0.0.1:3001")
                self.assertEqual(client.api_key, self.API_KEY)
            finally:
                if old_key is not None:
                    os.environ["INGEST_API_KEY"] = old_key
                if old_file is None:
                    os.environ.pop("INGEST_API_KEY_FILE", None)
                else:
                    os.environ["INGEST_API_KEY_FILE"] = old_file

    def test_dtc_apply_remote_config_preserves_default_host_and_flags_reconnect(self) -> None:
        client = JournalIngestClient(api_url="http://127.0.0.1:3001", api_key=self.API_KEY)
        provider = sc_dtc_mod.SierraChartDtcProvider(
            client=client,
            dtc_host="host.docker.internal",
            dtc_port=11099,
            backfill_days=7,
        )
        # Blank dtcHost keeps the container's host.docker.internal default
        changed = provider.apply_remote_config({"dtcHost": "", "dtcPort": 11099, "backfillDays": 7})
        self.assertFalse(changed)
        self.assertEqual(provider.dtc_host, "host.docker.internal")

        # Changing port triggers reconnect flag
        changed = provider.apply_remote_config(
            {"dtcHost": "", "dtcPort": 11100, "accounts": ["APEX-1"], "forceSim": True}
        )
        self.assertTrue(changed)
        self.assertEqual(provider.dtc_host, "host.docker.internal")
        self.assertEqual(provider.dtc_port, 11100)
        self.assertEqual(provider.normalizer.accounts_filter, {"APEX-1"})
        self.assertTrue(provider.normalizer.force_sim)

    def test_runner_sync_remote_config_on_version_change(self) -> None:
        applied: list[dict] = []

        class StubClient:
            base_url = "http://127.0.0.1:3001"
            version = "v1"
            cfg = {"symbolMap": {"FDAX": "FDAX.DE"}, "sweepSec": 90}

            def heartbeat(self, **kwargs):
                return {"id": "yahoo", "configVersion": self.version}

            def get_provider_config(self, provider_id: str):
                return {"providerId": provider_id, "version": self.version, "enabled": True, "config": self.cfg}

        stub = StubClient()
        runner = MarketDataProviderRunner(
            client=stub,  # type: ignore[arg-type]
            provider_id="yahoo",
            name="Yahoo",
            resolutions=["1m"],
            same_day=True,
            default_provisional=True,
            fetch_handler=lambda req: FetchOutcome(status="skip"),
            on_config_update=lambda cfg: applied.append(cfg),
        )
        self.assertTrue(runner.sync_remote_config())
        self.assertEqual(len(applied), 1)
        # Same version is a no-op
        self.assertFalse(runner.sync_remote_config())
        # Version change detected on heartbeat triggers reload
        stub.version = "v2"
        stub.cfg = {"symbolMap": {"MES": "MES=F"}, "sweepSec": 60}
        runner.send_heartbeat()
        self.assertEqual(len(applied), 2)
        self.assertEqual(applied[-1]["symbolMap"], {"MES": "MES=F"})

    def test_csv_watcher_incremental_tailing_reads_only_appended_rows(self) -> None:
        state = _MockIngestState(self.API_KEY)
        with tempfile.TemporaryDirectory() as tmpdir, _mock_urlopen(state) as base_url:
            watch_dir = Path(tmpdir) / "drop"
            watch_dir.mkdir()
            state_file = Path(tmpdir) / "state.json"
            csv_file = watch_dir / "fills.csv"

            header = "Account,Symbol,Side,Qty,Price,DateTime,OrderID,FillID\n"
            row1 = "APEX-1,MESZ26,Buy,1,6000.25,2026-12-22T14:30:00Z,ORD1,FILL1\n"
            csv_file.write_text(header + row1, encoding="utf-8")

            client = JournalIngestClient(api_url=base_url, api_key=self.API_KEY)
            watcher = csv_watcher_mod.CsvFolderWatcher(
                client=client, watch_dir=watch_dir, state_file=state_file
            )

            # First scan reads row1
            self.assertEqual(watcher.scan_once(), 1)
            self.assertEqual(len(state.fills_pushed), 1)
            self.assertEqual(len(state.fills_pushed[0]["fills"]), 1)
            self.assertEqual(state.fills_pushed[0]["fills"][0]["fillId"], "FILL1")

            # Unchanged scan is a no-op
            self.assertEqual(watcher.scan_once(), 0)
            self.assertEqual(len(state.fills_pushed), 1)

            # Append row2 -> incremental seek reads ONLY row2 (not row1 again)
            row2 = "APEX-2,MESZ26,Buy,1,6000.50,2026-12-22T14:30:00Z,ORD2,FILL2\n"
            with csv_file.open("a", encoding="utf-8") as fh:
                fh.write(row2)

            self.assertEqual(watcher.scan_once(), 1)
            self.assertEqual(len(state.fills_pushed), 2)
            self.assertEqual(len(state.fills_pushed[1]["fills"]), 1)
            self.assertEqual(state.fills_pushed[1]["fills"][0]["fillId"], "FILL2")

            # Truncation/rewrite falls back cleanly to full read
            row3 = "APEX-3,MESZ26,Sell,1,6001.00,2026-12-22T14:31:00Z,ORD3,FILL3\n"
            csv_file.write_text(header + row3, encoding="utf-8")
            self.assertEqual(watcher.scan_once(), 1)
            self.assertEqual(state.fills_pushed[2]["fills"][0]["fillId"], "FILL3")

    def test_dtc_micro_batches_burst_of_seven_accounts_into_single_push(self) -> None:
        state = _MockIngestState(self.API_KEY)
        frames: List[Dict[str, Any]] = [
            {"Type": sc_dtc_mod.LOGON_RESPONSE, "Result": sc_dtc_mod.LOGON_SUCCESS, "ServerName": "TestSC"},
            {"Type": sc_dtc_mod.TRADE_ACCOUNT_RESPONSE, "TradeAccount": "APEX-1", "MessageNumber": 1, "TotalNumberMessages": 1},
            {"Type": sc_dtc_mod.ORDER_UPDATE, "RequestID": 2, "NoOrders": 1},
        ]
        # 7 copied accounts filling in a tight burst
        for i in range(1, 8):
            frames.append(
                {
                    "Type": sc_dtc_mod.ORDER_UPDATE,
                    "TradeAccount": f"APEX-{i}",
                    "Symbol": "MESZ26",
                    "ServerOrderID": f"SRV-{i}",
                    "OrderUpdateReason": sc_dtc_mod.REASON_ORDER_FILLED,
                    "OrderStatus": sc_dtc_mod.ORDER_STATUS_FILLED,
                    "BuySell": sc_dtc_mod.BUY_SELL_BUY,
                    "OrderQuantity": 1,
                    "FilledQuantity": 1,
                    "LastFillQuantity": 1,
                    "LastFillPrice": 6000.25,
                    "LastFillExecutionID": f"EXEC-{i}",
                    "LastFillDateTime": 1797949800 + i * 0.01,
                }
            )

        class _BurstConn:
            def __init__(self, msgs: List[Dict[str, Any]], stop_ev: threading.Event) -> None:
                self._msgs = list(msgs)
                self._stop = stop_ev

            def connect(self) -> None:
                pass

            def send_json(self, _payload: Dict[str, Any]) -> None:
                pass

            def recv_json(self, timeout_sec: float = 1.0) -> Optional[Dict[str, Any]]:
                if self._msgs:
                    return self._msgs.pop(0)
                self._stop.set()
                return None

            def close(self) -> None:
                pass

        with _mock_urlopen(state) as base_url:
            client = JournalIngestClient(api_url=base_url, api_key=self.API_KEY)
            provider = sc_dtc_mod.SierraChartDtcProvider(
                client=client,
                backfill_days=0,
                batch_idle_sec=0.05,
                batch_max_sec=0.25,
            )
            conn = _BurstConn(frames, provider._stop)
            provider._run_session(conn)  # type: ignore[arg-type]

            # All 7 copied fills flushed in ONE push_fills call instead of 7 serial POSTs
            self.assertEqual(len(state.fills_pushed), 1)
            self.assertEqual(len(state.fills_pushed[0]["fills"]), 7)


if __name__ == "__main__":
    unittest.main()
