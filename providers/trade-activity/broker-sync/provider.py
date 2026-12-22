#!/usr/bin/env python3
"""Managed multi-broker live trade-activity provider (`broker-sync`).

Runs under `providers/supervisor.py` (or standalone) and connects strictly outbound
to Core's `/api/ingest/*` gateway. Supports:
  - Backfill on startup + live WebSocket streaming (where supported) or fast polling
  - Per-connection cursor persistence & automatic rotated-token storage
  - `--test-json <payload>` read-only connection check invoked by the Settings & Setup Wizard UI
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
SDK_SRC = HERE.parents[1] / "sdk-python" / "src"
for p in (str(HERE), str(SDK_SRC)):
    if p not in sys.path:
        sys.path.insert(0, p)

from tj_provider_sdk import IngestApiError, JournalIngestClient, load_env_defaults  # noqa: E402
from adapters import ADAPTERS  # noqa: E402
from base import BrokerAdapterError, ConnectionSpec, SyncBatchResult, utc_now_iso  # noqa: E402


class ConnectionWorker(threading.Thread):
    def __init__(self, client: JournalIngestClient, spec: ConnectionSpec) -> None:
        super().__init__(daemon=True, name=f"broker-{spec.broker_id}-{spec.id[:6]}")
        self.client = client
        self.spec = spec
        self.stop_event = threading.Event()
        self._did_backfill = False

    def _emit_batch(self, batch: SyncBatchResult, mode: str) -> None:
        if batch.fills:
            self.client.push_fills(source=self.spec.broker_id, fills=batch.fills, mode=mode)
        if batch.order_events:
            self.client.push_order_events(source=self.spec.broker_id, events=batch.order_events)
        if batch.cursor is not None:
            self.spec.cursor = batch.cursor
        if batch.rotated_credentials:
            self.spec.credentials.update(batch.rotated_credentials)
        self.client.update_broker_connection_state(
            self.spec.id,
            status="healthy",
            error="",
            last_sync_at=utc_now_iso(),
            cursor=batch.cursor,
            rotated_credentials=batch.rotated_credentials,
        )

    def run(self) -> None:
        adapter = ADAPTERS.get(self.spec.broker_id)
        if adapter is None:
            try:
                self.client.update_broker_connection_state(
                    self.spec.id,
                    status="error",
                    error=f"No adapter registered for broker '{self.spec.broker_id}'",
                )
            except Exception:
                pass
            return

        backoff = 5.0
        while not self.stop_event.is_set():
            mode = "backfill" if not self._did_backfill else "live"
            try:
                batch = adapter.sync(self.spec, mode=mode)
                self._emit_batch(batch, mode)
                self._did_backfill = True
                backoff = 5.0

                # After initial backfill, attempt live WebSocket streaming if supported.
                if adapter.supports_websocket and not self.stop_event.is_set():
                    streamed = adapter.stream_live(
                        self.spec,
                        lambda live_batch: self._emit_batch(live_batch, "live"),
                        self.stop_event,
                    )
                    if streamed:
                        continue

                self.stop_event.wait(timeout=max(5, self.spec.poll_interval_sec))
            except Exception as exc:
                msg = str(exc)[:480]
                print(f"[broker-sync] {self.spec.broker_id} ({self.spec.label}) error: {msg}", file=sys.stderr, flush=True)
                try:
                    self.client.update_broker_connection_state(
                        self.spec.id,
                        status="error",
                        error=msg,
                    )
                except Exception:
                    pass
                self.stop_event.wait(timeout=backoff)
                backoff = min(backoff * 2.0, 120.0)


def run_test_json(raw_json: str) -> int:
    try:
        payload = json.loads(raw_json)
        broker_id = str(payload.get("brokerId", "")).strip()
        adapter = ADAPTERS.get(broker_id)
        if adapter is None:
            print(json.dumps({"ok": False, "message": f"Adapter '{broker_id}' is not implemented yet."}))
            return 0
        spec = ConnectionSpec(
            id="test",
            broker_id=broker_id,
            label=broker_id,
            environment=str(payload.get("environment") or "live"),
            statement_timezone=str(payload.get("statementTimezone") or "UTC"),
            poll_interval_sec=30,
            backfill_days=7,
            credentials={str(k): str(v) for k, v in (payload.get("credentials") or {}).items()},
            cursor={},
        )
        batch = adapter.sync(spec, mode="backfill")
        print(
            json.dumps(
                {
                    "ok": True,
                    "message": f"Connected successfully ({len(batch.accounts)} account(s), {len(batch.fills)} fill(s) sampled).",
                    "accountsDiscovered": batch.accounts,
                    "fillsSampled": len(batch.fills),
                }
            )
        )
        return 0
    except BrokerAdapterError as exc:
        print(json.dumps({"ok": False, "message": str(exc)}))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "message": f"Connection test failed: {exc}"}))
        return 0


class BrokerSyncRunner:
    def __init__(self, client: JournalIngestClient) -> None:
        self.client = client
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._workers: Dict[str, ConnectionWorker] = {}
        self._signatures: Dict[str, str] = {}

    def _reconcile_connections(self) -> None:
        try:
            conns = self.client.get_broker_connections()
        except IngestApiError as exc:
            print(f"[broker-sync] failed to fetch connections: {exc}", file=sys.stderr, flush=True)
            return

        active_ids = set()
        for c in conns:
            cid = str(c["id"])
            active_ids.add(cid)
            sig = json.dumps(
                {
                    "brokerId": c.get("brokerId"),
                    "environment": c.get("environment"),
                    "statementTimezone": c.get("statementTimezone"),
                    "pollIntervalSec": c.get("pollIntervalSec"),
                    "backfillDays": c.get("backfillDays"),
                    "credentials": c.get("credentials"),
                },
                sort_keys=True,
            )
            if cid in self._workers and self._signatures.get(cid) == sig and self._workers[cid].is_alive():
                continue

            if cid in self._workers:
                self._workers[cid].stop_event.set()
                self._workers[cid].join(timeout=3.0)

            spec = ConnectionSpec(
                id=cid,
                broker_id=str(c["brokerId"]),
                label=str(c.get("label") or c["brokerId"]),
                environment=str(c.get("environment") or "live"),
                statement_timezone=str(c.get("statementTimezone") or "UTC"),
                poll_interval_sec=int(c.get("pollIntervalSec") or 30),
                backfill_days=int(c.get("backfillDays") or 30),
                credentials=dict(c.get("credentials") or {}),
                cursor=dict(c.get("cursor") or {}),
            )
            worker = ConnectionWorker(self.client, spec)
            worker.start()
            self._workers[cid] = worker
            self._signatures[cid] = sig

        for cid in list(self._workers.keys()):
            if cid not in active_ids:
                self._workers[cid].stop_event.set()
                self._workers[cid].join(timeout=3.0)
                del self._workers[cid]
                self._signatures.pop(cid, None)

        self.client.heartbeat(
            provider_id="broker-sync",
            kind="trade-activity",
            name="Broker Sync",
            status="healthy",
            status_detail=f"{len(self._workers)} active connection(s)",
        )

    def _sse_loop(self) -> None:
        while not self._stop.is_set():
            try:
                for event in self.client.iter_sse_events():
                    if self._stop.is_set():
                        return
                    if event.get("kind") in ("connected", "provider.config.updated"):
                        self._wake.set()
            except Exception:
                self._stop.wait(5.0)

    def run_forever(self) -> None:
        sse = threading.Thread(target=self._sse_loop, daemon=True)
        sse.start()
        self._wake.set()
        try:
            while not self._stop.is_set():
                self._wake.wait(timeout=30.0)
                self._wake.clear()
                if self._stop.is_set():
                    break
                self._reconcile_connections()
        except KeyboardInterrupt:
            pass
        finally:
            self._stop.set()
            for worker in self._workers.values():
                worker.stop_event.set()
                worker.join(timeout=3.0)


def main() -> int:
    parser = argparse.ArgumentParser(description="Multi-broker live trade-activity provider")
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--ingest-key", default=None)
    parser.add_argument("--test-json", default=None, help="Run a one-shot read-only connection test and print JSON")
    args = parser.parse_args()

    if args.test_json:
        return run_test_json(args.test_json)

    load_env_defaults()
    client = JournalIngestClient(api_url=args.api_url, api_key=args.ingest_key)
    runner = BrokerSyncRunner(client)
    runner.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
