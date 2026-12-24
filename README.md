# DominoRead (`domino-read`) · v1.8.1

Local-first PWA e-book reader (EPUB / PDF / TXT) with a personal cloud AI partner & BYOK support, immutable daily thought cards, domino reading plans, an infinite inspiration canvas, and personal cloud snapshot sync.

- **Repository**: https://github.com/HAPC1/domino-read
- **Product & Technical Spec**: [`SPEC.md`](./SPEC.md)
- **Agent & Contributor Guidelines**: [`AGENTS.md`](./AGENTS.md)

## Admin Platform (`admin-platform/`)

Standalone admin web console (static single-file app, zero dependencies) served at **https://admin-read-test.hapc.store** — isolated from the reader and from production. It calls the test backend's `/api/v1/admin/*` via same-origin Caddy proxy and requires an admin account (`features.is_admin`): dashboard, user management (quota/suspend/reset-password/role/delete), global settings (registration, BYOK, default quotas, `allowed_models` whitelist) and read-only audit logs (last 100). Deploy with `admin-platform/deploy.sh`.

## v1.8.1 — Real-time Sync (SSE Push)

- `GET /api/v1/cloud/events` SSE stream: sends current `cloud_rev` on connect (catch-up after reconnect) and pushes `cloud_rev` to all online devices of the account after snapshot upload.
- Frontend subscribes via fetch streaming with exponential backoff reconnect; received changes reuse the existing conflict-safe foreground sync; local upload debounce cut from 4s to 1.5s.
- Note: long-lived SSE connections consume uvicorn `--limit-concurrency` slots — raise it when several devices stay connected.

## v1.8.0 — Experience Polish & Operations Loop

- **Seamless onboarding (P0)**: logging into an empty cloud account (`cloud_rev === 0`) with local books immediately triggers a silent first upload with a progress toast; local-only mode gets a one-time gentle JSON-backup reminder when holding > 3 books and 7+ days since last export.
- **Admin upgrades (P1)**: `admin_audit_logs` read-only audit view (last 100), cascade user deletion (`DELETE /api/v1/admin/users/{id}`), self-service account deletion (`POST /api/v1/user/delete-account`), and `allowed_models` whitelist enforced server-side for regular users' cloud AI calls.
- **Reading loop (P2)**: AI drawer shows today's remaining cloud quota for limited normal users; book-end summaries batch long puzzle sets (≤10 per batch) before merging; epilogue poster auto-fits long summaries and exports synchronously for mobile.

## v1.7.0 — RBAC & Admin Console

Re-introduces multi-user management on top of the v1.6.0 single-user baseline:

- **Roles & quotas**: `users.role` (`admin` / `user`), `users.is_active` (suspension revokes all tokens immediately), per-user `max_content_bytes` / `ai_daily_limit` overrides.
- **Global settings & AI usage tables**: `system_settings` and `ai_usage_daily`, exposed via `GET /api/v1/user/capabilities` and the admin API (`/api/v1/admin/*`).
- **Admin console UI** (`AdminView`): stats, user search / quota / suspend / reset-password, system settings.
- **Dual-mode onboarding**: first-run modal choosing local-only vs cloud account; BYOK / eval-lab entries hidden for non-admins in settings.

## v1.6.0 — 个人独享版

This release adapts DominoRead from a multi-user public deployment to a single-user personal reader:

- **Registration disabled**: `POST /api/v1/auth/register` is disabled by default (`REGISTER_ENABLED=0`, `MAX_USERS=1`), returning `403 REGISTER_DISABLED`; registration UI tabs and public quota notices are removed from the frontend.
- **Unthrottled personal cloud AI**: `AI_DAILY_LIMIT=0` and `AI_BURST_PER_MIN=0` remove daily/per-minute rate caps for the built-in cloud AI gateway, with `AI_MAX_TOKENS_CAP` raised to `8192`.
- **Expanded personal sync quotas**: single-book content limit raised from 15 MB to **50 MB**, snapshot limit from 8 MB to **16 MB**, and per-user content storage quota from 200 MB to **5 GB**.

See [`backend/README.md`](./backend/README.md) for the API contract and [`backend/INSTALL.md`](./backend/INSTALL.md) for deployment.

## Implemented Features

- **Bookshelf & Local Parser**: Import `.epub` / `.txt` locally via `jszip` (MIT), persisted in IndexedDB (`Dexie.js`), with built-in public-domain sample books on first launch.
- **Immersive Reader + Docked AI Partner**: chapter progress hairline, Serif / Sans toggle, font sizing, text-selection bar (`摘录` / `问 AI`), split-screen AI chat on tablet/desktop and slide-over on mobile.
- **Daily Thought Cards (Time Capsule)**: tracks daily reading words, highlights and AI turns; one-click AI digest, manual reflection, offline review, and "continue from this day".
- **Domino Plan Wall + Inspiration Canvas**: N-day reading plans, cascade topple ritual, infinite canvas with cards / links / strokes / puzzles.
- **Optional Cloud Snapshot Sync**: whole-snapshot upload with `cloud_rev` optimistic locking and manual conflict resolution — never auto-overwrites. The reader stays fully usable offline without logging in.
- **BYOK AI & Local JSON Backup**: browser-to-endpoint OpenAI-compatible chat completions, connection test, and full JSON backup export/import (`merge` or `replace`).
- **Theme System**: desaturated stepped dark mode (`#0D0D0C` / `#151413` / `#C7A87B`) with a warm-paper light mode.

## Quick Start

```bash
npm install
npm run typecheck
npm run dev
```

Production build: `npm run build` → `dist/`.

## License / third-party

All runtime dependencies are MIT / ISC / BSD / Apache-2.0; no GPL/AGPL is allowed by project policy. See [`THIRD-PARTY-LICENSES.md`](./THIRD-PARTY-LICENSES.md).
