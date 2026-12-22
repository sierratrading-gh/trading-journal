#!/usr/bin/env python3
"""Lightweight supervisor for Trading Journal's built-in external data providers.

Runs inside the single non-root `providers` Docker container (or natively via
`python3 providers/supervisor.py`). Talks strictly outbound to Core's authenticated
`/api/ingest/*` endpoints, watches `GET /api/ingest/providers/manifest` + the SSE
stream `GET /api/ingest/stream`, and dynamically starts, stops, or restarts each
built-in provider script whenever toggled or reconfigured in the web UI.

When no built-in providers are enabled (e.g. manual CSV only, or using an external
provider repository), the supervisor idles at ~5 MB RAM and 0% CPU.
"""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

ROOT = Path(__file__).resolve().parent
SDK_SRC = ROOT / "sdk-python" / "src"
if SDK_SRC.is_dir() and str(SDK_SRC) not in sys.path:
    sys.path.insert(0, str(SDK_SRC))

from tj_provider_sdk import IngestApiError, JournalIngestClient, load_env_defaults  # noqa: E402

PROVIDER_SCRIPTS: Dict[str, Path] = {
    "databento-delayed": ROOT / "market-data" / "databento-delayed" / "provider.py",
    "databento-live": ROOT / "market-data" / "databento-live" / "provider.py",
    "yahoo": ROOT / "market-data" / "yahoo" / "provider.py",
    "sierrachart-dtc": ROOT / "trade-activity" / "sierrachart-dtc" / "provider.py",
    "csv-watcher": ROOT / "trade-activity" / "csv-watcher" / "provider.py",
    "broker-sync": ROOT / "trade-activity" / "broker-sync" / "provider.py",
}


class ManagedChild:
    def __init__(self, provider_id: str, script: Path) -> None:
        self.provider_id = provider_id
        self.script = script
        self.proc: Optional[subprocess.Popen[Any]] = None
        self.backoff_sec: float = 2.0
        self.next_start_mono: float = 0.0

    def is_running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def start(self, env: Dict[str, str]) -> None:
        if self.is_running():
            return
        cmd = [sys.executable, str(self.script)]
        self.proc = subprocess.Popen(cmd, env=env)
        print(f"[supervisor] started {self.provider_id} (pid={self.proc.pid})", file=sys.stderr, flush=True)

    def stop(self, timeout_sec: float = 6.0) -> None:
        if not self.proc:
            return
        if self.proc.poll() is None:
            print(f"[supervisor] stopping {self.provider_id} (pid={self.proc.pid})", file=sys.stderr, flush=True)
            try:
                self.proc.terminate()
                self.proc.wait(timeout=timeout_sec)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=3.0)
            except OSError:
                pass
        self.proc = None
        self.backoff_sec = 2.0
        self.next_start_mono = 0.0


class ProviderSupervisor:
    def __init__(
        self,
        client: JournalIngestClient,
        scripts: Optional[Dict[str, Path]] = None,
        poll_interval_sec: float = 20.0,
    ) -> None:
        self.client = client
        self.scripts = scripts if scripts is not None else PROVIDER_SCRIPTS
        self.poll_interval_sec = poll_interval_sec
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._children: Dict[str, ManagedChild] = {
            pid: ManagedChild(pid, path) for pid, path in self.scripts.items() if path.is_file()
        }
        self._desired: Dict[str, bool] = {pid: False for pid in self._children}

    def log(self, msg: str) -> None:
        print(f"[supervisor] {msg}", file=sys.stderr, flush=True)

    def child_env(self) -> Dict[str, str]:
        env = dict(os.environ)
        env["JOURNAL_API_URL"] = self.client.base_url
        env["INGEST_API_KEY"] = self.client.api_key
        return env

    def reconcile_once(self) -> None:
        """Fetch latest manifest from Core and align running child processes."""
        try:
            manifest = self.client.get_manifest()
            providers = manifest.get("providers") or {}
            for pid in self._children:
                entry = providers.get(pid)
                self._desired[pid] = bool(entry.get("enabled")) if isinstance(entry, dict) else False
        except IngestApiError as exc:
            self.log(f"manifest fetch warning: {exc}")
        except Exception as exc:
            self.log(f"manifest fetch error: {exc}")

        now = time.monotonic()
        env = self.child_env()
        for pid, child in self._children.items():
            want = self._desired.get(pid, False)
            if not want:
                if child.proc is not None:
                    child.stop()
                continue

            if child.proc is not None and child.proc.poll() is not None:
                rc = child.proc.returncode
                child.proc = None
                child.next_start_mono = now + child.backoff_sec
                self.log(
                    f"{pid} exited unexpectedly (rc={rc}); restarting in {child.backoff_sec:.0f}s"
                )
                child.backoff_sec = min(child.backoff_sec * 2.0, 30.0)
                continue

            if not child.is_running() and now >= child.next_start_mono:
                try:
                    child.start(env)
                    child.backoff_sec = 2.0
                except Exception as exc:
                    self.log(f"failed to start {pid}: {exc}")
                    child.next_start_mono = now + child.backoff_sec
                    child.backoff_sec = min(child.backoff_sec * 2.0, 30.0)

    def _sse_loop(self) -> None:
        backoff = 2.0
        while not self._stop.is_set():
            try:
                for event in self.client.iter_sse_events():
                    if self._stop.is_set():
                        return
                    backoff = 2.0
                    kind = event.get("kind")
                    if kind in ("connected", "provider.config.updated"):
                        self._wake.set()
            except Exception as exc:
                if self._stop.is_set():
                    return
                self.log(f"SSE disconnected ({exc}); reconnecting in {backoff:.0f}s")
                self._stop.wait(backoff)
                backoff = min(backoff * 2.0, 30.0)

    def shutdown(self) -> None:
        self._stop.set()
        self._wake.set()
        for child in self._children.values():
            child.stop()

    def run_forever(self) -> None:
        def _on_sig(_signum: int, _frame: Any) -> None:
            self.log("shutting down...")
            self._stop.set()
            self._wake.set()

        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGINT, _on_sig)
            signal.signal(signal.SIGTERM, _on_sig)

        self.log(f"ready -> {self.client.base_url} (managing: {', '.join(sorted(self._children))})")
        sse_thread = threading.Thread(target=self._sse_loop, daemon=True)
        sse_thread.start()

        self._wake.set()
        try:
            while not self._stop.is_set():
                self._wake.wait(timeout=min(self.poll_interval_sec, 5.0))
                self._wake.clear()
                if self._stop.is_set():
                    break
                self.reconcile_once()
        finally:
            self.shutdown()


def _wait_for_client(api_url: Optional[str], api_key: Optional[str]) -> JournalIngestClient:
    """Wait until Core has written `INGEST_API_KEY_FILE` (fresh zero-.env boot)."""
    logged = False
    while True:
        try:
            return JournalIngestClient(api_url=api_url, api_key=api_key)
        except ValueError:
            if not logged:
                print(
                    "[supervisor] waiting for INGEST_API_KEY / INGEST_API_KEY_FILE from Core...",
                    file=sys.stderr,
                    flush=True,
                )
                logged = True
            time.sleep(2.0)


def main() -> int:
    load_env_defaults(__file__)
    client = _wait_for_client(None, None)
    supervisor = ProviderSupervisor(client=client)
    supervisor.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
