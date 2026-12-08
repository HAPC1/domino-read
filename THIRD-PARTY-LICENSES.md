# Third-Party Open Source Licenses

DominoRead strictly adheres to permissive commercial-safe open-source licenses (`MIT`, `Apache-2.0`, `BSD`, `ISC`, `Zlib`). No GPL-only, AGPL, or LGPL dependencies are used.

## Dual-Licensed Dependency Election

- **`jszip`** (`^3.10.1`): Dual-licensed under `(MIT OR GPL-3.0-or-later)`.
  - **DominoRead explicitly elects the `MIT` license** for all distribution and commercial usage.
  - Its transitive compression dependency `pako` is licensed under `(MIT AND Zlib)` (both permissive licenses).

## Core Runtime Dependencies

- `react`, `react-dom`, `zustand`, `three`, `motion`, `zod`, `p-retry`, `minisearch`, `@tanstack/react-virtual`: `MIT`
- `dexie`, `pdfjs-dist`, `diff-match-patch`: `Apache-2.0`
- `lucide-react`: `ISC`

## Development & Test Dependencies

- `fake-indexeddb`: `Apache-2.0`
- `vite`, `vite-plugin-pwa`, `tailwindcss`, `@vitejs/plugin-react`, `@types/*`: `MIT`
- `typescript`: `Apache-2.0`
