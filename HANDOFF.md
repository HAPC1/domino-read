# DominoRead（domino-read）项目背景与交接任务书（v0.2）

> **版本状态**：本仓库当前为 `v1.5.0`（1.1.4 前端 + 1.2.0 后端整合版，见 `README.md`）。以下为项目最初的任务书，保留作背景参考；实际交付以 README 与 `backend/README.md` 为准。

- **GitHub 仓库**：[HAPC1/domino-read](https://github.com/HAPC1/domino-read)（Public）
- **关联参考项目**：[codedogQBY/ReadAny](https://github.com/codedogQBY/ReadAny)（仅作早期灵感调研，代码零复用）
- **当前状态**：已完成架构升级定稿（`SPEC.md` v0.2）与暗黑模式核心阅读 UI 原型；代码包 `domino-read-starter.zip` 已同步最新文档与基础阅读代码，待推送建 PR 并按新架构落地 P0。

## 1. 项目背景与核心心智模型

1. **为什么独立自研（零 GPL + 零服务器）**
   - 参考项目 [ReadAny](https://github.com/codedogQBY/ReadAny) 采用 `GPL-3.0` 协议；为保留未来以**一次性买断制成品工具包**或独立 App 分发的商业权利，本项目全栈从零编写，严禁任何 GPL/AGPL/LGPL 依赖。
   - 形态为纯本地优先（Local-First）的 **iOS / Android PWA**，适配手机竖屏与平板横屏，AI 能力采用 **BYOK（自带 API Key）** 直连。
2. **核心心智模型：单事件流，两套投影**
   - **内容线（书维度）：拼图（Puzzle）→ 书末总结与尾页插画**。拼图是一次有主题的对话/思考单元（非每轮问答）；全书读完后，所有拼图聚类生成可编辑的书末大总结，作为该书最后一页的尾页（终章）插画。
   - **时间线（计划维度）：骨牌（Domino）→ 推倒完成**。骨牌是某一自然日内跨书聚合的所有拼图，带日期、计划第几天与投入时长；N 天计划对应 N 块骨牌，达成后触发“推倒”仪式，生成时间线回放与阅读知识册。
3. **三层 RAG 架构（防污染、可溯源）**
   - **书 RAG**（静态原文切片 + 位置锚点）
   - **对话记忆 RAG**（以“拼图”为单位写入，保留原话锚点、洞察、引用与原始对话展开能力）
   - **用户 RAG**（稳定偏好与历史观点，仅用于个性化，不作为书内事实来源）
   - 查询时先做问题路由与多路召回，回答必须标注来源（`来自原文` / `来自你过去的想法`）。

## 2. 当前资产清单（`domino-read-starter.zip`）

- **已就绪文档**：`SPEC.md`（v0.2 完整规格）、`AGENTS.md`（无 GPL / Local-First / iOS Safari 避坑红线）、`HANDOFF.md`（本交接书）、`README.md`。
- **已实现基础前端（暗黑模式优先 `#0D0D0C` / `#151413` / `#C7A87B`）**：
  - `BookshelfView`（本地 `.epub`/`.txt` 导入解析与进度条）
  - `ReaderView`（宋体/黑体切换、2px 进度细线、划词摘录/问 AI、平板分栏与手机抽屉）
  - `CardsView`（本地思考快照检索、AI 提炼与封存、跨日续聊）
  - `SettingsView`（BYOK 接口配置、连接测试、JSON 备份导入导出）
- **待按 `SPEC.md` v0.2 升级改造的模块**：当前代码库仍为单日快照骨架，尚未接入 **Web Worker 书 RAG 切片检索**、**话题结束生成 `Puzzle` 拼图实体** 以及 **日 `Domino` 骨牌聚合与推倒仪式**。

## 3. 接手 Agent 任务清单（按优先级执行）

### P0 · 仓库推送、构建基线与核心架构落地
- [ ] **推库建 PR**：将 `domino-read-starter.zip` 解压内容推送至 [HAPC1/domino-read](https://github.com/HAPC1/domino-read) 的新分支（如 `feat/v0.2-architecture`）并创建 PR。
- [ ] **构建校验**：执行 `npm install`、`npm run typecheck` 与 `npm run build`，修复潜在 TypeScript 严格模式报错，并在 `390×844` / `1024×768` 视口验证无横向溢出。
- [ ] **落地书 RAG（本地优先）**：在 Web Worker 中完成 EPUB/TXT 段落切片与 BM25（+ 可选 Embedding）索引，让 AI 聊天携带可点击跳转的原文引用锚点。
- [ ] **拆分 `Puzzle`（拼图）与 `Domino`（骨牌）**：在 `src/db/schema.ts` 新增 `book_chunks`、`puzzles`、`user_memory` 表；实现“话题结束保存为拼图”及“每日拼图自动聚合成日骨牌”。
- [ ] **计划天数与推倒仪式**：支持设置 N 天阅读计划（允许休息日与字数补记），满格后触发推倒动画并生成时间记录回放。

### P1 · 用户 RAG、拼图墙与书末总结
- [ ] 实现用户 RAG（阅读偏好与历史观点检索）及回答来源标注（`来自原文` / `来自你过去的想法`）。
- [ ] 新增书维度“拼图墙”（按章节/主题/时间筛选）与可编辑的“书末总结”（所有结论强制带引用，支持展开回原始对话）。
- [ ] 验证 JSON 备份包导出 → 清空 IndexedDB → 导入恢复的 100% 完整性。

### P2 · 尾页插画与成品化
- [ ] 基于书末总结标签生成/合成书籍尾页（终章）插画、阅读拼图册导出分享与主题聚类可视化。

## 4. 不可妥协的红线

1. **零 GPL 依赖**：仅限 MIT / Apache-2.0 / BSD / ISC 协议库。
2. **零后端强依赖**：全部数据与电子书存于本地 IndexedDB + JSON 备份。
3. **先建表与路由再接 UI**：严格遵守 `AGENTS.md` 中的 Dexie `version(N)` 递增迁移规范与提交前检查清单。
