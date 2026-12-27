# DominoRead（domino-read）产品与技术宪法（v0.3 · v2.0 交付基线）

> 本文件是**唯一权威的当前产品定义**（宪法）。冲突时：`SPEC.md`（本文件） > 最新 PRD（`docs/PRD-v2.0.md`） > README / 历史 PRD。
> v0.3 由 v0.2 经「先设计后实现」八层架构评审 + grill-me 裁定重写（2026-12）；旧 v0.2 内容保留在 git 历史中。
> 代码基线：`v2.0.0`。标注「待整改」的条款对应评审裁定，实施以评审台账 `domino-read-architecture-review/ledger.md` 为准。

## 0. 一句话定位

**面向学校 AI 平台的读书工具**（对外服务的多用户产品）：本地优先的 PWA 阅读与思考空间，前端首启引导用户在
**本地单机模式**（无后端）与**云端账号模式**（带后端：账号/同步/内置云端 AI/独立管理平台）之间二选一。
本版交付方式为 GitHub 代码，由校方部署人员自行修改与部署；**不得改动原个人站 `read.hapc.store`**。

## 1. 不可妥协的产品原则（宪法 9 条）

1. **定位与双模式**：一个产品、两种前后端模式（本地单机 / 云端账号），由前端首启引导区分与解释，设置中可切换。
   云端部署包含账号、云同步、内置云端 AI 与**独立管理平台**（`admin-platform`，唯一管理后台）。
2. **本地优先**：离线核心闭环（阅读 / 划线 / 拼图 / 骨牌 / 画布 / 备份）100% 可用，零后端强依赖。
3. **隐私边界**：本地模式除用户主动 BYOK 请求外**零数据出端**；云端模式须明示「书正文与对话会存云端并送入云端 AI」；
   用户数据只用于服务本人、不用于训练。
4. **数据主权与冲突**：数据默认本机、随时可导出、删云端不清本机；**冲突绝不静默覆盖**——任何不一致（双向改动、
   本机非空而云端版本不同）一律弹窗由用户**人工二选一**（云端覆盖本地 / 本地覆盖云端）。不提供自动合并与「智能合并」。
5. **BYOK 是权利**：本地模式开放 BYOK（自填 Key 只存本机、只发往用户所选端点）；云端普通用户默认使用内置云端 AI，
   BYOK 由管理员 `allow_byok` 控制；权利不剥夺，界面可降噪。
6. **核心机制**：**三层 RAG 隔离**（书 RAG / 对话记忆 RAG / 用户画像 RAG）+ **显式来源标注（可跳原文）** + **防剧透**
   为宪法级，本地与云端两条 AI 路径都必须满足——实现上由**客户端在本地索引执行检索**，云端 `/ai/chat` 为无状态透传；
   新设备同步完成后必须自动重建书索引。**无负罪感骨牌**（休息日/补记，不惩罚断签）与**每日思考卡片**
   （封存后标题/摘要/感想不可改；划线为独立实体、按日期归属显示，封存后仍可新增）保留。
7. **许可与合规**：**零 GPL/AGPL/LGPL/SSPL 依赖**硬红线；无「买断制工具包」定位。
8. **管理端治理**：独立 `admin-platform` 是云端唯一后台；阅读器前端不提供任何管理站入口；内建 `AdminView` 移除；
   共用 `/api/v1/admin/*` 契约；管理员不能删/停用/降级自己。
9. **交付治理与可移植性**：v2.0 交付校方部署人员修改部署——测试域名/端口/内部网关名/环境开关**不得硬编码**，
   部署差异走 env/配置，并附部署说明；SPEC 与 PRD 同步修订。

## 2. 可用性宪法：**面向 10 岁小孩设计**

所有功能在用户眼里尽可能简单：**少让用户做判断，非必要的判断由系统托管默认处理**。
- 默认值由系统给，高级选项收进「更多/设置」；
- 用大白话，不暴露 `rev / 快照 / MB / BYOK / 网关名` 等工程术语；
- 系统能自己处理的事（瘦身重试、索引重建、额度按轮次计、清理提示）不让用户操心；
- 每个交互先问：「10 岁小孩会不会卡在这儿？」

## 3. 架构与运行契约

### 3.1 部署形态
- 前端 PWA（React 19 + TS + Vite + Dexie + Zustand + Three.js + Workbox PWA，`/api/` NetworkOnly）。
- 后端 FastAPI 单 worker + SQLite WAL（`MemoryMax=256M` 推荐，`--limit-concurrency 128` 起），
  API 响应 `Cache-Control: no-store` + 安全头（nosniff / X-Frame-Options / CSP frame-ancestors）。
- 独立管理平台（静态单页，同源 `/api/*` 反代到同一后端）。
- 参考拓扑依赖 Cloudflare Tunnel；校方若不用 CF，TLS 由自建反代终结并在部署说明中写明。

### 3.2 数据实体（现状）
本机 IndexedDB（Dexie v5）：`books`、`bookChunks`（本地 RAG 索引，不同步）、`puzzles`、`userMemories`、
`readingPlans`（网格模型：gridRows/gridCols/totalTiles/revealMode/dailyWordThreshold/makeupWordPool…）、
`dominoTiles`（status：locked/rest/missed/draft/lit/sealed）、`dailyThoughtSnapshots`、`canvasNodes/Edges/Strokes`。
服务端 SQLite：`users`、`api_tokens`（含 `expires_at`）、`cloud_snapshots`（每人一行，`cloud_rev` + 整包 payload）、
`book_contents`（(user_id, book_id) + sha256）、`system_settings`、`ai_usage_daily`、`admin_audit_logs`。

### 3.3 同步契约（v2.0 裁定后的目标态；待整改项见评审台账）
- **整包快照**：payload 由唯一常量表清单定义（含画布三表），payload 内带 `schemaVersion`；统计 `summary` 只有一套口径。
- 版本：每用户单整数 `cloud_rev` + `expected_cloud_rev` 乐观锁；本机 `syncedRev` 为基准。
- **冲突**：一律人工二选一弹窗，绝不自动拉取覆盖、绝不自动合并。
- **上传超限**：系统自动再次瘦身（剥非必要大字段）重试；仍超限给简单提示 + 一个清理按钮。
- **删除**：统一软删除（`deletedAt`）+ 回收站，用户在设置里彻底清理（purge）；彻底清理时级联书/拼图/划线/云端正文。
- **同步范围**：阅读技能 + 每日阅读目标纳入快照；外观/字号/行距与 BYOK/AI 配置保留为设备本地状态（不写入快照）。
- **字数幂等**：已计页持久化，刷新重翻不重复计。
- **AI 计费**：按「提问轮次」计次（客户端带 `turn_id`，同一轮附带调用不重复扣）；失败自动退款并释放轮次标记。
- **登录/注册限速**：登录按「IP+用户名」桶 + 每 IP 总桶（校园网 NAT 不连坐）；注册按 IP 桶。
- **限额单一来源**：`GET /api/v1/auth/config` 的 `limits` 下发给前端（单书/快照/用户正文/ai_max_tokens）。

## 4. 三层 RAG 与防剧透
- 书 RAG：`book_chunks`（MiniSearch BM25 + 可选 Embedding），检索时 `maxChapterIndex` 硬过滤未读章节（防剧透开启时）。
- 对话记忆 RAG：`puzzles` token/embedding 检索。用户画像 RAG：`user_memories` 检索。
- 回答必须标注来源，引用可点击跳回原文；客户端做确定性 grounding 审计。
- 云端 AI：messages 由客户端拼好（含检索上下文）后经 `/api/v1/ai/chat` 透传 Magpie/兼容上游；服务端只校验长度/模型白名单/额度。

## 5. 核心数据与条款说明（稳）
- 每日卡片封存只冻结 `headline / aiSummary / userReflection`；划线独立实体按日期归属（v2.0 待整改）。
- 每日卡片 `sealed` 后：骨牌当日 `lit/draft（有活动）`→ `sealed`。
- 管理后台：用户管理（建号/配额/停用/重置密码/角色/删除）、全局配置（注册/名额/BYOK/默认配额/默认模型/`allowed_models`）、
  只读审计日志（最近 100 条）、`create_user` 等动作审计。
- 管理平台审计动作以中文展示（新建用户/更新用户/删除用户/重置密码/修改全局配置/自助注销）。

## 6. 交付与验收纪律
1. 前端：`npm run typecheck`、`npm test`、`npm run build` 全过；后端：`backend/tests/test_*.py` 全过（CI 已含）。
2. 视口 `390×844` 与 `1024×768` 无横向溢出；无障碍：弹窗 Esc/焦点圈/aria-modal、`prefers-reduced-motion`。
3. 隐私明示：云端模式在首登/设置页提供隐私说明入口（书正文上传云端 + 送入云端 AI + 不用于训练）。
4. 部署：校方按 `backend/INSTALL.md` + `docs/DEPLOYMENT-GUIDE.md` 部署；不得依赖个人站配置。
