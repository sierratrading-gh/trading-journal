"""Registry of all native broker adapters for `broker-sync`."""

from __future__ import annotations

from typing import Dict

from base import BrokerAdapter
from adapters.alpaca import AlpacaAdapter
from adapters.binance import BinanceAdapter
from adapters.bybit import BybitAdapter
from adapters.hyperliquid import HyperliquidAdapter
from adapters.ibkr_flex import IbkrFlexAdapter
from adapters.schwab import SchwabAdapter
from adapters.tastytrade import TastytradeAdapter
from adapters.topstep import TopstepAdapter
from adapters.tradestation import TradeStationAdapter
from adapters.tradier import TradierAdapter
from adapters.tradovate import TradovateAdapter

_INSTANCES = [
    TradovateAdapter(),
    TopstepAdapter(),
    IbkrFlexAdapter(),
    TastytradeAdapter(),
    TradeStationAdapter(),
    AlpacaAdapter(),
    BinanceAdapter(),
    HyperliquidAdapter(),
    BybitAdapter(),
    SchwabAdapter(),
    TradierAdapter(),
]

ADAPTERS: Dict[str, BrokerAdapter] = {a.broker_id: a for a in _INSTANCES}
