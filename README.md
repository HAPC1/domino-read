# DominoRead (`domino-read`) · v1.5.0

Local-first PWA e-book reader (EPUB / TXT) with a BYOK AI thinking partner, immutable daily thought cards, domino reading plans, an infinite inspiration canvas, and **optional** end-to-end cloud snapshot sync.

- **Repository**: https://github.com/HAPC1/domino-read
- **Product & Technical Spec**: [`SPEC.md`](./SPEC.md)
- **Agent & Contributor Guidelines**: [`AGENTS.md`](./AGENTS.md)

## v1.5.0 — 仓库整合版

This release merges the shipped 1.1.4 reader with the 1.2.0 account UI and cloud backend into one coherent, buildable tree. Versions are unified at `v1.5.0` (`package.json` + backend `VERSION`).

- **Frontend**: 1.1.4 base plus the 1.2.0 account UI — login / register tabs, password login (legacy invite-code accounts keep working and are upgraded on first login), `/auth/config`-driven limits, and a 429 retry countdown. The inspiration canvas also has a **phone landscape mode** (rotates the stage 90° and best-effort locks orientation).
- **Backend**: 1.2.0 capabilities — password / invite-code login, `POST /auth/register`, per-IP rate limits, 200 MB per-user content quota, gzip request bodies.
- **Account provisioning**: sign up in-app, or `POST /auth/register` / `backend/manage.py add-user` / `set-password`.
- **Compatibility**: the cloud-save protocol (snapshot + `cloud_rev` optimistic lock, `book_id = sha256:<hex>`) and the BYOK AI path are unchanged from 1.1.4.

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
