# DominoRead 前端接入清单（云存档 + 公共测试 AI）

后端已在 `https://read.hapc.store/api/v1` 跑通（28 项验收全过）。前端要改的地方一共 6 处，按顺序做，前两处不做的话后面全是白忙。

---

## 0. 先修 service worker（不改这个，同步永远读到旧数据）

`public/sw.js` 现在是「同源 GET 一律 cache-first」：

```js
// 现状：/api/v1/cloud/status 也会被塞进 Cache Storage，之后一直命中缓存
event.respondWith(caches.match(req).then((cached) => cached || networkFetch));
```

必须让 `/api/` 直接走网络，**并且换 cache 版本号**，否则老 SW 还活着：

```js
const CACHE_NAME = 'domino-read-shell-v5';   // v4 -> v5，强制换新

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // ★ 新增：API 一律不拦截，交回网络（鉴权、版本号、快照都必须是实时的）
  if (url.pathname.startsWith('/api/')) return;

  // …下面原逻辑不动
});
```

⚠️ 服务端已经给所有 API 响应加了 `Cache-Control: no-store`，但**Cache API 不认这个头**——SW 里 `cache.put()` 照样存。所以这一处必须改，别指望后端兜住。

改完记得让 SW 立刻接管：`self.skipWaiting()` / `clients.claim()` 已在，但**必须 bump CACHE_NAME**，否则用户平板上的旧 SW 会继续返回旧快照。上线后建议在设置页加一个「强制刷新缓存」按钮（`caches.keys().then(ks => ks.forEach(k => caches.delete(k)))` + `location.reload()`）。

---

## 1. 放客户端模块

把 `domino-cloud.ts` 拷到 `src/lib/domino-cloud.ts`。它已经封装好：

| 方法 | 对应接口 |
|---|---|
| `login(username, invite)` / `logout()` | `POST /auth/login` |
| `status()` | `GET /cloud/status`（对比弹窗用，极轻量） |
| `download()` | `GET /cloud/snapshot`（无存档返回 `null`，不抛错） |
| `upload({payload, summary, expectedRev, force})` | `POST /cloud/snapshot`（409 抛 `CloudError` 且带 `e.cloud`） |
| `attachBookContent(book, text)` / `fetchBookText(book)` | 上传正文并回写 `book.contentKey` / 按 contentKey 拉正文 |
| `hasContent` / `putContentIfNeeded` / `getContent` | `HEAD/PUT/GET /books/{id}/content`（低层） |
| `chat(messages, {onDelta})` | `POST /ai/chat`（SSE，自动跳过 `: ping` 心跳） |
| `buildSnapshot(db)` / `applySnapshot(db, payload)` | 与 Dexie 表对应，已排除 `bookChunks` |

`rev` 账本存在 `localStorage: domino.cloud.syncedRev`，`upload/download` 成功会自动更新。

---

## 2. 设置页：登录 / 同步 / 状态

`SettingsView` 里加一块「云存档」：

```tsx
const [meta, setMeta] = useState<CloudMeta | null>(null);
const [busy, setBusy] = useState(false);

// 登录后拉一次状态
const onLogin = async (u: string, code: string) => {
  await cloud.login(u, code);
  setMeta(await cloud.status());
};

const onSync = async () => {
  setBusy(true);
  try {
    const remote = await cloud.status();          // 轻量，先看云端版本
    if (remote.cloud_rev !== cloud.syncedRev) {
      setConflict({ local: localSummary, remote }); // → 弹对比窗，见下节
      return;
    }
    const { payload, summary } = await buildSnapshot(db);
    const r = await cloud.upload({ payload, summary, expectedRev: cloud.syncedRev });
    toast(`已上传 · rev ${r.cloud_rev}`);
    setMeta(await cloud.status());
  } catch (e) {
    if (e instanceof CloudError && e.code === "CONFLICT_REV") {
      setConflict({ local: localSummary, remote: e.cloud! });   // 别人刚推过
    } else if (e instanceof CloudError && e.status === 413) {
      toast("存档超过 8MB，先清理封面图或旧数据");
    } else {
      toast("网络异常，稍后重试");
    }
  } finally {
    setBusy(false);
  }
};
```

状态区建议显示：`云端 rev N · 由 iPad-3f2a 于 12-04 21:10 上传 · 12 本书 / 340 条拼图 / 27 天`。

---

## 3. 冲突弹窗（元气骑士式二选一）

`409 CONFLICT_REV` 里带 `cloud.summary`，直接排版成两栏对比，两个按钮各干一件事：

| 按钮 | 动作 |
|---|---|
| 云端覆盖本地 | `await cloud.downloadAndApply(db)` → `location.reload()`（**不要**自己 download 再 apply，版本号要到事务成功后才记） |
| 本地覆盖云端 | `await cloud.upload({ payload, summary, expectedRev: 0, force: true })` |

对比项用 `summary`：`books / puzzles / dominoDays / notes / chars`，再加 `device_name` 和 `updated_at`（unix 秒，前端自己格式化）。**不要**在这两个按钮之外的地方调 `force: true`。

`download()` 只取数据、**不改**本地 `syncedRev`；`downloadAndApply(db)` 才在事务成功后落版本号。写 IndexedDB 失败时版本号保持不动，下次同步不会拿旧数据去覆盖云端。

`applySnapshot()` 现在整段跑在 `db.transaction("rw", ...)` 里，并且会清掉**不在新 books 列表里的孤儿 `bookChunks`**。所以覆盖之后本地不会留下"书没了、正文还在"的垃圾；同时如果某张表没出现在 payload 里，会跳过该表（不清空），旧快照不会把新表洗掉。

---

## 4. 正文上传/下载（ReaderView）—— 三个坑，模块里已经兜住

### 4.1 content key 必须由内容决定，否则秒传永远打不中

`book_contents` 按 `book_id` 存。新设备本地导同一本书会生成**新 UUID**，HEAD 必 miss，云端就多一份同样的正文（实测：同一段文本用两个 id 上传，库里出现两条记录）。

约定：**`book_id` 传 `sha256:<正文hex>`**，任何设备对同一份文本算出的键都一样。服务端不对 `{book_id}` 做语义校验，冒号在路径里是安全的（已实测）。

```tsx
// 上传并把 key 写回书籍记录（关键：contentKey 随快照同步，新设备靠它拉正文）
const key = await cloud.attachBookContent(book, text);   // == putText + book.contentKey = key
await db.books.put(book);
```

`book.contentKey` 是**必须持久化**的字段：它进 payload、跟着快照走。没有它，新设备就只剩"本地没有全文却要算 sha"的死路一条（见 4.3）。

### 4.2 编码：GBK 老 TXT 要先转码，EPUB 根本不该走这个接口

服务端只收 UTF-8（保证 sha256 与内容严格对应），非 UTF-8 → `400 INVALID_ENCODING`，二进制 → `415 UNSUPPORTED_MEDIA_TYPE`（EPUB/PDF/ZIP 塞进 TEXT 列只会变成乱码）。

```tsx
const bytes = new Uint8Array(await file.arrayBuffer());
const { text, encoding, transcoded } = decodeText(bytes);   // 自动 utf-8 → gb18030 回退
if (transcoded) toast(`已从 ${encoding} 转成 UTF-8`);

if (file.name.endsWith(".epub")) {
  // 方案 A：前端解压抽纯文本后上传（换设备仍可读）
  const plain = await extractPlainTextFromEpub(bytes);
  await cloud.putText(plain);
  // 方案 B：只传元数据，正文留在本机 —— 代价是换设备后这本书打不开
}
```

### 4.3 打开书时按需拉正文（旧写法有死锁，已废弃）

> ⚠️ 旧版这里写的是「本地没有全文 → 读全文 → 算 sha → 用 sha 拉正文」。新设备上 `bookChunks` 为空、原文也不在本机，`readFullText(book)` 根本拿不到东西，逻辑自循环。**已废弃，不要照抄。**

正确做法：正文键跟着**书籍记录**走，不跟着本地文件走。

```tsx
// 打开书的时机
if (cloud.loggedIn && (await db.bookChunks.where("bookId").equals(book.id).count()) === 0) {
  const text = await cloud.fetchBookText(book);        // 内部读 book.contentKey
  if (text) {
    await db.transaction("rw", db.bookChunks, async () => {
      await db.bookChunks.bulkPut(chunkByChapter(text, book));
    });
  } else {
    toast("这本书云端没有正文，请重新导入文件");        // contentKey 缺失 = 当初只传了元数据
  }
}
```

`contentKey` 的生命周期只有一条线：**导入/上传正文时写入书籍记录 → 随快照同步 → 新设备直接读**。所以上传务必用 `attachBookContent(book, text)`，不要自己拼 `sha256:`。

限制：**单本 15MB**。超限报错里带实际大小（`limit_bytes` / `received_bytes`），直接展示给用户。

---

## 4.5 快照瘦身：封面 Base64 会撑爆 8MB

`books` 里若存了封面 `dataURL`（一张 200KB 的图 base64 后约 270KB），30 本书就 8MB 了，`POST /cloud/snapshot` 直接 413。

v1.1.1 起 `slimPayload()` **默认无条件剔除**所有 `data:` 开头、长度 >2048 的封面字段，不再"等逼近 6MB 才删"——省流量，也避免"这次刚好没超、下次多两本才 413"。`overBudget` 仍会告诉你剔除后是否还超。

```tsx
const { payload, summary } = await buildSnapshot(db);
const slim = slimPayload(payload);       // 默认就无条件剔除 data: 封面（>2048 字符）
if (slim.stripped.length) console.info("剔除封面:", slim.stripped);
if (slim.overBudget) toast("存档仍有 " + (slim.bytes / 1048576).toFixed(1) + "MB，需精简");
await cloud.upload({ payload: slim.payload, summary, expectedRev: cloud.syncedRev });
```

413 的响应体里带 `limit_bytes` 和 `payload_bytes`，能直接算出超了多少。

要不要让封面也上云？那是 v1.2 的事（需要一个独立的二进制上传接口），现在先不上。真正想同步封面的话，建议只存缩略图（≤64KB WebP）。

---

## 5. AI：没有 BYOK 时改道公共网关

`src/lib/ai.ts` 现在是 `baseUrl + /chat/completions` + 用户自己的 `apiKey`。改成二选一：

```ts
const byok = settings.apiKey?.trim();

if (!byok) {
  // 公共测试：走 DominoRead 网关，鉴权用云存档 token，没有任何 Key 下发到前端
  const text = await cloud.chat(messages, {
    maxTokens: 2048,
    onDelta: (d) => appendToBubble(d),
  });
  return text;
}
// 否则保持原来的 OpenAI 兼容调用不动
```

注意三点：

1. 现有的 SSE 解析器**不用重写**——返回的 chunk 就是 OpenAI 格式的 `choices[0].delta.content`，只是没有 `id/model/system_fingerprint`。
2. 会收到 `: ping` 心跳行（推理模型静默超过 15s 时），解析时跳过以 `:` 开头的行。
3. `chat()` 遇到 401 会自动 `clearToken()`（与普通请求一致），别自己再清一遍；SSE 里的半截/非 JSON 行会被跳过，不会打断整条流。
4. 会收到错误帧 `{"error":{"code":"AI_TRUNCATED"}}`：意思是"推理把 token 预算吃光、正文 0 字"，提示用户重试即可；`AI_EMPTY` 同理（上游正常结束但没正文），**这两种都不扣额度**，直接给"再试一次"按钮；`AI_DAILY_LIMIT` / `AI_RATE_LIMIT` 则是额度限制（40 次/天、6 次/分钟，失败不扣次数）。

---

## 6. 自动同步策略（建议）

不要每次改动都上传，也别只在手动点按钮时同步。折中：

- 应用回到前台（`visibilitychange`）+ 距上次同步 >5 分钟 → 静默 `status()` 比对
- `cloud_rev === syncedRev` → 静默上传（用户无感）
- 不一致 → **不自动覆盖**，只把设置页的红点点亮，让用户手动处理（避免误覆盖另一台设备的进度）
- 离线/失败 → 只记 `pending=true`，下次前台再试

---

## 上线前 checklist

- [ ] `sw.js` 加了 `/api/` 放行 + `CACHE_NAME` 换版本
- [ ] 设置页能看到「云端 rev / 设备 / 时间 / 摘要」
- [ ] 手动上传后 `cloud_rev` +1，另一台设备刷新能看到
- [ ] 两台设备先后上传 → 第二台弹对比窗，两个按钮都验过
- [ ] 打开一本云端有、本地无正文的书 → 自动拉到并正常阅读
- [ ] 导入一本 GBK 的 TXT → 提示已转码，上传成功
- [ ] 导入一本 EPUB → 走抽文本（或明确只留本机），不会 400/415
- [ ] 20 本以上带封面的书 → 上传不 413
- [ ] 没填 API Key 时 AI 能流式输出；填了 Key 时仍走自己的上游
- [ ] 平板 Safari 上把 PWA 装到桌面后重测一遍（iOS 的 SW 缓存最容易骗人）

---

## 服务端已知限制（前端要兜住）

| 限制 | 值 | 前端处理 |
|---|---|---|
| 快照 payload | 8MB | >6MB 时提示并考虑剔除封面 dataURL |
| summary | 256KB | 只放计数，别塞列表 |
| 单本正文 | 15MB / UTF-8 | 上传前自检编码与大小 |
| AI 额度 | 40/天、6/分钟 | 429 时给出明确文案，别静默失败 |
| 存档冲突 | 409 | 一律弹窗，别自动 force |
| 计数持久化 | 重启清零 | 前端不用管，属服务端行为 |
