"""Unit tests for the native `broker-sync` provider and Tier 1 broker adapters."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BROKER_SYNC_DIR = ROOT / "trade-activity" / "broker-sync"
SDK_SRC = ROOT / "sdk-python" / "src"
for p in (str(BROKER_SYNC_DIR), str(SDK_SRC)):
    if p not in sys.path:
        sys.path.insert(0, p)

from adapters import ADAPTERS  # noqa: E402
from base import ConnectionSpec  # noqa: E402


def _spec(broker_id: str, tz: str = "America/New_York", env: str = "live") -> ConnectionSpec:
    return ConnectionSpec(
        id="conn-1",
        broker_id=broker_id,
        label=broker_id,
        environment=env,
        statement_timezone=tz,
        poll_interval_sec=30,
        backfill_days=30,
        credentials={"walletAddress": "0x1234567890abcdef1234567890abcdef12345678"},
        cursor={},
    )


class TestTier1BrokerAdapters(unittest.TestCase):
    def test_tradovate_normalize_fills_and_order_events(self) -> None:
        raw = {
            "accounts": [{"id": 10, "name": "TV-APEX-1"}],
            "contracts": [{"id": 500, "name": "MESM6"}],
            "orders": [{"id": 900, "accountId": 10, "contractId": 500, "action": "Buy", "ordStatus": "Filled", "timestamp": "2026-06-01T13:30:00Z"}],
            "fills": [{"id": 1, "orderId": 900, "contractId": 500, "action": "Buy", "qty": 2, "price": 5510.25, "timestamp": "2026-06-01T13:30:00.500Z"}],
        }
        res = ADAPTERS["tradovate"].normalize(raw, _spec("tradovate"))
        self.assertEqual(res.accounts, ["TV-APEX-1"])
        self.assertEqual(len(res.fills), 1)
        self.assertEqual(res.fills[0]["contractSymbol"], "MESM6")
        self.assertEqual(res.fills[0]["assetClass"], "futures")
        self.assertEqual(len(res.order_events), 1)

    def test_topstep_projectx_normalize(self) -> None:
        raw = {
            "accounts": [{
                "id": 42,
                "name": "TS-50K-01",
                "trades": [
                    {"id": 701, "orderId": 88, "contractId": "CON.F.US.EP.U26", "side": 0, "size": 2, "price": 5525.5, "creationTimestamp": "2026-06-01T14:00:00Z", "voided": False},
                    {"id": 702, "orderId": 89, "contractId": "CON.F.US.EP.U26", "side": 1, "size": 2, "price": 5530.5, "creationTimestamp": "2026-06-01T14:05:00Z", "voided": True},
                ],
            }]
        }
        res = ADAPTERS["topstep"].normalize(raw, _spec("topstep"))
        self.assertEqual(len(res.fills), 1)
        self.assertEqual(res.fills[0]["contractSymbol"], "ESU26")
        self.assertEqual(res.fills[0]["side"], "buy")

    def test_ibkr_flex_xml_normalize(self) -> None:
        xml = """<FlexQueryResponse><FlexStatements><FlexStatement><Trades>
            <Trade accountId="U12345" assetCategory="FUT" symbol="ESU6" buySell="BUY" quantity="1" tradePrice="5500.0" dateTime="20260105;093000" levelOfDetail="EXECUTION" ibOrderID="O1" ibExecID="E1"/>
            <Trade accountId="U12345" assetCategory="FUT" symbol="ESU6" buySell="BUY" quantity="1" tradePrice="5500.0" dateTime="20260105;093000" levelOfDetail="ORDER"/>
        </Trades></FlexStatement></FlexStatements></FlexQueryResponse>"""
        res = ADAPTERS["ibkr-flex"].normalize({"xml": xml}, _spec("ibkr-flex", tz="America/New_York"))
        self.assertEqual(len(res.fills), 1)
        self.assertEqual(res.fills[0]["execTimeUtc"], "2026-01-05T14:30:00.000Z")
        self.assertEqual(res.fills[0]["assetClass"], "futures")

    def test_tastytrade_normalize_and_token_rotation(self) -> None:
        raw = {
            "accounts": [{
                "accountNumber": "5WT0001",
                "transactions": [{
                    "id": 99,
                    "order-id": 55,
                    "symbol": "/MESM6",
                    "action": "Buy to Open",
                    "quantity": "2",
                    "price": "5505.25",
                    "executed-at": "2026-06-01T13:30:00Z",
                    "instrument-type": "Future",
                }],
            }],
            "newRememberToken": "rot-tok-123",
        }
        res = ADAPTERS["tastytrade"].normalize(raw, _spec("tastytrade"))
        self.assertEqual(len(res.fills), 1)
        self.assertEqual(res.fills[0]["contractSymbol"], "MESM6")
        self.assertEqual(res.rotated_credentials, {"rememberToken": "rot-tok-123"})

    def test_tradestation_alpaca_binance_hyperliquid_bybit_schwab_tradier(self) -> None:
        ts_raw = {
            "accounts": ["SIM1"],
            "orders": [{
                "OrderID": "101", "AccountID": "SIM1", "Status": "FLL",
                "FilledPrice": "5500.0", "ClosedDateTime": "2026-06-01T13:30:00Z",
                "Legs": [{"Symbol": "@ES", "BuyOrSell": "Buy", "ExecQuantity": "1", "AssetType": "FUTURE"}],
            }],
        }
        self.assertEqual(len(ADAPTERS["tradestation"].normalize(ts_raw, _spec("tradestation")).fills), 1)

        alp_raw = {
            "account": {"account_number": "PA1"},
            "fills": [{"id": "f1", "order_id": "o1", "symbol": "AAPL", "side": "buy", "qty": "10", "price": "200.5", "transaction_time": "2026-06-01T13:30:00Z"}],
        }
        self.assertEqual(ADAPTERS["alpaca"].normalize(alp_raw, _spec("alpaca")).fills[0]["assetClass"], "equity")

        bin_raw = {
            "account": {},
            "trades": [{"id": 1, "orderId": 2, "symbol": "BTCUSDT", "side": "BUY", "qty": "0.1", "price": "95000", "time": 1780320600000, "positionSide": "LONG"}],
        }
        self.assertEqual(ADAPTERS["binance"].normalize(bin_raw, _spec("binance")).fills[0]["accountIdentifier"], "Binance-Futures-live-LONG")

        hl_raw = {
            "wallet": "0x1234567890abcdef1234567890abcdef12345678",
            "fills": [{"coin": "ETH", "side": "B", "sz": "1.5", "px": "3200.0", "time": 1780320600000, "oid": 11, "tid": 22}],
        }
        self.assertEqual(ADAPTERS["hyperliquid"].normalize(hl_raw, _spec("hyperliquid")).fills[0]["side"], "buy")

        byb_raw = {
            "executions": [{"symbol": "SOLUSDT", "side": "Sell", "execQty": "5", "execPrice": "180.5", "execTime": "1780320600000", "orderId": "o1", "execId": "e1"}],
        }
        self.assertEqual(ADAPTERS["bybit"].normalize(byb_raw, _spec("bybit")).fills[0]["side"], "sell")

        sch_raw = {
            "accounts": [{
                "accountNumber": "8888",
                "transactions": [{
                    "activityId": 77, "orderId": 88, "time": "2026-06-01T13:30:00Z",
                    "transferItems": [{"amount": 10, "price": 510.25, "instrument": {"symbol": "SPY", "assetType": "EQUITY"}}],
                }],
            }],
        }
        self.assertEqual(ADAPTERS["schwab"].normalize(sch_raw, _spec("schwab")).fills[0]["contractSymbol"], "SPY")

        trd_raw = {
            "accounts": [{
                "accountNumber": "T-1",
                "orders": [{"id": 500, "status": "filled", "symbol": "MSFT", "side": "buy", "exec_quantity": 5, "avg_fill_price": 420.0, "transaction_date": "2026-06-01T13:30:00Z"}],
            }],
        }
        self.assertEqual(ADAPTERS["tradier"].normalize(trd_raw, _spec("tradier")).fills[0]["contractSymbol"], "MSFT")


if __name__ == "__main__":
    unittest.main()
