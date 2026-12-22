"""Interactive Brokers (IBKR) Flex Web Service read-only trade-activity adapter."""

from __future__ import annotations

import datetime as dt
import time
import urllib.parse
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from base import (
    BrokerAdapter,
    BrokerAdapterError,
    ConnectionSpec,
    SyncBatchResult,
    http_request,
    make_fill,
)

FLEX_BASE = "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService"


def parse_ibkr_flex_timestamp(raw: str, tz_name: str) -> Optional[str]:
    s = raw.strip()
    if not s:
        return None
    tz = ZoneInfo(tz_name or "UTC")
    # Standard IBKR Flex format: YYYYMMDD;HHmmss or YYYYMMDD
    for fmt in ("%Y%m%d;%H%M%S", "%Y%m%d:%H%M%S", "%Y-%m-%d %H:%M:%S", "%Y%m%d"):
        try:
            naive = dt.datetime.strptime(s, fmt)
            aware = naive.replace(tzinfo=tz).astimezone(dt.timezone.utc)
            return aware.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        except ValueError:
            continue
    return None


class IbkrFlexAdapter(BrokerAdapter):
    broker_id = "ibkr-flex"
    supports_websocket = False

    def fetch_raw(self, spec: ConnectionSpec, *, mode: str = "backfill") -> Dict[str, Any]:
        token = spec.credentials.get("flexToken", "").strip()
        query_id = spec.credentials.get("flexQueryId", "").strip()
        if not token or not query_id:
            raise BrokerAdapterError("Missing IBKR Flex token or Flex Query ID")

        send_url = f"{FLEX_BASE}.SendRequest?{urllib.parse.urlencode({'t': token, 'q': query_id, 'v': '3'})}"
        send_xml = http_request("GET", send_url).decode("utf-8", errors="replace")
        root = ET.fromstring(send_xml)
        status = (root.findtext("Status") or "").strip()
        if status != "Success":
            err = root.findtext("ErrorMessage") or "Flex SendRequest failed"
            raise BrokerAdapterError(f"IBKR Flex error: {err}")

        ref_code = (root.findtext("ReferenceCode") or "").strip()
        base_url = (root.findtext("Url") or f"{FLEX_BASE}.GetStatement").strip()
        if not ref_code:
            raise BrokerAdapterError("IBKR Flex response missing ReferenceCode")

        get_url = f"{base_url}?{urllib.parse.urlencode({'t': token, 'q': ref_code, 'v': '3'})}"
        statement_xml = ""
        for _ in range(8):
            statement_xml = http_request("GET", get_url).decode("utf-8", errors="replace")
            if "<FlexQueryResponse" in statement_xml:
                break
            if "Statement generation in progress" in statement_xml:
                time.sleep(2.0)
                continue
            break

        if "<FlexQueryResponse" not in statement_xml:
            raise BrokerAdapterError("IBKR Flex statement did not return FlexQueryResponse XML")
        return {"xml": statement_xml}

    def normalize(self, raw: Dict[str, Any], spec: ConnectionSpec) -> SyncBatchResult:
        xml_text = str(raw.get("xml") or "")
        if not xml_text:
            return SyncBatchResult()
        root = ET.fromstring(xml_text)
        tz_name = spec.statement_timezone or "UTC"
        fills: List[Dict[str, Any]] = []
        accounts = set()

        for trade in root.iter("Trade"):
            attrs = trade.attrib
            if (attrs.get("levelOfDetail") or "EXECUTION").upper() != "EXECUTION":
                continue
            symbol = (attrs.get("symbol") or "").strip()
            qty_raw = float(attrs.get("quantity") or 0)
            price = float(attrs.get("tradePrice") or attrs.get("price") or 0)
            ts_raw = attrs.get("dateTime") or attrs.get("tradeDate") or ""
            exec_time = parse_ibkr_flex_timestamp(ts_raw, tz_name)
            if not symbol or qty_raw == 0 or price <= 0 or not exec_time:
                continue

            acct = (attrs.get("accountId") or "IBKR").strip()
            accounts.add(acct)
            side = (attrs.get("buySell") or ("buy" if qty_raw > 0 else "sell")).lower()
            cat = (attrs.get("assetCategory") or "").upper()
            asset_class = (
                "futures" if cat in ("FUT", "FOP")
                else "option" if cat == "OPT"
                else "forex" if cat == "CASH"
                else "crypto" if cat == "CRYPTO"
                else "equity"
            )
            fills.append(
                make_fill(
                    source=self.broker_id,
                    account_identifier=acct,
                    contract_symbol=symbol,
                    side=side,
                    qty=abs(qty_raw),
                    price=price,
                    exec_time_utc=exec_time,
                    asset_class=asset_class,
                    order_id=attrs.get("ibOrderID"),
                    fill_id=attrs.get("ibExecID") or attrs.get("tradeID"),
                    external_id=attrs.get("tradeID"),
                )
            )

        return SyncBatchResult(fills=fills, accounts=sorted(accounts))
