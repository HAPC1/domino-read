# AGENTS.md — DominoRead 开发协作规范（v2.0）

本文档面向参与 [HAPC1/domino-read](https://github.com/HAPC1/domino-read) 开发的 AI Coding Agents 与开发者。
**先读 `SPEC.md`（v0.3 宪法）再动手；冲突时以 SPEC 为准。**

## 1. 不可妥协的红线

1. **本地优先（Local-First），零后端强依赖**：业务数据、阅读进度、每日思考快照、计划大图持久化在本地 IndexedDB（Dexie.js）；
   离线核心闭环必须 100% 可用；严禁引入「必须依赖自建后端」的功能。
2. **许可红线**：**严禁 GPL / AGPL / LGPL / SSPL 依赖**（无买断定位；纯合规与可维护性）。新增依赖须为 MIT / Apache-2.0 / BSD / ISC。
   提交前本地跑 `python3 scripts/check_licenses.py`（CI 也会跑）。
3. **双模式与 BYOK**：本地模式只用 BYOK（用户自填 Key 只存本机、只发往用户所选 endpoint）；云端模式普通用户默认内置云端 AI，
   BYOK 受 `allow_byok` 控制；不得在前端硬编码任何密钥。云端请求必须带 `turn_id`（同一轮提问只计一次额度）。
4. **移动/平板优先**：面向 `390×844` 与 `1024×768`；safe-area、触摸手势、`prefers-reduced-motion`、弹窗 `useModalA11y`
   （Esc/焦点圈/`aria-modal`）都是硬要求。
5. **冲突绝不静默覆盖**：任何版本不一致（双向改动 / 本机非空且云端版本不同）**必须弹人工二选一**；
   禁止自动合并、禁止自动全量拉取覆盖本地；不提供「智能合并」。
6. **每日卡片语义**：封存只冻结 `headline / aiSummary / userReflection`；划线是独立实体（按日期归属渲染），封存后仍可新增。
7. **可用性：面向 10 岁小孩设计**：少让用户做判断，非必要判断由系统托管；不向用户暴露 `rev/快照/BYOK/网关名/MB` 等工程术语。
8. **可移植性**：禁止把测试域名/端口/内部网关名/环境开关写死进代码或页面；部署差异走 env / 运行时配置（如 `GET /api/v1/auth/config` 的 `limits`）。
9. **管理端唯一**：独立 `admin-platform` 是云端唯一管理后台；阅读器前端不放任何管理站入口；`AdminView` 已移除。

## 2. 技术栈与目录约定（v2.0 实际结构）

* **核心栈**：React 19 + TypeScript（`strict`）+ Vite + Tailwind CSS + Dexie.js + Zustand + Three.js + Workbox PWA。
* **目录**（以实际为准）：
  * `src/types/`：共享类型（`domino.ts`）；不许重复定义接口。
  * `src/db/`：Dexie 声明/迁移（`schema.ts`）与数据访问层（`repository.ts`）。**只有 db 层可写 IndexedDB 表**。
  * `src/utils/`：纯函数工具（**不许 import db/store**；历史遗留的 `backup.ts`/`tabPrefetch.ts` 待迁出）。
  * `src/services/`：外部交互与编排（`ai.ts`、`rag.ts`、`cloudSync.ts`、`syncMerge.ts`(删除中)、`storageGuard.ts` 等）；
    **service 不许反向依赖 `store`**（`ai.ts` 现有一处待改）。
  * `src/features/reader/`：书廊/阅读/批注/终章拼图；`domino/`：骨牌计划与 3D；`cards/`：每日卡片/拼图库/画像/**灵感画布（暂居此处）**；
    `settings/`、`admin/`（**待移除**）、`paper/`（实体书 AI）。
  * `src/components/`：通用与领域弹窗组件。
  * `src/hooks/`：`useModalA11y` 等。
  * 后端：`backend/`（FastAPI 单 worker + SQLite WAL）。
  * 独立管理平台：`admin-platform/`（静态单页）。
  * 部署模板：`backend/deploy/`；校方部署指南：`docs/DEPLOYMENT-GUIDE.md`。
* **依赖方向**：`features/*` 之间不互相 import 内部实现；feature → services/db/store/utils/components；services → db/lib/utils/types；db → types/utils；utils 纯函数。**禁止新建越层依赖**。

## 3. 同步与数据契约（v2.0）

* 整包快照由**唯一常量表清单**定义（含 canvas 三表），payload 带 `schemaVersion`；`summary` 只有一套算法。
* 本机 `syncedRev` 与云端 `cloud_rev` 比较；上传带 `expected_cloud_rev` 乐观锁。
* 上传超限（`limits.max_snapshot_bytes` 来自 `/auth/config`）：先自动再瘦身重试；仍超限给简单提示 + 一个清理按钮，绝不静默。
* 删除统一软删（`deletedAt`）+ 回收站 + 设置里的彻底清理；彻底清理时级联拼图/划线，并调用
  `DELETE /api/v1/books/{book_id}/content` 清云端正文。
* 同步范围：阅读技能 + 每日阅读目标进快照；外观/字号/行距、BYOK/AI 配置留在本机。
* 字数计数必须幂等（已计页持久化，刷新重翻不重复计）。
* AI 请求：客户端拼 messages（含三层 RAG 检索上下文：书块 `maxChapterIndex` 防剧透 / 拼图 / 用户画像），
  云端走 `POST /api/v1/ai/chat` 并带同一轮 `turn_id`；服务端只校验长度/模型白名单/额度，不检索。
  新设备拉取后必须自动重建书索引（`indexBookInBackground`），不要等用户打开书。

## 4. iOS Safari / PWA 避坑

* 大图和电子书不进 `localStorage`，一律 IndexedDB；上传前 Canvas 压缩（最长边 ≤1600px）。
* 不依赖 `navigator.vibrate`；音效用 Web Audio 且须在用户手势后初始化。
* safe-area 变量与视口边界防溢出；SW 对 `/api/` 必须 `NetworkOnly` 并拒绝导航回退。
* API 响应 `Cache-Control: no-store`；静态资源按 Caddy 规则缓存。

## 5. 变更纪律与提交前检查

1. `npm run typecheck`、`npm test`、`npm run build` 全绿；后端 `python3 backend/tests/test_*.py` 全绿（CI 已含，所有分支触发）。
2. `python3 scripts/check_licenses.py` 通过（零 GPL）。
3. 390×844 / 1024×768 手测；无障碍（Esc/焦点圈/aria-modal/ reduced-motion）不回退。
4. IndexedDB 表结构改动：递增 Dexie `version(N)`；云端 payload 变更：递增 `schemaVersion` 并兼容旧 payload；
   `BACKUP_SCHEMA_VERSION` 同步更新并保证 export → clear → restore 100% 恢复（有测试）。
5. 新增/修改环境变量必须补进 `backend/deploy/env.example` 并有代码默认值。
6. 不写死域名/端口/版本号（版本号单一来源：`backend/app.py` 的 `VERSION` 与 `package.json` 保持一致）。
