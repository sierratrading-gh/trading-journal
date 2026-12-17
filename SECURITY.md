# Security Policy

## Security Architecture & Threat Model

Trading Journal is designed as a **single-user, local-first** application running on your own workstation:

- **Loopback-only binding by default:** Both Docker Compose (`${BIND_HOST:-127.0.0.1}:${PORT:-3001}:3001`) and native runs bind strictly to `127.0.0.1` so the application is not exposed to your LAN or Wi-Fi. PostgreSQL is only reachable inside the internal Docker network and has no host-exposed port.
- **DNS-rebinding & localhost CSRF guards:** The API validates HTTP `Host`, `Origin`, and `Sec-Fetch-Site` headers (`apps/api/src/common/local-security.ts`) to prevent malicious websites in your browser from making cross-site requests to `localhost:3001`.
- **Encrypted secrets at rest:** API keys (Anthropic, OpenAI, OpenRouter, Databento) and broker DTC passwords stored in PostgreSQL are encrypted using **AES-256-GCM** (`apps/api/src/config/secret-crypto.ts`). On fresh Docker installs, a 256-bit master key is auto-generated inside the app-only `app-secrets` volume (`encryption.key`).
- **Authenticated ingestion gateway:** All `/api/ingest/*` endpoints are closed by default unless `INGEST_API_KEY` is at least 16 characters long, verified via constant-time SHA-256 comparison (`apps/api/src/common/api-key.guard.ts`), and reject browser cross-origin requests.
- **Isolated, unprivileged data providers:** Built-in providers run inside a separate non-root container (`USER provider` in `providers/Dockerfile`) and communicate only inbound to Core via `/api/ingest/*`.
- **Fail-open trading enforcement:** The optional SierraChart ACSIL Enforcer (`integrations/sierrachart-enforcer/`) is disarmed by default and fails open if the WebSocket disconnects or config goes stale (~45s).

> **Important:** If you change the host port in Docker, set `PORT=8080` in `.env` rather than editing `ports:` to `'8080:3001'` in `docker-compose.yml` — removing `${BIND_HOST:-127.0.0.1}:` exposes the app on `0.0.0.0`. If you intentionally expose the app over a private overlay network (such as Tailscale), add that hostname to `ALLOWED_HOSTS` in `.env` and ensure only trusted devices can reach it.

---

## Outbound Network Connections Disclosure

Core (`apps/api`) never phones home and sends no telemetry. The only outbound network requests the stack can make are:

| Component | Destination | When it runs | How to disable |
|---|---|---|---|
| **Economic Calendar** (`EconCalendarService`) | `https://www.financialjuice.com/home` (public anonymous calendar feed) | On boot (if last sync is >4h old) and nightly at 1:00 AM | Set `ECON_CALENDAR_ENABLED=false` in `.env` |
| **AI Assistant** (`AiService`) | Anthropic, OpenAI, or OpenRouter API | Only when you paste an API key in **Settings → AI Assistant** and invoke an analysis/chat | Leave AI API keys unset (AI UI stays hidden) |
| **Local Voice Sidecar** (`voice-transcriber`) | Model downloads (ONNX weights for Parakeet TDT & Kokoro-82M) | Only on first STT/TTS use; weights are cached in persistent volumes (`stt-models` / `tts-models`). Recorded audio is processed strictly locally and never uploaded. | Toggle STT and TTS off in **Settings → Preferences** |
| **Built-in Data Providers** (`providers` container) | Databento API, Yahoo Finance (`query1.finance.yahoo.com`), or your local Sierra Chart DTC server (`127.0.0.1:11099`) | Only for providers you explicitly enable in **Settings → Data** (all off by default) | Toggle providers off in **Settings → Data** |

---

## Reporting a Vulnerability

If you discover a security vulnerability, **please do not open a public GitHub issue**.

Instead, report it privately via:

- **GitHub Private Vulnerability Reporting** (Security tab → *Report a vulnerability*), or
- Email: **legal@sierra.trading**

Please include steps to reproduce, affected files/versions, and potential impact. We will acknowledge reports promptly and coordinate a fix before public disclosure.
