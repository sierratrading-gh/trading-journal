# Contributing to Trading Journal

Thank you for your interest in contributing to Trading Journal! Bug reports, bug fixes, documentation improvements, translations, and new modular data providers are welcome.

---

## Development Setup

### Prerequisites
- **Node.js ≥ 22.12** and **npm 10+**
- **PostgreSQL 16+** (for running the API locally; unit tests run fully in-memory without Postgres)
- **Python 3.9+** (for running data-provider unit tests; **Python 3.11+**, `ffmpeg`, and `espeak-ng` if working on `apps/voice-transcriber`)

### Quickstart

```bash
# 1. Install workspace dependencies and build shared libraries
npm install
npm run build:libs

# 2. Generate the Prisma client
npm run prisma:generate

# 3. Verify everything passes locally
npm run typecheck
npm test
npm run build
python3 -m unittest discover -s providers/tests -v
```

To run the full stack natively with hot reload, copy `.env.example` to `.env`, point `DATABASE_URL` at your local PostgreSQL instance, run `npm run prisma:migrate`, and start `npm run dev:api` and `npm run dev:web` in separate terminals.

---

## Architecture Guidelines

1. **Keep Core provider-agnostic:** `apps/api` and `apps/web` must not import broker or market-data vendor SDKs. Integrations belong in `providers/` talking inbound to `/api/ingest/*` (or optional platform studies under `integrations/`).
2. **Keep pure engines pure:** `packages/reconstruction` and the analytics/time/calendar modules in `packages/shared` must remain free of database, framework, and network dependencies so they stay fast and exhaustively unit-testable.
3. **Internationalization (i18n) parity:** The backend never returns user-facing prose — it returns structured message codes (`packages/shared/src/messages.ts`). Any new UI strings added to `apps/web/src/i18n/locales/en.json` must also be added to `apps/web/src/i18n/locales/es.json` so locale keys stay in 1:1 parity.
4. **Design tokens only:** Do not hardcode colors in CSS/TSX — use CSS custom properties from `apps/web/src/theme/tokens.css` so light/dark themes and custom chart colors work consistently.
5. **Cross-platform support:** Keep scripts and path handling cross-platform (Windows, macOS, Linux). Use `path.sep` from `node:path` for filesystem boundary checks and avoid Unix-only shell commands in `package.json` scripts.
6. **Never edit shipped Prisma migrations:** Always add a new migration rather than modifying an existing `apps/api/prisma/migrations/*/migration.sql`.

---

## Pull Requests

1. Fork the repository and create a feature branch from `main`.
2. Add or update unit tests covering your changes (especially for reconstruction, analytics, import parsing, tilt rules, or providers).
3. Ensure `npm run typecheck`, `npm test`, `npm run build`, and `python3 -m unittest discover -s providers/tests` all pass.
4. Keep PRs focused and include a concise description of *what* changed and *why*.

---

## Licensing

By submitting a contribution to this repository, you agree that your contribution is licensed under the terms of [`LICENSE`](./LICENSE) (**Apache License 2.0**, Section 5, subject to the **Commons Clause Condition v1.0**).
