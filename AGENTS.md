# AGENTS.md — DominoRead 开发协作规范

本文档面向参与 [HAPC1/domino-read](https://github.com/HAPC1/domino-read) 开发的 AI Coding Agents 与开发者。在修改或新增代码前，请先阅读同目录下的 `SPEC.md`。

## 1. 不可妥协的架构红线

1. **纯本地优先（Local-First），零后端依赖**：所有业务数据、阅读进度、每日思考快照与计划大图必须持久化在本地 IndexedDB（`Dexie.js`），严禁引入必须依赖自建后端服务器的功能。

2. **商业许可安全（严禁 GPL 依赖）**：本项目未来可能以买断制成品工具包形式分发。**禁止引入任何 GPL / AGPL / LGPL 协议的依赖包或源码**，所有新增依赖必须为 `MIT`、`Apache-2.0`、`BSD` 或 `ISC` 许可。

3. **BYOK（用户自带模型密钥）**：AI 请求直接由前端发往用户配置的 `baseUrl`（OpenAI 兼容格式 `/chat/completions`），不得硬编码任何密钥或绑定单一厂商。

4. **移动与平板优先（iOS Safari 兼容）**：默认同时面向 iPhone 竖屏（`390px`）与 iPad 横屏（`1024px+`）做响应式布局；所有交互必须兼容触摸手势与安全区域（`env(safe-area-inset-*)`）。

5. **历史卡片不可变快照**：每天封存的 `daily_thought_snapshots` 必须完整保存当日摘录与 AI 对话 JSON，点击卡片始终离线可读，不依赖实时 AI 会话状态。

## 2. 技术栈与目录约定

* **核心栈**：React 19 + TypeScript（`strict: true`）+ Vite + Tailwind CSS + Dexie.js + Zustand。

* **推荐目录结构**：

  * `src/types/`：全局 TypeScript 类型定义（`domino.ts` 等），所有模块共享，禁止重复定义接口。

  * `src/db/`：Dexie.js 数据库声明、版本迁移（`schema.ts`）与数据访问层。

  * `src/utils/`：纯函数工具（大图切片计算 `puzzle.ts`、备份包导出导入 `backup.ts`、字数统计与日期工具）。

  * `src/services/`：外部交互层（OpenAI 兼容流式/非流式 AI 客户端 `ai.ts`、Web Audio 骨牌音效）。

  * `src/features/reader/`：EPUB / TXT 导入、渲染、划词与字数增量追踪。

  * `src/features/domino/`：多米诺计划管理、网格拼图墙、单卡正反面与级联翻转动画、补签逻辑。

  * `src/features/cards/`：每日思考卡片详情抽屉、历史快照只读视图与“基于此日续聊”入口。

  * `src/features/settings/`：BYOK AI 配置、打卡/补签门槛配置、备份包导出与恢复。

## 3. iOS Safari / PWA 开发避坑守则

* **存储持久化**：不要把大图或电子书存进 `localStorage`（5MB 上限且同步阻塞），一律存进 IndexedDB；上传大图前必须在 Canvas 压缩至最长边 `<= 1600px` 并按网格比例裁切。

* **禁止依赖震动 API**：iOS Safari 不支持 `navigator.vibrate`，多米诺翻牌反馈统一使用 Web Audio API 轻量合成音，且须在用户手势事件后初始化 `AudioContext`。

* **防误触与安全区**：顶部导航和底部 TabBar 必须预留 `safe-area-inset-top` / `safe-area-inset-bottom`；阅读器划词弹窗需做视口边界防溢出。

* **AI 跨域与超时**：`src/services/ai.ts` 必须清晰捕获 CORS 错误与超时，并给出可操作的中文提示（例如提示用户检查 Base URL 是否支持浏览器跨域）。

## 4. 数据变更与迁移纪律

* 修改 IndexedDB 表结构时，必须在 `src/db/schema.ts` 中递增 Dexie `version(N)`，禁止破坏性地直接改动已发布的旧版本索引。

* 所有核心实体保留 `createdAt`、`updatedAt`（毫秒时间戳）及可选 `deletedAt`（软删除），并同步更新 `src/utils/backup.ts` 中的 `BACKUP_SCHEMA_VERSION` 与兼容逻辑。

## 5. 代码风格与提交前验收清单

* 保持视觉与交互组件解耦：卡片正反面视觉样式集中封装在独立组件中，方便后续迭代审美与物理动效而不改动业务数据层。

* 每次提交 PR / Commit 前必须完成以下检查：

  1. `npm run typecheck`（`tsc --noEmit`）零报错。

  2. `npm run build` 生产构建成功，无未处理警告。

  3. 在 `390×844`（手机竖屏）与 `1024×768`（平板横屏）视口下验证布局无横向溢出。

  4. 验证备份 JSON 导出后清空 IndexedDB 再导入，计划、大图与每日思考快照能 100% 完整恢复。