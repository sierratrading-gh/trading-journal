"""Registry of all 23 native broker/exchange adapters for `broker-sync`."""

from __future__ import annotations

from typing import Dict

from base import BrokerAdapter
from adapters.alpaca import AlpacaAdapter
from adapters.binance import BinanceAdapter
from adapters.bybit import BybitAdapter
from adapters.coinbase import CoinbaseAdapter
from adapters.crypto_com import CryptoComAdapter
from adapters.etrade import EtradeAdapter
from adapters.gemini import GeminiAdapter
from adapters.hyperliquid import HyperliquidAdapter
from adapters.ibkr_flex import IbkrFlexAdapter
from adapters.kraken import KrakenAdapter
from adapters.kucoin import KucoinAdapter
from adapters.okx import OkxAdapter
from adapters.public_com import PublicComAdapter
from adapters.questrade import QuestradeAdapter
from adapters.robinhood_crypto import RobinhoodCryptoAdapter
from adapters.schwab import SchwabAdapter
from adapters.tastytrade import TastytradeAdapter
from adapters.topstep import TopstepAdapter
from adapters.tradestation import TradeStationAdapter
from adapters.tradier import TradierAdapter
from adapters.trading212 import Trading212Adapter
from adapters.tradovate import TradovateAdapter
from adapters.webull import WebullAdapter

_INSTANCES = [
    TradovateAdapter(),
    TopstepAdapter(),
    IbkrFlexAdapter(),
    TastytradeAdapter(),
    TradeStationAdapter(),
    AlpacaAdapter(),
    SchwabAdapter(),
    TradierAdapter(),
    WebullAdapter(),
    PublicComAdapter(),
    QuestradeAdapter(),
    EtradeAdapter(),
    Trading212Adapter(),
    BinanceAdapter(),
    HyperliquidAdapter(),
    BybitAdapter(),
    OkxAdapter(),
    KucoinAdapter(),
    KrakenAdapter(),
    CoinbaseAdapter(),
    RobinhoodCryptoAdapter(),
    CryptoComAdapter(),
    GeminiAdapter(),
]

ADAPTERS: Dict[str, BrokerAdapter] = {a.broker_id: a for a in _INSTANCES}
