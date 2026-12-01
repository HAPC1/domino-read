# DominoRead（domino-read）产品与技术规格书（v0.1）

仓库地址：[HAPC1/domino-read](https://github.com/HAPC1/domino-read)

## 1. 产品定位与商业边界

- **核心理念**：将“电子书阅读 + AI 深度对话 + 多米诺计划打卡 + 拼图揭晓大图”融合为一个有机的本地闭环，把每一天的阅读与思考沉淀为一张可随时回顾的时间胶囊卡片。
- **产品形态**：纯本地优先（Local-First）的 **iOS / Android PWA 网页应用**，响应式适配手机竖屏（如 iPhone）与平板横屏（如 iPad）。用户可通过 Safari / Chrome “添加到主屏幕”获得接近原生 App 的全屏体验。
- **零服务器与 BYOK**：无中心化后端服务器，无云端订阅成本。AI 能力采用 **BYOK（Bring Your Own Key）** 模式，由用户自行配置 `Base URL`、`API Key` 与模型名称（兼容 OpenAI / DeepSeek / Gemini / 自定义支持 CORS 的中转接口）。
- **版权与未来演进**：代码 100% 独立原创，**禁止引入 GPL 等传染性开源协议依赖**（第三方库仅限 MIT / Apache-2.0 / BSD），为后续打磨动效后以**一次性买断制成品工具包**（或通过 Capacitor 封装原生 App）发布保留完整商业权利。

## 2. 核心用户流程

1. **导入与阅读**：导入本地 **EPUB** 或 **TXT** 电子书，存于浏览器 IndexedDB。阅读器支持流式排版、暗色/浅色主题、字号调节与阅读进度持久化。
2. **有机记录与 AI 对话**：阅读过程中自动统计当日已读字数；划选正文可一键高亮、记笔记或发起侧边/底部抽屉 AI 对话（自动携带当前选区与上下文）。
3. **每日多米诺积攒**：
   - 每个阅读计划固定**每天最多积攒 1 块多米诺骨牌**（按自然日 `YYYY-MM-DD` 绑定）。
   - 达成用户自定义的每日门槛（例如：当日阅读满 1500 字，或产生至少 1 条 AI 思考，或勾选其他自定义习惯维度）后，当天骨牌自动点亮为草稿态（`draft`）。
   - 点击“AI 提炼封存”后，调用已配置 LLM 将当天摘录与 AI 对话浓缩为一句话核心标题与要点，连同原始对话快照一并落盘为封存态（`sealed`），同时允许用户微调正面文案。
4. **断签与按字数补签**：
   - 若某日未达成打卡门槛，对应格子标记为暗牌（`missed`）。
   - 后续阅读超出当日正常门槛的**额外已读字数**会自动计入“补签字数池”（`makeupWordPool`）；每攒满用户设定的单次补签字数（默认如 3000 字），即可手动解锁并点亮 1 块暗牌。
5. **拼图流与大图揭晓**：
   - 新建计划时支持预设网格（7 天 `1×7`、21 天 `3×7`、30 天 `5×6`、60 天 `6×10`）或自定义 `行 × 列`。
   - 背面样式支持二选一：**整图切片拼图**（上传一张大图按网格自动切片）或**自由定色/定图**（每块单独定制背景色或图片）。
   - 采用**拼图流**节奏：每点亮 1 块即可翻面查看该块背面局部切片；当计划内全部格子点亮后，解锁**“一键多米诺级联推倒”**仪式动画，按序翻转呈现完整大图。
6. **点击卡片回顾（本地时间胶囊）**：
   - 点击任意已点亮卡片，弹出只读回顾抽屉，展示当日关联书目、阅读字数、高亮摘录与完整 AI 对话快照（全部来自本地 IndexedDB，不依赖远程服务器，永久可查）。
   - 提供“基于此日思考开启新对话”入口，将历史快照摘要注入新会话上下文，既支持延伸思考又不污染原始历史记录。

## 3. 本地数据模型（IndexedDB / Dexie.js）

所有数据与电子书文件均存储在本地 IndexedDB 数据库 `DominoReadDB` 中。结构设计保持与 SQLite 强映射，便于未来封装原生 App 时平滑迁移。

| 表名 | 用途 | 核心字段与索引 |
| :--- | :--- | :--- |
| `books` | 本地电子书与进度 | `id` (PK), `title`, `author`, `format` (`epub` \| `txt`), `fileBlob` (Blob), `coverDataUrl`, `totalChars`, `lastCfiOrOffset`, `updatedAt`, `deletedAt` |
| `reading_plans` | 多米诺阅读计划 | `id` (PK), `title`, `gridRows`, `gridCols`, `totalTiles`, `revealMode` (`puzzle_image` \| `custom_per_tile`), `coverImageDataUrl`, `dailyWordThreshold`, `makeupWordThreshold`, `makeupWordPool`, `dimensionsJson`, `status` (`active` \| `completed`), `createdAt`, `updatedAt`, `completedAt` |
| `domino_tiles` | 单块多米诺骨牌 | `id` (PK), `[planId+tileIndex]` (复合唯一索引), `planId`, `tileIndex`, `dateKey` (`YYYY-MM-DD`), `status` (`locked` \| `missed` \| `draft` \| `sealed`), `completedDimensionsJson`, `customBgColor`, `customImageDataUrl`, `isFlipped`, `createdAt`, `updatedAt` |
| `daily_thought_snapshots` | 每日思考卡片快照 | `id` (PK), `tileId` (索引), `dateKey` (索引), `bookIdsJson`, `readingWords`, `readingSeconds`, `headline`, `highlightsJson`, `aiSummary`, `aiChatSnapshotJson`, `userReflection`, `createdAt`, `updatedAt` |

## 4. 核心算法与关键技术规范

### 4.1 无损大图切片（零物理裁图）

为避免在手机端裁剪并保存数十张碎片图造成内存暴涨，前端统一只存储一张压缩后的原图，在卡片背面通过 CSS 计算局部偏移：

- 设网格为 `rows` 行 × `cols` 列，当前卡片索引 `i`（从 `0` 开始）：
  - `row = Math.floor(i / cols)`
  - `col = i % cols`
- 卡片背面样式：
  - `background-image: url(coverImageDataUrl)`
  - `background-size: ${cols * 100}% ${rows * 100}%`
  - `background-position-x: ${cols > 1 ? (col / (cols - 1)) * 100 : 50}%`
  - `background-position-y: ${rows > 1 ? (row / (rows - 1)) * 100 : 50}%`
- 上传原图时在 Canvas 端按目标网格宽高比（`cols : rows`）居中裁切（`object-cover` 语义）并限制最大边长（如 `1600px`，JPEG/WebP 质量 `0.85`），兼顾清晰度与 IndexedDB 体积。

### 4.2 多米诺级联翻转与 iOS 音效补偿

- **级联翻转**：每张卡片使用 `perspective: 1000px` 与 `transform-style: preserve-3d`，通过 `rotateY(180deg)` 切换正反面；触发“一键推倒”时按 `tileIndex * 40ms` 递增 `transition-delay`（后续阶段可升级为物理多米诺倒牌动效）。
- **音效补偿**：iOS Safari 不支持网页 `navigator.vibrate`，使用 **Web Audio API** 在每次翻转触发极短促的木质/骨牌碰撞合成音（提供静音开关），提升倒牌节奏感。

### 4.3 字数统计与补签状态机

- **字数增量统计**：TXT 按当前视口/分页切分块的真实字符数增量统计；EPUB 按章节文本节点阅读位置变化估算增量（去重防重复刷字，同一段落重复回看只计一次）。
- **每日结算规则**：
  - 当 `todayWords >= dailyWordThreshold`（或满足其他已勾选维度），当天 `domino_tile` 转为 `draft`（点亮）。
  - 超出 `dailyWordThreshold` 的部分（`overflow = todayWords - dailyWordThreshold`）实时累加到计划的 `makeupWordPool`。
  - 当存在 `status === 'missed'` 的历史暗牌且 `makeupWordPool >= makeupWordThreshold` 时，允许用户点击指定暗牌消耗 `makeupWordThreshold` 完成补签并解锁该块切片。

### 4.4 本地完整备份包（防 iOS 清缓存 & 手机/平板互导）

- 导出格式：单文件 JSON（`domino-read-backup-YYYYMMDD.json`），包含 `schemaVersion`、`exportedAt`、`reading_plans`、`domino_tiles`、`daily_thought_snapshots`、AI 配置（默认脱敏或由用户勾选是否含 API Key）及计划大图（不含超大电子书原文件，电子书仅存元信息，避免备份包臃肿）。
- 导入策略：支持“覆盖恢复”与“按 ID 合并”，满足 iPhone 与 iPad 间通过 AirDrop / iCloud 文件快速迁移。

## 5. 分阶段开发路线图

| 阶段 | 目标 | 验收标准 |
| :--- | :--- | :--- |
| **Phase 1（当前脚手架）** | 工程初始化、IndexedDB Schema、切片算法、备份导入导出、基础路由 | `npm run build` 通过，核心工具函数与数据库层可正常读写 |
| **Phase 2（轻阅读器）** | EPUB / TXT 导入、流式阅读、划词高亮、字数增量统计 | 手机与平板视口下可顺畅导入阅读并实时累计当日字数 |
| **Phase 3（AI 与卡片封存）** | BYOK AI 设置页、阅读页划词对话抽屉、每日思考卡片 AI 提炼与只读回顾 | 完成一次完整对话并生成不可变历史快照卡片 |
| **Phase 4（多米诺计划与动效）** | 计划向导、断签与字数补签流、拼图流翻面、满格级联推倒与音效 | 完成从建计划、补签到满格推倒揭晓完整大图的全部交互 |
| **Phase 5（视觉精修与产品化）** | 卡片正反面美学打磨、物理级联倒牌动效、Capacitor 封装买断制 App 包 | 达到可独立分发的成品体验 |
