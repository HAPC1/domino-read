# DominoRead (`domino-read`) · v2.0.0

Local-first PWA e-book reader (EPUB / PDF / TXT) with a personal cloud AI partner & BYOK support, immutable daily thought cards, domino reading plans, an infinite inspiration canvas, and personal cloud snapshot sync.

- **Repository**: https://github.com/HAPC1/domino-read
- **Product & Technical Spec (Constitution v0.3)**: [`SPEC.md`](./SPEC.md)
- **PRD v2.0**: [`docs/PRD-v2.0.md`](./docs/PRD-v2.0.md)
- **Frontend Taskbook v2.0**: [`docs/FRONTEND-TASKBOOK-v2.0.md`](./docs/FRONTEND-TASKBOOK-v2.0.md)
- **Agent & Contributor Guidelines**: [`AGENTS.md`](./AGENTS.md)

## v2.0.0 — 校方交付版（宪法 v0.3 重写）

- **产品定位改为「面向学校 AI 平台的读书工具」**：本地单机 / 云端账号双模式由前端首启引导；原个人站 `read.hapc.store` 不动；交付 GitHub 代码给校方部署人员。
- **后端整改（本次）**：`/auth/config` 下发 `limits`（单书/快照/用户正文/`ai_max_tokens`）；`/ai/chat` 支持 `turn_id` 按提问轮次计费；登录限速改「IP+用户名」双桶（可环境变量配置）；新增 `DELETE /books/{id}/content`；`api_tokens.expires_at` + `TOKEN_TTL_DAYS`；API 安全响应头（nosniff/X-Frame-Options/CSP frame-ancestors）；`backend/requirements.txt`；systemd 模板并发 128/内存 256M/访问日志；`scripts/check_licenses.py`；CI 全分支 + 后端测试 + 零 GPL 扫描；新增 `test_v20_backend.py`（21 项）。
- **前端改造任务**：见 `docs/FRONTEND-TASKBOOK-v2.0.md`（冲突二选一/软删回收站/划线拆出/快照 schemaVersion/字数幂等/移除 AdminView/去硬编码等）。
- **文档**：`SPEC.md` 重写为宪法 v0.3；新增 `docs/PRD-v2.0.md`、`docs/DEPLOYMENT-GUIDE.md`、`docs/FRONTEND-TASKBOOK-v2.0.md`；`AGENTS.md` 按新宪法重写；`backend/deploy/env.example` 补全。

## Admin Platform (`admin-platform/`)

Standalone admin web console (static single-file app, zero dependencies) served at **https://admin-read-test.hapc.store** — isolated from the reader and from production. It calls the test backend's `/api/v1/admin/*` via same-origin Caddy proxy and requires an admin account (`features.is_admin`): dashboard, user management (quota/suspend/reset-password/role/delete), global settings (registration, BYOK, default quotas, `allowed_models` whitelist) and read-only audit logs (last 100). Deploy with `admin-platform/deploy.sh`.

## v1.9.0 — UI/UX 评审落地（体验打磨与可访问性）

- **去术语 & 统一入口**：设置页云同步未登录态改为「登录 / 注册云端账号」按钮（复用 `CloudLoginModal`，移除旧单人「私人访问口令」表单）；界面文案不再向普通用户暴露 `rev / 基准 / BYOK` 等工程术语；AI 额度用尽文案按角色分支（普通用户提示次日重置/联系管理员）。
- **新增「阅读与外观」设置分组**：深色模式、字号、衬线/无衬线、行距、段距（与阅读器「排版」共用 store）；设置副标题改为本地优先表述；本地模式提示条关闭状态持久化。
- **引导与状态**：阅读器 & 灵感画布首次使用手势小贴士（一次性可跳过）；设置页云同步卡显示「实时同步已连接/重连中」状态点；多模型白名单选择器显示可读名称（来自 `/ai/models`）；配额文案统一为「今日剩余 N 次」；冲突弹窗顶部增加人话摘要并按新旧侧高亮推荐按钮。
- **闭环打磨**：书末总结分批生成显示「正在提炼 n/N 批…」进度；终章海报导出改为预览卡（长按保存提示 + 保存 PNG 按钮）；多米诺底部控制台常驻补签池进度条；卡片页新增卡片密度切换（宽松/紧凑）、聚合「导出」菜单与空状态 CTA。
- **可访问性**：新增 `useModalA11y`（Esc 关闭 / 焦点圈定 / 归还焦点 / aria-modal），应用于登录、模式引导、冲突、删号、后台与海报预览等弹窗；全局 `prefers-reduced-motion` 降级；管理平台弹窗加 `role=dialog`。
- **管理后台**：用户列表分页（每页 50）、搜索 300ms 防抖、审计日志动作中文化与筛选/搜索、顶栏「修改密码」、删除用户需输入用户名确认；后端新增 `POST /api/v1/admin/users`（管理员直接建号，写 `create_user` 审计）。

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
