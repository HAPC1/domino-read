# DominoRead（domino-read）产品与技术规格书（v0.2）

> **版本状态**：本规格书为 v0.2 的产品设想；仓库实际交付版本为 `v1.5.0`（见 `README.md`）。

仓库地址：[HAPC1/domino-read](https://github.com/HAPC1/domino-read)

## 1. 产品定位与核心心智模型

- **核心定位**：纯本地优先（Local-First）、零 GPL 依赖的 **iOS / Android PWA 阅读与思考空间**，采用 **BYOK（自带模型密钥）** 模式，保留未来打磨后作为**一次性买断制成品工具包**的完整商业权利。
- **底层心智模型（单事件流 + 双视图投影）**：
  - 所有阅读、划线与 AI 对话均作为统一事件流落盘本地 IndexedDB，避免“两份数据不同步”。
  - **内容线（书维度）：拼图 → 书末总结与尾页插画**。**拼图（Puzzle）** = 围绕同一本书的**一次有主题的对话/思考单元**（不是每一轮问答）；全书读完后，所有拼图按章节/主题聚类，结合全书 RAG 生成**可编辑的书末大总结**与**尾页（终章）插画**。
  - **时间线（计划维度）：骨牌 → 推倒完成**。**骨牌（Domino）** = **同一自然日内跨书聚合的所有拼图切片**，带日期、计划第几天与投入时长；设定 N 天计划即有 N 块骨牌，达成后触发**推倒仪式**，回放时间线并封存为“时间记录回放 + 阅读知识册”。

## 2. 三层本地 RAG 架构（防污染与可溯源）

为避免把日常闲聊直接塞进书库索引污染检索，RAG 严格分为三层隔离集合：

| 层级 | 存储内容与粒度 | 写入时机 | 检索用途与约束 |
| :--- | :--- | :--- | :--- |
| **1. 书 RAG（静态知识源）** | 章节、段落、位置/页码锚点、BM25 分词索引与可选向量 | 导入 EPUB / TXT 后在 Web Worker 后台异步建立 | 仅用于回答书内事实与定位原文引用 |
| **2. 对话记忆 RAG（拼图单元）** | 以**拼图（Puzzle）**为单位：用户原话锚点、AI 回答摘要、1–3 条关键洞察、原文引用与位置、主题标签、情绪/难度、所属书/章节/骨牌、Embedding | 一次主题对话结束时（话题切换/点击保存为拼图/超时自动归档）通过“滚动摘要 + 主题拼图”压缩写入 | 回答“我以前怎么想”、跨书观点碰撞与书末总结聚类 |
| **3. 用户 RAG（个人画像）** | 稳定阅读偏好、当前在读书状态、长期认知标签与历史观点摘要 | 每日骨牌结算或显式偏好更新时异步提炼 | 仅用于个性化表达与启发提问，**严禁作为书内事实来源** |

- **问题路由与来源标注**：提问时先路由（书内事实 → 书 RAG；历史思考 → 对话记忆 RAG；偏好背景 → 用户 RAG；混合问题 → 多路召回 + 重排），AI 回答必须显式标注来源（`来自原文` / `来自你过去的想法`）并附带可点击跳转的原文锚点。

## 3. 核心数据模型（IndexedDB / Dexie.js）

| 表名 | 用途 | 核心字段与索引 |
| :--- | :--- | :--- |
| `books` | 本地电子书与阅读位置 | `id` (PK), `title`, `author`, `format` (`epub` \| `txt`), `chapters`, `totalChars`, `lastChapterIndex`, `readChunkIds`, `ragStatus`, `updatedAt`, `deletedAt` |
| `book_chunks` | 书 RAG 切片与检索索引 | `id` (PK), `bookId` (索引), `chapterIndex`, `text`, `anchor`, `tokens`, `embedding` (可选) |
| `puzzles` | 主题拼图（内容线最小单元） | `id` (PK), `bookId` (索引), `dateKey` (索引), `chapterIndex`, `topicTitle`, `userAnchorQuote`, `aiSummary`, `insights` (1–3 条), `citations`, `tags`, `rawChatTurns`, `embedding`, `createdAt`, `updatedAt` |
| `reading_plans` | 多米诺时间计划 | `id` (PK), `title`, `totalDays`, `dailyWordThreshold`, `allowRestDays`, `status` (`active` \| `completed`), `createdAt`, `updatedAt`, `completedAt` |
| `domino_tiles` | 日骨牌视图（时间线投影） | `id` (PK), `[planId+tileIndex]` (唯一), `planId`, `tileIndex`, `dateKey`, `status` (`locked` \| `rest` \| `missed` \| `lit` \| `sealed`), `puzzleIds` (关联当日拼图), `readingWords`, `readingSeconds`, `dailyDigest`, `isToppled`, `updatedAt` |
| `user_memory` | 用户 RAG 稳定画像与偏好 | `id` (PK), `category`, `content`, `sourcePuzzleIds`, `updatedAt` |

## 4. 关键交互与防负罪感设计

- **话题结束 → 拼图**：阅读页侧边/底部 AI 聊天回答带可点击原文引用；当一个话题告一段落，轻提示“保存为拼图”（支持自动提炼后微调编辑，始终保留原始对话展开入口防压缩丢失信息）。
- **书末总结与尾页插画**：全书读完后触发聚类总结，所有结论必须附带拼图与原文引用且允许用户编辑；生成的总结可作为书籍尾页（终章）插画展示与导出。
- **无负罪感骨牌计划**：每天的骨牌自动聚合当日所有拼图；支持预设休息日、断签后用超额阅读字数补记或合并记录，不强制连续打卡惩罚；最后一天达标后一键“推倒”，回放骨牌时间线并生成《阅读拼图册》与《时间记录》。

## 5. 分阶段开发优先级（MVP → 完整版）

| 阶段 | 核心范围 |
| :--- | :--- |
| **P0（当前核心闭环）** | 本地 EPUB/TXT 导入、书 RAG（Worker 切片 + BM25/向量检索）、阅读页聊天带原文引用、话题结束生成拼图、日骨牌聚合、计划天数与完成推倒 |
| **P1（双轨深化）** | 用户 RAG（个人画像与历史观点检索）、书维度拼图墙（按章节/主题浏览）、可编辑书末总结、骨牌时间轴回放、JSON 本地备份恢复 |
| **P2（美学与扩展）** | 尾页插画生成、多书联动与主题聚类可视化、纪念册/长图导出分享、Capacitor 买断制原生包封装 |
