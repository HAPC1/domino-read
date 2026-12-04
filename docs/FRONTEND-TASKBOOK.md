# DominoRead 前端改造任务书 v1.1.2

**收件人**：负责前端改造的 Agent / 工程师
**发件人**：执行侧（后端已完成 v1.1.2 并上线）
**基线**：`read.hapc.store` 现网静态站（Vite + React + Dexie v4，构建产物 `/var/www/domino-read/dist`）
**目标**：接上云存档与公共测试 AI，不破坏现有纯本地体验——**未登录时 100% 照旧可用**。

---

## 项目背景（先读这节，否则很容易做错设计）

### 这是什么产品

DominoRead（`read.hapc.store`）是一个装到桌面用的 PWA，"清透阅读与思考空间"。核心闭环是：

**导入书 → 精读 → 产出拼图 → 每日打卡 → 沉淀灵感**

- **精读**：AI 把每段文字拆成四类追问 —— 精读拆解（核心论点/隐含前提/论证链）、批判思辨（反方质疑）、费曼内化（通俗类比讲透）、行动联结（这周能做的小行动），另有文学叙事、概念词典等模板；
- **思考拼图（puzzles）**：上面这些追问产出的卡片，是用户真正的"资产"，比书本身更值钱；
- **多米诺（dominoTiles）**：每天一块骨牌，推进阅读计划；连续天数就是用户的自律记录；
- **灵感画廊 / 每日念头 / 用户画像记忆**：长期沉淀；
- **外观**：3D 书架、灵动岛导航、展厅轮播 —— 这些只是外壳，别为了同步去改它们。

### 数据现在放在哪

**全部在浏览器 IndexedDB（Dexie v4），本机是唯一真相。** 7 张表：

| 表 | 内容 | 是否进云快照 |
|---|---|---|
| `books` | 书籍元数据（含 `contentKey`、阅读进度、分类） | ✅ |
| `bookChunks` | 正文分块（可能几十 MB） | ❌ 走 content 接口单独传 |
| `puzzles` | 思考拼图（划线、追问、笔记） | ✅ |
| `readingPlans` | 阅读计划 | ✅ |
| `dominoTiles` | 每日骨牌 | ✅ |
| `dailyThoughtSnapshots` | 每日念头快照 | ✅ |
| `userMemories` | 用户画像记忆（AI 用） | ✅ |

### 为什么现在要加云存档

只有一个动机：**数据会丢**。换手机、清浏览器缓存、iOS 对 7 天未访问的站点回收存储 —— 用户几年的精读和拼图会直接蒸发。这不是要做社交、共享或多人协作。

### 为什么是"元气骑士式整体快照"，不是逐条合并

- 使用场景是**单人、1–3 台设备**，冲突概率低；
- 但冲突的**代价极高**——少一条笔记用户就会炸；
- 逐条合并需要墓碑表、向量时钟、字段级冲突策略，成本是快照方案的数倍，收益接近零。

所以契约是：云端只存**一份最新快照 + 递增 `cloud_rev`**；版本不一致时**机器不猜**，弹窗让人二选一。这也是本任务书里"绝不自动覆盖"这条铁律的来源。

### 后端现在是什么状态（v1.1.2 已上线）

- `https://read.hapc.store/api/v1` → Caddy `handle /api/*` → `127.0.0.1:18300`（FastAPI 单 worker + SQLite WAL，`MemoryMax=180M`）；
- TLS 在 Cloudflare 终结，`cloudflared` 回源到 `127.0.0.1:80`；`/api` 与静态站**同源**，所以前端不需要配跨域；
- 已通过验收：接口 28/28、客户端 SDK 全量 25/25、v1.1.1 专项 14/14、v1.1.2 专项 9/9；
- 账号是邀请制，没有注册接口（`yubai` / `b81a-f74e-7bab-2e58`，当前 rev 0）。

### 角色分工与本次范围

- **方案方**：定契约、拍板取舍（已经完成，契约冻结在 `README.md`）；
- **执行方**：后端实现与验收（已完成）；
- **你（前端）**：只做"接线" —— 不改契约、不改后端字段、不改数据模型语义。

**明确不做**：多人共享书架、实时协同合并、行为埋点、封面图云同步（v1.1 一律剔除）、EPUB 原文件上云（只传抽出的纯文本）。

### 名词对照（写代码时别混）

| 产品说法 | 表 / 字段 | 摘要字段 |
|---|---|---|
| 思考拼图 | `puzzles` | `summary.puzzles` |
| 多米诺天数 | `dominoTiles` 里去重的 `dateKey` | `summary.dominoDays` |
| 笔记条数 | 有 `note` / `content` 的 `puzzles` | `summary.notes` |
| 阅读字数 | `books[].charCount` 求和 | `summary.chars` |
| 书架 | `books` | `summary.books` |

---

## 0. 你需要的两样东西

| 文件 | 用途 |
|---|---|
| `domino-cloud.ts`（17KB，306 行） | 客户端 SDK，直接放进 `src/lib/`。**不要改写内部实现**，只调用 |
| `FRONTEND-INTEGRATION.md` | 逐段说明，本任务书是它的执行版 |

后端已上线：`https://read.hapc.store/api/v1`，health 返回 `{"status":"ok","db":"wal","version":"v1.1.2"}`。
测试账号：`yubai` / 邀请码 `b81a-f74e-7bab-2e58`（当前 rev 0，干净起点）。

---

## 1. 改动总览

| # | 文件 | 改什么 | 优先级 | 估时 |
|---|---|---|---|---|
| 1 | `public/sw.js` | 放行 `/api/`，`CACHE_NAME` 换版本 | **P0** | 10 分钟 |
| 2 | `src/lib/domino-cloud.ts` | 新增文件（拷入） | P1 | 5 分钟 |
| 3 | `src/views/SettingsView.*` | 云存档区块：登录 / 同步 / 状态 / 强制刷新 | P1 | 2–3 h |
| 4 | 新增冲突弹窗组件 | 409 二选一 | P1 | 1–2 h |
| 5 | `src/views/ReaderView.*` | 按 contentKey 拉正文 | P1 | 1–2 h |
| 6 | `src/lib/ai.*` | 无 BYOK 时改道 `/ai/chat` | P1 | 1 h |
| 7 | 全局（App 根） | 回前台静默比对 | P2 | 1 h |

**顺序要求**：1 必须先做，否则后面所有同步都会"假成功"。

---

## 2. P0 · Service Worker 必须改（不改等于白做）

现状：`sw.js` 的 fetch 里，**任何同源 GET** 都走 `caches.match(req) || networkFetch`，`/api/v1/cloud/status` 也被缓存。第一次拉到云端版本号之后，那台设备永远看到同一个 rev，对比弹窗永不触发。

服务端虽然已给所有 API 响应加 `Cache-Control: no-store`，但 **Cache API 不认这个头**，`cache.put()` 照样存。所以必须改 SW。

```js
const CACHE_NAME = 'domino-read-shell-v5';   // v4 → v5，必须换，否则旧 SW 不退役

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;   // ★ 新增：API 交给网络

  // …以下原逻辑不动
});
```

顺带在设置页加一个「强制刷新缓存」按钮（发版后救急用）：

```ts
const keys = await caches.keys();
await Promise.all(keys.map((k) => caches.delete(k)));
location.reload();
```

**验收**：DevTools → Application → Cache Storage 里，刷新后不应出现任何 `/api/` 开头的条目。

---

## 3. 接入 SDK

把 `domino-cloud.ts` 放到 `src/lib/domino-cloud.ts`，`import { cloud, CloudError } from '@/lib/domino-cloud'`。

可用导出（**只调这些，别复制内部逻辑**）：

| 导出 | 说明 |
|---|---|
| `cloud.login(user, invite)` / `cloud.logout()` / `cloud.loggedIn` | 登录态，token 存 localStorage |
| `cloud.status()` | 极轻量：`{cloud_rev, device_name, updated_at, summary}` |
| `cloud.upload({payload, summary, expectedRev, force})` | 版本冲突抛 `CloudError('CONFLICT_REV')`，带 `e.cloud` |
| `cloud.download()` | **只下载，不改本地版本号** |
| `cloud.downloadAndApply(db)` | **下载 + 写库 + 落版本号**（"云端覆盖本地"只能用它） |
| `cloud.attachBookContent(book, text)` | 上传正文并回写 `book.contentKey` |
| `cloud.fetchBookText(book)` | 按 `book.contentKey` 拉正文，没有则 `null` |
| `cloud.putText(text)` | 只上传正文（键=内容哈希） |
| `cloud.chat(messages, {onDelta, maxTokens})` | 公共测试 AI（SSE） |
| `buildSnapshot(db)` / `slimPayload(payload)` / `applySnapshot(db, payload)` | 快照三件套 |
| `decodeText(bytes)` | UTF-8 → GB18030 兜底转码 |
| `CloudError` | 带 `status` / `code` / `cloud` |

`db` 传 Dexie 实例即可（`transaction` 会被自动使用）。

---

## 4. 设置页：云存档区块

放在「AI 设置」下面，未登录时只显示一个登录表单。

```tsx
const [meta, setMeta] = useState<CloudMeta | null>(null);
const [busy, setBusy] = useState(false);

// 登录
const onLogin = async (u: string, code: string) => {
  await cloud.login(u, code);
  setMeta(await cloud.status());
};

// 同步（用户手动点）
const onSync = async () => {
  setBusy(true);
  try {
    const remote = await cloud.status();
    const { payload, summary } = await buildSnapshot(db);
    const slim = slimPayload(payload);                    // 默认剔除 data: 封面

    if (remote.cloud_rev !== cloud.syncedRev) {
      setConflict({ local: summary, remote, pendingPayload: slim.payload });
      return;                                             // 转人工二选一，不自动覆盖
    }
    const r = await cloud.upload({ payload: slim.payload, summary, expectedRev: cloud.syncedRev });
    setMeta(await cloud.status());
    toast(`已上传 · rev ${r.cloud_rev}`);
  } catch (e) {
    if (e instanceof CloudError && e.code === 'CONFLICT_REV') {
      setConflict({ local: summary, remote: e.cloud! });   // 别人刚推过
    } else if (e instanceof CloudError && e.status === 413) {
      toast(slimMessage(e));                               // 用 message 里的实际大小
    } else if (e instanceof CloudError && e.status === 401) {
      toast('登录已失效，请重新登录'); cloud.logout();
    } else {
      toast('网络异常，稍后重试');
    }
  } finally { setBusy(false); }
};
```

状态行文案：

```
云端 rev {cloud_rev} · 由 {device_name} 于 {updated_at} 上传 · {books} 本书 / {puzzles} 拼图 / {dominoDays} 天
```

没登录 → 「登录后可在多台设备间同步（数据仍以本机为准）」。

---

## 5. 冲突弹窗（唯一允许 `force` 的地方）

`409` 时弹两栏对比，五个指标全部来自 `summary`：`books / puzzles / dominoDays / notes / chars`，再加设备名和时间。

| 按钮 | 实现 |
|---|---|
| 云端覆盖本地 | `await cloud.downloadAndApply(db)` → `location.reload()` |
| 本地覆盖云端 | `await cloud.upload({payload, summary, expectedRev: 0, force: true})` |

⚠️ **禁止** `cloud.download()` + 手动 `applySnapshot()`：版本号必须在写库成功后才落，否则一次写库失败会让你下次同步用旧数据覆盖云端（这是 v1.1.2 专门修的 bug）。

弹窗必须可取消（取消 = 什么都不做，红点保留）。

---

## 6. 阅读器：正文按 contentKey 拉

`bookChunks` 不进快照，正文单独走 content 接口，键由**内容哈希**决定，跟着书籍记录走。

**上传（导入书时）**：

```tsx
const bytes = new Uint8Array(await file.arrayBuffer());

if (file.name.endsWith('.epub')) {
  const plain = await extractPlainTextFromEpub(bytes);   // 你现有的解压逻辑
  if (plain.length > 15 * 1024 * 1024) {
    // 超 15MB：降级只存元数据，book.contentKey 留空
    toast('这本书超过 15MB，仅同步元数据');
  } else {
    await cloud.attachBookContent(book, plain);          // 自动写 book.contentKey
  }
} else {
  const { text, encoding, transcoded } = decodeText(bytes);   // GBK 自动转
  if (transcoded) toast(`已从 ${encoding} 转为 UTF-8`);
  await cloud.attachBookContent(book, text);
}
await db.books.put(book);                                 // contentKey 随记录落库
```

**读取（打开书、本地无分块）**：

```tsx
if (cloud.loggedIn && (await db.bookChunks.where('bookId').equals(book.id).count()) === 0) {
  const text = await cloud.fetchBookText(book);           // 只认 book.contentKey
  if (text) {
    await db.transaction('rw', db.bookChunks, async () => {
      await db.bookChunks.bulkPut(chunkByChapter(text, book));
    });
  } else {
    toast('这本书云端没有正文，请重新导入文件');
  }
}
```

⚠️ **禁止**再写"本地没全文 → 读全文算 sha → 用 sha 拉正文"，新设备上那是个死循环（v1.1.1 已废弃）。

`contentKey` 只是 `books` 记录上的一个普通字段，**不需要**加 Dexie 版本号。

---

## 7. AI：没有 BYOK 时改道公共网关

现有代码的锚点很明确，形如：

```ts
// 现有实现
if (!t.baseUrl || !t.apiKey || !t.model) return null;
const url = `${t.baseUrl.replace(/\/$/, '')}/chat/completions`;
// fetch(url, { headers: { Authorization: `Bearer ${t.apiKey}` }, body: {model, messages, temperature: .7} })
```

改成：

```ts
// 1) 用户填了 BYOK → 原样走自己的上游
// 2) 没填 → 走公共测试网关（鉴权用云存档 token，前端拿不到任何 Key）
if (!t.apiKey) {
  if (!cloud.loggedIn) throw new Error('登录后可使用公共测试 AI，或在设置里填自己的 Key');
  return await cloud.chat(messages, { maxTokens: 2048, onDelta });
}
```

现有 SSE 解析器**可以复用**（chunk 是 OpenAI 格式的 `choices[0].delta.content`），但要注意：

- 会收到 `: ping` 心跳行 → 跳过以 `:` 开头的行；
- 会收到错误帧：`AI_EMPTY` / `AI_TRUNCATED`（**不扣额度**，给"再试一次"）、`AI_RATE_LIMIT`（6 次/分钟）、`AI_DAILY_LIMIT`（40 次/天）、`AI_UPSTREAM`（稍后重试）；
- 响应里没有 `id` / `model` / `system_fingerprint`，也不会有 `reasoning_content`，不要依赖这些字段。

---

## 8. 自动同步（P2）

不要每次改动就上传，也不要只在手点按钮时同步：

- `visibilitychange` 回到前台 + 距上次同步 > 5 分钟 → 静默 `status()`；
- `cloud_rev === cloud.syncedRev` → 静默 `upload`（用户无感）；
- **不一致 → 只亮红点，绝不自动覆盖**；
- 离线/失败 → 记 `pending = true`，下次回前台再试。

---

## 9. 验收清单（逐条可执行）

- [ ] 未登录：能导入书、能阅读、能用 BYOK 的 AI —— 与改造前完全一致
- [ ] `sw.js` 的 `CACHE_NAME` 已换版本；Cache Storage 里没有 `/api/` 条目
- [ ] 登录成功，设置页显示 `云端 rev 0`
- [ ] 第一次同步 → rev 1，status 显示本机设备名
- [ ] 两台设备（或浏览器 + 无痕窗口）先后上传 → 第二台弹对比窗，两个按钮都验过
- [ ] 冲突弹窗「取消」→ 数据不变、红点还在
- [ ] 导入一本 GBK 的 TXT → 提示已转码，上传成功，另一台设备能读到正文
- [ ] 导入一本 EPUB → 抽文本成功；>15MB 的书提示只同步元数据
- [ ] 新设备登录后打开一本云端有正文的书 → 自动拉取并正常分章阅读
- [ ] 20 本带封面的书 → 上传不 413（`slimPayload` 生效，控制台能看到剔除清单）
- [ ] 没填 API Key 时 AI 逐字输出；填了 Key 时走自己的上游
- [ ] 429（连点 7 次）→ 明确提示"太频繁"，不是静默失败
- [ ] iPad 装成桌面 PWA 后再走一遍上面 6 项（iOS 的 SW/IDB 最容易骗人）
- [ ] 弱网/断网时点同步 → 有明确报错，不出现"看起来同步成功其实没动"

---

## 10. 禁止事项

1. **不要**把 `/api/` 交给 Service Worker 缓存（哪怕响应带 `no-store`）。
2. **不要**在「本地覆盖云端」之外的地方传 `force: true`。
3. **不要**用 `download()` + `applySnapshot()` 手拼恢复，用 `downloadAndApply(db)`。
4. **不要**为拿正文去"读本地全文算 sha"——只认 `book.contentKey`。
5. **不要**把 BYOK Key、云存档 token 拼进任何发往后端的 payload（快照里严禁出现 `apiKey`）。
6. **不要**改 `domino-cloud.ts` 的内部实现（`_HEAVY`、事务、SSE 容错都是调过的）；要加功能就新增导出。

---

## 11. 服务端硬限制（前端必须兜住）

| 项 | 值 | 前端处理 |
|---|---|---|
| 快照 payload | 8 MB | `slimPayload()` 默认剔封面；`overBudget` 时提示精简 |
| summary | 256 KB | 只放五个计数 |
| 单本正文 | 15 MB / UTF-8 | 超限或非文本 → 降级只传元数据 / 先转码 |
| 正文类型 | 只收 `text/*`、`octet-stream`、`form-urlencoded` | EPUB/PDF 会被 415，必须先抽文本 |
| AI 额度 | 40/天、6/分钟（按 user，失败不扣） | 429 给明确文案 |
| 并发 | 8 | 批量上传要串行，别并发怼 |

---

## 12. 交付要求

改完回这三样，缺一不可：

1. **构建产物**：`npm run build` 通过，`dist/` 里 `sw.js` 的 `CACHE_NAME` 已是新版本。
2. **自测记录**：第 9 节清单逐条打勾，附关键截图（冲突弹窗、设置页状态、GBK 转码提示）。
3. **改动清单**：`git diff --stat` + 每个文件一句话说明。

部署方式（服务端已就绪，不需要改 Caddy）：

```bash
sudo rsync -a --delete dist/ /var/www/domino-read/dist/
# 前台用户需刷新一次让新 SW 接管；设置页的「强制刷新缓存」就是给这个用的
```
