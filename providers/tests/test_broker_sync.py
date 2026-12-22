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

    def test_remaining_12_cloud_adapters_normalize(self) -> None:
        self.assertEqual(len(ADAPTERS), 23)

        self.assertEqual(
            ADAPTERS["webull"].normalize(
                {"accounts": [{"accountId": "WB1", "orders": [{"order_id": "1", "status": "FILLED", "symbol": "AAPL", "side": "BUY", "filled_qty": "2", "filled_price": "200", "filled_time": "2026-06-01T13:30:00Z"}]}]},
                _spec("webull"),
            ).fills[0]["contractSymbol"],
            "AAPL",
        )
        self.assertEqual(
            ADAPTERS["public"].normalize(
                {"accounts": [{"accountId": "PUB1", "transactions": [{"id": "t1", "type": "TRADE", "symbol": "NVDA", "side": "BUY", "quantity": "3", "price": "130", "timestamp": "2026-06-01T13:30:00Z"}]}]},
                _spec("public"),
            ).fills[0]["contractSymbol"],
            "NVDA",
        )
        qr = ADAPTERS["questrade"].normalize(
            {"accounts": [{"number": "Q1", "executions": [{"id": 1, "orderId": 2, "symbol": "SHOP", "side": "Buy", "quantity": 4, "price": 90.0, "timestamp": "2026-06-01T13:30:00Z"}]}], "newRefreshToken": "qr-new"},
            _spec("questrade"),
        )
        self.assertEqual(qr.rotated_credentials, {"refreshToken": "qr-new"})
        self.assertEqual(
            ADAPTERS["etrade"].normalize(
                {"accounts": [{"accountId": "ET1", "transactions": [{"transactionId": 9, "transactionType": "Bought", "transactionDate": 1780320600000, "brokerage": {"quantity": 5, "price": 150, "product": {"symbol": "AMD", "securityType": "EQ"}}}]}]},
                _spec("etrade"),
            ).fills[0]["contractSymbol"],
            "AMD",
        )
        self.assertEqual(
            ADAPTERS["trading212"].normalize(
                {"account": {"id": 7}, "orders": [{"id": 1, "status": "FILLED", "ticker": "AAPL_US_EQ", "filledQuantity": 2, "fillPrice": 200, "dateExecuted": "2026-06-01T13:30:00Z"}]},
                _spec("trading212"),
            ).fills[0]["contractSymbol"],
            "AAPL",
        )
        self.assertEqual(
            ADAPTERS["okx"].normalize(
                {"fills": [{"instId": "BTC-USDT-SWAP", "side": "buy", "fillSz": "1", "fillPx": "95000", "ts": "1780320600000", "ordId": "o1", "tradeId": "t1"}]},
                _spec("okx"),
            ).fills[0]["contractSymbol"],
            "BTC-USDT-SWAP",
        )
        self.assertEqual(
            ADAPTERS["kucoin"].normalize(
                {"fills": [{"symbol": "ETH-USDT", "side": "sell", "size": "1", "price": "3200", "createdAt": 1780320600000, "orderId": "o1", "tradeId": "t1"}]},
                _spec("kucoin"),
            ).fills[0]["side"],
            "sell",
        )
        self.assertEqual(
            ADAPTERS["kraken"].normalize(
                {"trades": {"T1": {"pair": "XXBTZUSD", "type": "buy", "vol": "0.5", "price": "95000", "time": 1780320600.0, "ordertxid": "O1"}}},
                _spec("kraken"),
            ).fills[0]["contractSymbol"],
            "XXBTZUSD",
        )
        self.assertEqual(
            ADAPTERS["coinbase"].normalize(
                {"fills": [{"product_id": "BTC-USD", "side": "BUY", "size": "0.1", "price": "95000", "trade_time": "2026-06-01T13:30:00Z", "order_id": "o1", "trade_id": "t1"}]},
                _spec("coinbase"),
            ).fills[0]["contractSymbol"],
            "BTC-USD",
        )
        self.assertEqual(
            ADAPTERS["robinhood-crypto"].normalize(
                {"orders": [{"id": "rh1", "state": "filled", "symbol": "BTC-USD", "side": "buy", "executions": [{"quantity": "0.05", "effective_price": "95000", "timestamp": "2026-06-01T13:30:00Z"}]}]},
                _spec("robinhood-crypto"),
            ).fills[0]["contractSymbol"],
            "BTC-USD",
        )
        self.assertEqual(
            ADAPTERS["crypto-com"].normalize(
                {"trades": [{"instrument_name": "BTC_USDT", "side": "BUY", "traded_quantity": "0.1", "traded_price": "95000", "create_time": 1780320600000, "order_id": "o1", "trade_id": "t1"}]},
                _spec("crypto-com"),
            ).fills[0]["contractSymbol"],
            "BTC_USDT",
        )
        self.assertEqual(
            ADAPTERS["gemini"].normalize(
                {"trades": [{"symbol": "btcusd", "type": "Buy", "amount": "0.1", "price": "95000", "timestampms": 1780320600000, "order_id": "o1", "tid": 1}]},
                _spec("gemini"),
            ).fills[0]["contractSymbol"],
            "BTCUSD",
        )


if __name__ == "__main__":
    unittest.main()
