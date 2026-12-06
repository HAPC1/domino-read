# DominoRead 前端改造交付与更新任务书（v1.1.2 + 画布/阅读器体验升级）

**分支**：`feat/core-dark-mvp`（已合并 `origin/main` `ed2730f`）  
**基线文档**：[`docs/FRONTEND-TASKBOOK.md`](./FRONTEND-TASKBOOK.md)、[`docs/FRONTEND-INTEGRATION.md`](./FRONTEND-INTEGRATION.md)  
**构建状态**：`npm run typecheck` 通过（0 错误）、`npm run build` 通过（`dist/sw.js` 已升级为 `domino-read-shell-v5`）

---

## 一、本次完成内容总览

### 1. 云存档与公共测试 AI 接线（严格遵循 v1.1.2 契约）

1. **P0 Service Worker 放行 `/api/`**（`public/sw.js`）
   - `CACHE_NAME` 从 `domino-read-shell-v4` 升级至 `domino-read-shell-v5`。
   - 同源 `GET` 中 `url.pathname.startsWith('/api/')` 直接 `return` 交还网络，不写 Cache Storage。
2. **SDK 不改内部，新增兼容包装层**（`src/services/cloudSync.ts`）
   - 保留 `src/lib/domino-cloud.ts` 原版代码一字未改。
   - 解决前端代码库（Dexie v5 / 10 张表）与原任务书（v4 / 7 张表）的三处字段对齐差异：
     - **灵感画布 3 张表兼容**：上传快照时补充打包 `canvasNodes`、`canvasEdges`、`canvasStrokes`；下载恢复时先调用 `cloud.downloadAndApply(db)`（确保核心事务成功后才落 `syncedRev`），再事务化恢复画布 3 张表。
     - **Summary 指标对齐**：阅读字数读取 `BookRecord.totalChars`（原任务书误写为 `charCount`）；笔记条数统计有 `aiSummary` / `userAnchorQuote` / `insights` 的 `puzzles`。
     - **快照瘦身防 413**：上传前在副本中剔除 `fileBlob`、超大 `epilogueImageDataUrl`，并对已绑定 `contentKey` 的书籍剥离 `chapters` 正文段落数组，保证 20+ 本书快照远低于 8 MB 上限。
3. **设置页云存档区块与冲突二选一弹窗**（`src/features/settings/SettingsView.tsx`、`src/components/CloudConflictModal.tsx`）
   - 位于「BYOK AI 接口」下方：未登录显示用户名/邀请码登录表单，已登录显示 `云端 rev / device_name / updated_at / books / puzzles / dominoDays` 状态行。
   - 任何版本不一致或 `409 CONFLICT_REV` 均弹出两栏对比弹窗（展示 `books / puzzles / dominoDays / notes / chars` + 设备名 + 时间），提供「云端覆盖本地」「本地覆盖云端（唯一允许 `force: true` 的入口）」「取消（保留红点）」。
   - 本地数据管理区提供「强制刷新缓存」按钮（清空 Cache Storage + 更新 SW + reload）。
4. **书籍正文按 `contentKey` 读写**（`src/features/reader/BookshelfView.tsx`、`src/features/reader/ReaderView.tsx`）
   - 导入 `.txt` 时通过 `decodeText(bytes)` 自动识别并提示 `已从 gb18030 转为 UTF-8`；`.epub` / `.pdf` 抽取纯文本，登录态下检查 UTF-8 ≤ 15 MB 后调用 `cloud.attachBookContent(book, text)` 写入 `book.contentKey`（超 15 MB 提示仅同步元数据）。
   - 打开书籍且本地缺正文章节或 `bookChunks` 为空时，登录态下按 `book.contentKey` 调用 `cloud.fetchBookText(book)` 拉回纯文本并重建 `chapters` 与 `bookChunks`。
5. **公共测试 AI 网关回退**（`src/services/ai.ts`、`src/services/canvasAdvisor.ts`、`src/features/paper/PaperBookAIView.tsx`）
   - 用户填写 BYOK `apiKey` 时原样直连用户上游；未填 `apiKey` 且已登录云存档时改道 `cloud.chat`（SSE），未登录则保持纯本地体验模式并提示可登录或填写 Key。
   - 清晰映射 `AI_RATE_LIMIT`（6 次/分钟）、`AI_DAILY_LIMIT`（40 次/天）、`AI_EMPTY` / `AI_TRUNCATED`（不扣额度，提示重试）、`401`（自动清 token 并重置登录态）。
6. **P2 回前台静默比对与红点提醒**（`src/App.tsx`、`src/store/useAppStore.ts`、`src/components/DynamicIslandDock.tsx`）
   - 应用启动及 `visibilitychange` 回到前台距上次同步超过 5 分钟（或 `pending = true`）时静默执行 `cloud.status()`。
   - 版本一致静默上传；版本不一致**只点亮灵动岛与设置页红点，绝不自动覆盖**；离线/失败记 `cloudPending = true` 下次回前台重试。

---

### 2. 画布增强与阅读器 Bug 修复（含二次审计修复）

| 问题 / 需求 | 根因定位 | 修复方案 | 涉及文件 |
|---|---|---|---|
| 画布需要编辑模式防误触 | 画布默认随时可拖放/改尺寸，浏览易误触 | 新增「编辑 / 编辑中」模式切换（默认浏览模式，仅平移缩放与打开详情；新建元件或进入批注自动开启编辑；退出编辑自动退出批注笔模式） | `CardsView.tsx`、`InspirationCanvas.tsx`、`CanvasNodeCard.tsx` |
| 卡片需要固定（Pin/Lock） | 缺乏单卡锁定机制 | `CanvasNodeRecord` 新增 `locked?: boolean`，所有元组件支持「固定 / 已固定」，固定后禁止拖拽、缩放、旋转、删除，拖动区域框也不带走已固定子卡片 | `domino.ts`、`CanvasNodeCard.tsx`、`InspirationCanvas.tsx` |
| 需要更自由的卡片尺寸 | 内容卡受 `minHeight` 与 `170~680` / `110~720` 上下限束缚 | 放宽至内容卡 `130×72 ~ 1200×1400`、区域框 `180×120 ~ 2400×2000`、贴纸 `48 ~ 1200`；高度生效并支持内部滚动与尺寸重置；修复 `liveNodeOverridesRef` 与旋转卡片缩放投影 | `InspirationCanvas.tsx`、`CanvasNodeCard.tsx`、`canvasStyles.ts` |
| 续读跳转不准确 | ① `trackRef` 本身带 `translate3d(-pageIndex*step)`，`elRect.left - trackRect.left + pageIndex*step` 重复加了偏移；② 初始渲染 `pageWidth=0` 前 `220ms` 定时器把 `0` 写回 DB；③ 跨章书签跳转被 `navigateChapter` 重置 | 新增 `lastParagraphIndex` 段落锚点；修正多栏偏移公式（去掉重复 `+ pageIndex*step`）；未恢复前禁止回写 DB；监听 `document.fonts.ready` 重排；`navigateChapter` 支持 `targetPageIndex` 修复跨章书签跳转 | `domino.ts`、`ReaderView.tsx` |
| 高亮提示成功但正文不显示 | ① iPad 选区跨段落含 `\n`、`\u00A0` 或软空格导致 `indexOf` 返回 `-1`；② 段落末尾气泡数字缺 `select-none` 混入选区；③ 重分章后 `chapterId` 不匹配 | 重写 `renderParagraphWithHighlights`（分段 + 空白正则容错）；放宽失效 `chapterId` 兜底；气泡加 `select-none`；补充 `selectionchange` 同步 iPad 拖拽选区蓝点 | `ReaderView.tsx` |
| 人机伴读流式输出卡顿与翻页偶发丢消息 | ① `navigateChapter` / 保存高亮 / 手写存高亮调用 `loadBookAndTodayChat()`，用 IndexedDB 旧快照冲掉内存中未封存/流式消息；② 流式期间每 token 调 `smooth` 滚动阻塞 Safari | 仅在切换不同书时从 DB 加载 `chatHistory`，翻章与高亮不再覆盖会话；流式期间滚动改 `auto`，新增「正在检索原文与思考中…」气泡与 `▍` 光标 | `ReaderView.tsx`、`PaperBookAIView.tsx` |

---

## 二、改动文件清单

```text
 public/sw.js                             |   5 +-
 src/App.tsx                              |  78 ++++-
 src/components/DynamicIslandDock.tsx     |  20 +-
 src/features/cards/CanvasNodeCard.tsx    | 252 +++++++++++++-----
 src/features/cards/CardsView.tsx         |  47 ++++
 src/features/cards/InspirationCanvas.tsx | 141 ++++++----
 src/features/cards/canvasStyles.ts       |   6 +-
 src/features/paper/PaperBookAIView.tsx   |  15 +-
 src/features/reader/BookshelfView.tsx    |  45 ++-
 src/features/reader/ReaderView.tsx       | 469 +++++++++++++++++++++++++++----
 src/features/settings/SettingsView.tsx   | 393 +++++++++++++++++++++++++-
 src/services/ai.ts                       | 140 +++++++--
 src/services/canvasAdvisor.ts            |  37 +--
 src/store/useAppStore.ts                 |  67 +++++
 src/types/domino.ts                      |   6 +
 src/utils/epub.ts                        |   4 +-
 16 files changed, 1472 insertions(+), 253 deletions(-)
```

**新增文件**：
- `src/services/cloudSync.ts`：云存档包装层（兼容 Dexie v5、精确 summary、章节剥离瘦身、正文串行补传）
- `src/components/CloudConflictModal.tsx`：409 / 版本不一致双栏对比弹窗
- `docs/FRONTEND-UPDATE-TASKBOOK.md`：本交付与后续真机联调任务书

**说明**：工作区根目录历史遗留的未追踪文件 `in`（262KB 构建产物碎片）未纳入改动，建议清理或保持忽略。

---

## 三、下一步上线部署与真机联调清单（更新版）

### 部署命令（服务端执行）

```bash
npm run build
sudo rsync -a --delete dist/ /var/www/domino-read/dist/
# 已安装过旧版 PWA 的设备打开后，可在 设置 -> 强制刷新缓存 让 v5 SW 立即接管
```

测试账号：`yubai` / 邀请码 `b81a-f74e-7bab-2e58`（公共 AI 压测请用 `qa2` / `2f62-0c7f-2337-4180`）。

### 真机 / 线上验收 Checklist（部署后逐条实测）

#### A. 云存档与公共 AI 验收（原任务书第 9 节）
- [x] `npm run typecheck` 与 `npm run build` 通过；`dist/sw.js` `CACHE_NAME = 'domino-read-shell-v5'` 且放行 `/api/`
- [ ] **离线与未登录回归**：未登录能导入书、阅读、使用 BYOK AI，不发任何 `/api/` 请求
- [ ] **SW 缓存隔离**：DevTools → Application → Cache Storage 刷新后无 `/api/` 条目
- [ ] **登录与首传**：设置页登录 `yubai` 显示 `云端 rev 0`；点击「立即同步」后升至 `rev 1` 且展示本机设备名
- [ ] **冲突二选一**：浏览器 + 无痕窗口先后上传 → 第二台弹 `CloudConflictModal`（五项指标对齐）；验证「取消」保留数据与红点、「云端覆盖本地」写库后刷新、「本地覆盖云端」强制升级 rev
- [ ] **GBK TXT 转码与正文拉取**：导入 GBK TXT 提示 `已从 gb18030 转为 UTF-8`，另一台设备打开自动按 `contentKey` 拉取并正常阅读
- [ ] **EPUB 与 15 MB 保护**：导入普通 EPUB 抽文本同步成功；>15 MB 书籍提示仅同步元数据、新设备打开提示重新导入不崩溃
- [ ] **20 本带封面防 413**：20 本以上带封面书上传不报 413，控制台可见 `剔除封面:` 日志
- [ ] **公共 AI 与限流提示**：清空 BYOK Key 后登录后流式输出正常；连点 7 次触发 `AI_RATE_LIMIT` 给出明确中文限流提示；填写自己 Key 仍直连上游
- [ ] **弱网/断网**：断网点同步明确报错且置 `pending`；回前台联网自动静默恢复或亮红点

#### B. 本轮新增阅读器 & 画布体验验收
- [ ] **iPad 续读精度**：在双页第 3/4 页退出书架再重进，以及打开/关闭右侧 AI 伴读栏，均停留在同一段落附近不跳页
- [ ] **跨章书签**：在第 2 章第 3 页加书签，切回第 1 章再点书签跳转，精准落回第 2 章第 3 页
- [ ] **iPad 划词高亮**：单段内与跨段落长按划词点高亮，正文立即染上对应颜色底色（且不把段尾气泡数字选入）
- [ ] **伴读流式 + 翻页保活**：打开 AI 伴读发送问题，确认思考气泡与逐字流式光标正常滚动，在流式输出途中或结束后翻页/跨章，对话消息不消失
- [ ] **画布编辑模式 + 固定 + 自由尺寸**：默认浏览模式拖拽画布平移不误拖卡片；点「编辑」后可固定单张卡片（固定后不可拖/删/改尺寸）；拖拽任意内容卡/贴纸/区域框右下角与边线可自由拉大或缩矮内部滚动，刷新后宽高与固定状态持久保留

### 建议收尾 Git 操作
验收无误后，建议按功能拆分提交（或先将当前改动提交至 `feat/core-dark-mvp` 并推送）：
```bash
git status   # 确认勿把根目录无关文件 in 加入提交
git add public/sw.js src/ docs/FRONTEND-UPDATE-TASKBOOK.md
git commit -m "feat(cloud+ux): integrate cloud-save v1.1.2, canvas edit/pin/resize, and fix reader highlight/resume/stream"
```
