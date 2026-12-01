# DominoRead (`domino-read`)

Local-first PWA e-book reader (EPUB / TXT) with BYOK AI thinking partner, immutable daily thought cards, and a refined Dark-Mode-First stationery aesthetic.

- **Repository**: https://github.com/HAPC1/domino-read
- **Product & Technical Spec**: [`SPEC.md`](./SPEC.md)
- **Agent & Contributor Guidelines**: [`AGENTS.md`](./AGENTS.md)

## Implemented Core MVP (Dark-Mode-First)

- **Bookshelf & Local Parser**: Import `.epub` / `.txt` files parsed locally via `jszip` (MIT) and persisted in IndexedDB (`Dexie.js`), with built-in sample book on first launch.
- **Immersive Reader + Docked AI Partner**: `2px` chapter progress hairline, Serif (`宋体`) / Sans (`黑体`) toggle, `A- / A+` font sizing, text selection floating bar (`摘录` / `问 AI`), and split-screen AI chat on tablet/desktop (slide-over on mobile).
- **Daily Thought Cards (Time Capsule)**: Auto-tracks daily reading words, highlights, and AI chat turns; supports one-click AI digest, manual reflection, offline read-only review, and "continue chat from this day".
- **BYOK AI & Local JSON Backup**: Direct browser-to-endpoint OpenAI-compatible chat completions, connection test, and full JSON backup export/import (`merge` or `replace`) for iPhone ↔ iPad migration.
- **Theme System**: Defaults to desaturated stepped dark mode (`#0D0D0C` / `#151413` / `#C7A87B`) with a one-click warm-paper light mode toggle.
- *(The Domino Reading Plan Wall module schema and utilities are pre-wired in `src/db/schema.ts` and `src/utils/puzzle.ts` for Phase 4 activation.)*

## Quick Start

```bash
npm install
npm run typecheck
npm run dev
```

## Push as a PR to GitHub

```bash
git checkout -b feat/core-dark-mvp
git add .
git commit -m "feat: sync dark-mode core reader, AI thinking cards, and local backup"
git push -u origin feat/core-dark-mvp
```
