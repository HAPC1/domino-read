# DominoRead 前端任务书 v2.0（校方交付版）

> 交接对象：前端 Agent / 前端工程师。**后端（`backend/`）已由后端侧完成 v2.0.0 整改**（含测试与部署模板），本任务书只列前端（`src/`、`admin-platform/`、`tests/`、文档）需要落地的改造。
> 必读：`SPEC.md`（宪法 v0.3）、`docs/PRD-v2.0.md`、`AGENTS.md`；背景与裁定台账：`domino-read-architecture-review/ledger.md`（在工作区）。
> 代码基线：当前分支 `feat/v1.8`（后端 v2.0.0）。完成全部 P0 后把 `package.json`（已改 2.0.0）与前端改动一起提交。

## 0. 三条总原则（所有改动的裁判尺）

1. **冲突绝不静默覆盖**：任何版本不一致 → 弹人工二选一，无自动合并、无自动拉取覆盖、无「智能合并」按钮。
2. **面向 10 岁小孩设计**：少让用户做判断、非必要判断系统托管；不向用户暴露 `rev / 快照 / MB / BYOK / Magpie` 等工程术语。
3. **可移植**：不写死测试域名/端口/内部名称；限额来自后端 `GET /api/v1/auth/config` 的 `limits`。

## 1. 后端已就绪的契约（直接调用，不要改后端接口形状）

| 能力 | 契约 |
|---|---|
| 限额单一来源 | `GET /api/v1/auth/config` 新增 `limits: { max_book_bytes, max_snapshot_bytes, max_user_content_bytes, ai_max_tokens_cap }`。**前端的 50MB/16MB/5GB 常量改为从这里读**（本地缓存 + 缺省回退）。 |
| AI 按轮次计次 | `POST /api/v1/ai/chat` 请求体支持可选 `turn_id`（4–64 位 `[A-Za-z0-9_-]`）。**同一轮用户提问的所有模型调用（主对话、JSON 修复、提炼等）传同一个 `turn_id`**；不传 = 按请求计（兼容旧客户端）。 |
| 删除云端书正文 | `DELETE /api/v1/books/{book_id}/content` → `{ok:true, deleted:number}`，需 Bearer。回收站「彻底清理」时调用。 |
| 安全头 | 所有 API 响应已带 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Content-Security-Policy: frame-ancestors 'none'`（无需前端处理）。 |
| 登录限速 | 后端已改「IP+用户名」双桶（校园网 NAT 友好），前端无需改动；429 仍返回 `AUTH_RATE_LIMITED` + `retry_after_sec`。 |
| 健康检查 | `GET /api/v1/health` → `version: "v2.0.0"`。 |

后端**不会**做快照合并/自动替换；冲突处理完全由前端按本任务书实现。

---

## 2. P0 任务（阻断级，时长/优先级最高）

### T1 · 冲突收口：只保留人工二选一（对应 L4-01）
**现状**：`App.tsx` 的 `runForegroundCloudSync` 在 `hasLocalChanges && remote.cloud_rev > 0` 时**自动调用 `mergeCloudAndLocalAndUpload()`** 并 toast「已自动合并跨设备数据」；`CloudConflictModal` 还有「智能合并双方」按钮。
**要求**：
- 删除所有 `mergeCloudAndLocalAndUpload` 的自动调用（`App.tsx` 第 130–180 行附近的自动合并分支）；遇到 `remote.cloud_rev !== cloud.syncedRev` 且本机非空/有改动时，**只调用 `setCloudHasConflict(true)` 弹 `CloudConflictModal`**，由用户选「云端覆盖本地」或「本地覆盖云端」。
- `CloudConflictModal`：**删掉「智能合并」按钮**，只留两个选项 + 取消；保留顶部人话摘要与推荐态高亮；按钮文案建议「用云端覆盖本机（本机数据会被替换）」「用本机覆盖云端（云端数据会被替换）」，确认前用 10 岁小孩能懂的一句话说明后果。
- 删除 `services/syncMerge.ts`（及 `mergeCloudAndLocalAndUpload`）；清理引用与 `phase34-sync-and-backup.test.ts` 里 union-merge 断言（改为测冲突弹窗选择逻辑/或删除合并用例）。
- SSE/visibility/online 触发同步时同样遵守：不自动合并、不自动覆盖。
- **验收**：两个设备分别改数据 → 后上传者看到冲突弹窗；点任一侧成功后数据一致。

### T2 · 单机本地数据登录已有云账号，绝不能静默覆盖（L4-02）
**现状**：本地写入只在 `cloud.loggedIn` 时置 `cloudPending`（`App.tsx:230/241`）；本地单机攒的书登录一个已有存档账号 → `hasLocalChanges=false` → 走「自动全量拉取」clear+bulkPut 覆盖本地。
**要求**：
- 登录成功（`CloudLoginModal`）后：若**本机非空**（books/puzzles/plans/canvas/highlights 任一 >0）且 `meta.cloud_rev > syncedRev`（含 `syncedRev=0`）→ 必须标记冲突并弹二选一（不自动拉取）；只有本机为空才可自动拉取。
- `runForegroundCloudSync` 里也加同一保护：`localEmpty` 计算应包含 highlights/canvas/memories；只要「本机有数据且版本不一致」→ `setCloudHasConflict(true)`，不得自动 pull/merge。
- `CloudLoginModal` 首传逻辑只在 `cloud_rev === 0` 时触发（保持不变）。
- **验收**：单机模式存 3 本书 → 登录一个已有云存档账号 → 出现冲突弹窗（不是静默替换）。

### T3 · 上传超限：自动瘦身重试 + 简单提示（L4-03 / L6-01 / L7-02）
**现状**：`App.tsx:203` `if (prepared.overBudget) return;` 静默结束，pending 永挂；`cloudSync.ts:1008` 文案仍写「8 MB 上限」，`cloudSync.ts:42` 常量 `MAX_SNAPSHOT_BYTES=16MB`，`domino-cloud.ts:846` `slimPayload` 默认 6MB——三处不一致。
**要求**：
- 上限统一从 `/auth/config.limits.max_snapshot_bytes` 读取（缺省 16MB），删掉本地重复硬编码与所有「8 MB」旧文案/注释。
- `buildPreparedCloudSnapshot` 超限时**自动再瘦身重试**一次（剥非必要大字段：封面/自定义图/长摘要；注意保留书正文 key）；仍超限 → 不静默：弹简单提示（不用 MB 术语，如「这次内容太多，没能上传」）+ 一个「清理大图片」按钮（跳设置或直接执行清理入口）。
- 设置页云同步区「待同步」状态对超限要有解释。
- **验收**：构造超限数据 → 看到提示或自动重试成功；不再出现「pending 永久卡住无反馈」。

### T4 · 删除统一软删 + 回收站 + 彻底清理（Q3/L2-05/L4）
**现状**：books 有 `deletedAt` 却硬删；`deleteBookAndCleanup` 不清理该书 puzzles、每日卡片 highlights、云端 `book_contents`；`deletePuzzleAndUnlinkDomino` 硬删；readingPlans 软删/归档混用。
**要求**：
- 统一规则：**所有用户删除动作 = 写 `deletedAt`（软删）**，进入「回收站」。
- 回收站入口：设置页「数据与账号」或备份管理区加「回收站」（列出已删书/拼图/计划/卡片，支持恢复 / 彻底删除 / 清空回收站）；全部文案用大白话。
- **彻底清理（purge）**：硬删实体并级联：书 → 该书 puzzles、该书 highlights（T5 新表）、canvas 引用、`DELETE /api/v1/books/{id}/content`（在线时）清云端正文；拼图 → 从 dominoTiles.puzzleIds 摘除、关联 canvas 节点软删/标记、userMemories 来源清理（沿用现有语义）。
- 每处删除确认弹窗写清将删数量（拼图 N 块、划线 M 条），10 岁小孩能看懂。

### T5 · 每日卡片封存语义 + 划线独立实体（Q2/L2-04）
**现状**：`dailyThoughtSnapshots.highlights` 数组承载所有划线；`saveSnapshotDetail` 不校验已 sealed；`appendHighlight` 不阻止已封存日期追加；高亮按日归属但寄宿卡片。
**要求**：
- 新增 Dexie 表（Dexie `version(6)`）：`highlights`（`id, bookId, dateKey, createdAt, deletedAt`，字段沿用 `HighlightItem` + `dateKey` + `deletedAt`）；把现有 `dailyThoughtSnapshots[].highlights` 迁移进新表（幂等迁移，保留日期）。
- 卡片渲染：按 `dateKey` 从 `highlights` 表查当日摘录（读路径改这里）；`appendHighlight` 写新表；`removeHighlightFromSnapshot` 改为软删。
- 封存规则：**`sealed` 后只冻结 `headline / aiSummary / userReflection`**；在 `saveSnapshotDetail` 加守卫：已 sealed 的卡片再次提交上述三字段的修改要拒绝（或 UI 置灰只读）；`sealed` 后可继续新增划线（写 highlights 表，卡片显示会自然更新）。
- 导出/备份/云快照：`highlights` 表纳入快照与备份（并把旧的卡片内数组视为兼容读取）。
- 更新相关前端测试（W3C 锚点、备份导出恢复 9→10 表）。

### T6 · 快照契约三处修补（Q5 / L2-02 / L2-06 / L2-07）
- **`schemaVersion`**：`buildPreparedCloudSnapshot` 的 payload 加 `schemaVersion: 2`（定义常量 `SNAPSHOT_SCHEMA_VERSION=2`）；拉取时对旧包（无版本）做兼容归一化；本地 `BackupPayload.schemaVersion` 同步递增并更新 `BACKUP_SCHEMA_VERSION`（兼容读旧值）。
- **快照表清单唯一化**：`SNAPSHOT_TABLES` 一处定义（含 `canvasNodes/canvasEdges/canvasStrokes` + 新 `highlights`），`domino-cloud.ts` 与 `cloudSync.ts` 不再各写一份。
- **summary 单一口径**：删掉 `domino-cloud.ts buildSnapshot` 里的 `b.charCount` / `p?.note || p?.content` 旧算法，统一用 `cloudSync.summarize`（`totalChars`、puzzle 的 aiSummary/userAnchorQuote/insights）。`summary` 里的 notes/chars 与冲突弹窗指标一致。
- **验收**：上传的 payload 有 schemaVersion；冲突弹窗里的数字与实际一致。

### T7 · 字数幂等（Q4 / L4-05）
**现状**：`ReaderView` 靠内存 `awardedPagesRef` + `readChunkIds`（整章标记）防重，刷新后重翻未读完章节会重复计字数（并多涨补签池）。
**要求**：把已计页持久化（建议给 `books` 加 `awardedPageKeys?: string[]` 或新表 `page-credits`，Dexie v6 一并迁移），`awardCurrentPageWords` 先查持久化集合，再写；超过上限时（如 500 keys）可折叠为 chapter 完成标记。补单元测试（repository 层模拟翻页→重开→同页不重复计）。

### T8 · 同步范围：阅读技能 + 每日目标进快照（Q6 / L2-09）
- 把 `readingSkills` 与 `dailyGoal` 纳入云快照 payload（如 `settings: { readingSkills, dailyGoal }`），拉取/合并时回填 store；**外观/字号/行距、BYOK/AI 配置不进快照**（保持设备本地）。
- 在 `SPEC`/README 文档补一张同步范围表（可交后端文档或放前端 PR）。

### T9 · 新设备同步后自动重建书索引（L4-04/Q2）
- `hydrateCloudBooksAfterPull`（cloudSync.ts）完成后：对所有已拉回且 `bookChunks` 缺失的活跃书自动调用 `indexBookInBackground`（并发≤2，后台不阻塞 UI；进度可在设置/同步状态里显示「正在整理书内搜索…」）。

### T10 · AI 按轮次 `turn_id`（Q5/L4-08）
- 每次用户点击发送提问：生成一个 `turn_id`（如 `chat-${Date.now()}-${rand}`），本次提问引发的**所有**云端模型调用（`requestChatCompletion` / `requestChatCompletionStream` / 结构化修复 / 当天提炼等由该轮触发的调用）都带同一个 `turn_id`；跨轮换新 id。
- `src/lib/domino-cloud.ts` 的 `chat()` 请求体加 `turn_id`（仅云端 path；BYOK 忽略）；校验规则：4–64 位 `[A-Za-z0-9_-]`。

### T11 · 隐私明示入口（L5-08 / 宪法第 3 条）
- 在：首启模式引导、`CloudLoginModal`（云端模式）、设置页云同步区，加一个简洁的说明/链接：「云端模式下，书正文与对话会存到云端服务器，并发送给云端 AI 用于回答；不会用于训练」。
- 文案要 10 岁小孩能懂；措辞可参考（不要过度承诺，必须覆盖上面三点）。

### T12 · 管理端收口（Q3）
- 删除 `src/features/admin/AdminView.tsx`、`TabKey` 里的 `'admin'`、`App.tsx` 里的 `AdminView` 渲染、`SettingsView` 的「管理员控制台 / 进入管理后台」入口与 `AdminView` 懒加载引用；阅读器前端**不得出现任何指向管理平台的链接**。
- `admin-platform/index.html`：副标题「测试实例 · read-test.hapc.store」→ 中性（「DominoRead 管理平台」/ 从 `/api/v1/health` 取版本号）；`admin-platform/deploy.sh` 的 `admin-read-test.hapc.store` 与 `/var/www/domino-admin-test` 改为环境变量/参数（默认仅本地自检）。
- 管理平台自身功能保持（建号/配额/审计筛选/分页/改密码/删除确认等 v1.9 已有）。

---

## 3. P1 任务（重要，随 P0 一起清）

| 项 | 位置 | 要求 |
|---|---|---|
| 去「Magpie」文案 | `SettingsView.tsx:1174`「云端内置 AI（本机 Magpie 多模型）」 | 改为「云端内置 AI」等中性文案 |
| 版本号同步 | `package.json`（已改 2.0.0）、README | 与后端 v2.0.0 一致；页脚/设置版本以 `/health` 为准 |
| 限额单一来源 | `cloudSync.ts` `MAX_*` 常量、`settings` 文案 | 读 `/auth/config.limits`，删硬编码 50MB/16MB/5GB 与旧 8MB 文案 |
| 重复实现 | `utils/sanitize.ts` vs `services/syncMerge.ts`（已删）→ 保留 utils 一份；`utils/markdown.ts` vs `markdownExport.ts` `downloadMarkdownFile` 合并一份；`isRecordWithId` 一份 | 去重，统一引用 |
| 死导出清理 | `ChapterOutlinePayload`/`DailyDigestPayload`/`DistilledPuzzlePayload`/`UserPreferencesPayload`/`DexieTable`/`auditAntiSlop`/`extractBookPlainText`/`syncReadingWordsToActiveDomino` | 确认无引用后删除（或接入后保留）；`auditAntiSlop` 若测试仅用可移测试 |
| 吞错 | 47 处 `catch { // ignore }` | 对 IndexedDB/localStorage 写失败统一 `recordDiagnostic('warn', scope, msg)`，不要静默 |
| 越层依赖 | `services/ai.ts → store`（读 capabilities 拼错误文案）| 改为依赖入参或回调，不再 import store；`utils/backup.ts → db`、`utils/tabPrefetch.ts → store` 待迁出 |
| `removeHighlightFromSnapshot` | repository.ts | 改软删并配合 T5 新表 |
| 默认模型/默认目标硬编码 | `auto/deepseek-flash`、`1500` 等 | 集中常量化/从 server capabilities 默认值取 |

## 4. P2 打磨（有空再做）
- 无障碍补齐：所有图片 `alt`、颜色对比度审计、`aria-label` 覆盖。
- 低端机 3D 降级开关（`prefers-reduced-motion` 已有 CSS；再加「低功耗模式跳过 3D」设置项）。
- 回收站/冲突弹窗等新界面的 390×844 手测文案复读（10 岁小孩测试）。

## 5. 测试要求（与代码一起提交，必须）
- 必改：`tests/phase34-sync-and-backup.test.ts`（移除 union-merge 断言；新增冲突选择语义测试/或删除合并测试）；`tests/cloud-sync.test.ts`（slim/limits 从 config 读取、schemaVersion、summary 口径）；`tests/cloud-book-import.test.ts` 若受表清单影响。
- 必增（建议 `tests/v20-sync-safety.test.ts`）：
  1. 本地非空 + 云端 rev≠syncedRev → 判定为冲突，不进入自动 pull；
  2. `hasLocalChanges` 判定含 highlights/canvas；
  3. overBudget 触发提示回调；
  4. 已计页幂等（模拟翻页）；
  5. 快照 payload 含 `schemaVersion` 与唯一表清单（含 canvas/highlights）；
  6. `highlights` 表迁移 + 按日查询 + sealed 卡片冻结三字段；
  7. `readingSkills`/`dailyGoal` 进快照、外观不进。
- 全量检查：`npm run typecheck`、`npm test`、`npm run build` 必须全绿（CI 现已在所有分支跑前端+后端+零 GPL 扫描）。
- 手测：390×844 / 1024×768 各关键流程（冲突、回收站、封存、登录已有云账号）。

## 6. 交接与协调
- 后端文件**不要改**（`backend/app.py`、`schema.py`、`manage.py`、`tests/`）；如确实需要新接口/字段，提给后端负责人，不要在前端绕过契约。
- `SPEC.md` / PRD / AGENTS 已按裁定更新；前端行为必须与 `SPEC.md` 一致（尤其宪法 9 条 + 10 岁小孩原则）。
- 完成后把改动提交到 `feat/v1.8` 并说明与 `docs/PRD-v2.0.md` 验收项的对应关系。
- 参考：评审台账 `domino-read-architecture-review/ledger.md`（L2–L7 全部发现与裁定）。

## 7. 完成定义（DoD）
- [ ] T1–T12 全部完成，并由测试/手测覆盖上述「验收」。
- [ ] 没有自动合并、「智能合并」按钮、自动拉取覆盖；没有 `AdminView`/管理入口；没有 `Magpie`/`read-test.hapc.store` 硬编码；限额来自 `/auth/config.limits`。
- [ ] `npm run typecheck && npm test && npm run build` 通过；CI（前端+后端+许可）全绿。
- [ ] 提交信息注明 v2.0.0；`docs/PRD-v2.0.md` 验收清单逐项打勾。
