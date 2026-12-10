# DominoRead 云存档 API v1.1.2

> **这块东西是什么**：一个**可选的**多设备同步服务（FastAPI + SQLite），部署在 `read.hapc.store/api/v1`。
> 应用在**未登录时 100% 纯本地运行**，IndexedDB 仍是唯一真相；登录只是额外多一条"整体快照 + 正文分表"的备份与跨设备通道。
> 因此它不违反 `AGENTS.md` 的本地优先红线：后端不是必需依赖，关掉它应用照常工作。
> 契约冻结在本文件，部署步骤见 `INSTALL.md`，接口验收脚本见 `tests/accept.py`。

入口：`https://read.hapc.store/api/v1`（Caddy 反代 `127.0.0.1:18300`，cloudflared 回源到 `:80`）

- 服务：`systemctl {status,restart} domino-api`，代码 `/opt/domino/app.py`，数据 `/var/lib/domino/domino.db`（SQLite WAL）
- 配置：`/etc/domino/env`（`chmod 640 root:domino`），公共测试 AI 的 Key 只在这里，**永不下发前端**
- 内存硬限：`MemoryMax=180M`；大请求体串行化 + `--limit-concurrency 8`，实测 6 路并发 7MB 上传峰值 98MB
- 所有 API 响应带 `Cache-Control: no-store`（浏览器/Cloudflare/SW 都不该缓存；但 **Cache API 不认这个头**，前端 SW 仍必须显式放行 `/api/`）
- 备份：`domino-backup.timer` 每天 03:30，`/var/backups/domino/`，保留 7 份

## v1.1.2 变更（2026-12-04，方案方全量审计后修复）

接口形状未变，只修缺陷：

1. `backup.py` 改为**流式压缩**（`shutil.copyfileobj`，1MB/次）+ `try/finally` 清理临时文件。实测 151MB 库：峰值内存 **167MB → 17MB**，凌晨备份不再有 OOM 风险。
2. `async def` 路由里的 SQLite 调用（`require_user` / `login`）改走 `run_in_threadpool`，避免单 worker 下写锁阻塞整个事件循环（SSE 流会跟着停）。
3. AI 网关：
   - `MAGPIE_KEY` 检查挪到扣额度**之前**（未配置时不再白扣次数）；
   - 流式"上游正常结束但一个正文字都没有"→ 退额度并回 `AI_EMPTY` 错误帧（以前静默回空气泡）。
4. `MAX_SNAPSHOT_BYTES` 代码默认值 16MB → **8MB**，与契约/env 对齐（防环境变量漏载时重新暴露 OOM）。
5. 快照外层请求体上限放宽为 `payload + summary + 64KB`，避免 7.9MB payload 被外层 413 提前拦。
6. `login` 的邀请码比较改用 bytes（`hmac.compare_digest` 对非 ASCII 串会抛 `TypeError` → 500）；现在客户端传中文/乱码邀请码返回正常 401。
7. `manage.py make-test-users` 输出真实 `user_id`（原先是字面量"(新建)"）。

## v1.1.1 变更（2026-12-04）

方案方拍板后的收尾，**接口形状未变**，只加约定与字段：

1. **content key 锁定**：`book_id = sha256:<正文hex>`，整本单键，不按章节拆。书籍记录里必须带 `contentKey` 字段并随快照同步 —— 新设备靠它拉正文，不要再"先读全文算 sha"。
2. `409`/`413` 之外的判定补充：正文按 **Content-Type 黑名单**拒二进制（415），判定在读体之后；413 响应带 `limit_bytes` / `received_bytes`（快照另带 `payload_bytes`）。
3. 快照表边界锁定为 6 张：`books / readingPlans / dominoTiles / dailyThoughtSnapshots / puzzles / userMemories`，**排除 `bookChunks`**；严禁把 BYOK Key 写进快照。
4. 封面：v1.1 一律剔除，不做独立封面接口。
5. 自动同步：rev 一致才静默上传，不一致只提示，绝不自动覆盖。
6. AI 额度保持 40 次/天、6 次/分钟，内存计数，不建额度表。

## 认证

`POST /auth/login` 拿长期 Bearer token，之后所有接口带 `Authorization: Bearer <token>`。
没有注册接口，账号由运维 CLI 建：`sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py add-user <name>`

```bash
curl -X POST https://read.hapc.store/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"<用户名>","invite_code":"<邀请码>","device_name":"iPad"}'
# → {"token":"...","user_id":"...","username":"<用户名>"}
```

Token 存的是 sha256 哈希；同一用户名下只保留最近 20 个有效登录态，旧的自动吊销。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 免鉴权，`{"status":"ok","db":"wal","version":"v1.1"}` |
| POST | `/auth/login` | 换 token |
| POST | `/ai/chat` | 公共测试 AI（服务端 Key），透传 SSE |
| GET | `/cloud/status` | 极轻量：`cloud_rev` / `device_name` / `updated_at` / `summary` |
| GET | `/cloud/snapshot` | 完整 `payload` + `cloud_rev`；没有则 404 `NO_SNAPSHOT` |
| POST | `/cloud/snapshot` | 上传存档，带 `expected_cloud_rev` 做乐观锁 |
| HEAD | `/books/{book_id}/content?sha256=...` | 秒传校验：200 已存在 / 404 需上传 |
| PUT | `/books/{book_id}/content` | 上传 TXT 正文（UTF-8）。二进制文档（`application/epub+zip` / `pdf` / `zip` / `image/*` / `audio/*` / `video/*`）返回 415；`text/plain`、`application/x-www-form-urlencoded`（curl 默认）、`application/octet-stream` 均可 |
| GET | `/books/{book_id}/content` | 按需拉正文，返回 `text/plain`，带 `X-Sha256` / `X-Size` |

### 压缩上传（gzip）

`POST /cloud/snapshot` 与 `PUT /books/{id}/content` 都接受 `Content-Encoding: gzip`（线上前端默认就这么发）。
服务端流式解压并校验解压后体积：超上限返回 `413 PAYLOAD_TOO_LARGE`（防 zip-bomb），压缩体损坏返回 `400 BAD_GZIP`。
CORS 的 `allow_headers` 因此包含 `Content-Encoding`。边界测试：`python3 backend/tests/test_gzip_upload.py`。

### 云存档语义（元气骑士式整体覆盖）

```jsonc
// POST /cloud/snapshot
{
  "device_name": "iPad",
  "expected_cloud_rev": 3,     // 必填（除非 force:true）。首传传 0，漏传 → 400 MISSING_EXPECTED_REV
  "force": false,              // 必须是 JSON 布尔；"false" 字符串会被 400 拒绝
  "summary": {"books": 12, "notes": 340, "days": 27},   // 对比弹窗用，秒级展示
  "payload": { "books": [...], "puzzles": [...], "dominoes": [...], "skills": {...} }
}
```

- 版本一致或 `force=true` → 写入，`cloud_rev + 1`
- 版本不一致 → **409 `CONFLICT_REV`**，body 里带云端现状，前端弹「本地 vs 云端」二选一：
  ```json
  {"error":{"code":"CONFLICT_REV","message":"云端存档已被其他设备更新"},
   "cloud":{"cloud_rev":7,"device_name":"iPhone","updated_at":1766000000,"summary":{...}}}
  ```
  用户选「云端覆盖本地」→ 直接 GET snapshot；选「本地覆盖云端」→ 重发同请求但 `force:true`
- 正文**不在** payload 里，单独走 `book_contents` 表（上限 15MB/本）
- **content key 约定**：多设备必须能算出同一个键，否则秒传永远打不中。推荐 `book_id` 传 `sha256:<正文hex>`，任何设备算出来都一样（服务端对 `{book_id}` 不做语义校验，冒号安全）

### 前端对接要点

1. SSE 只回 `delta.content` 和 `finish_reason`，`reasoning_content` / `id` / `model` / `system_fingerprint` 全部剥掉；以 `data: [DONE]` 结束。
2. 公共测试 AI 限流：**按 user 计**（不是按 token，同一账号换设备共享额度）40 次/天、6 次/分钟。
   - 超每日 → 429 `AI_DAILY_LIMIT`；超每分钟 → 429 `AI_RATE_LIMIT`
   - **失败不扣次数**：上游故障（`AI_UPSTREAM`）和"只出推理、正文 0 字"（`AI_TRUNCATED`）会把额度退还
   - 参数校验（坏 role / 空 messages / 超长提示词）在扣额度之前，不消耗次数
   - 计数在进程内存里，**重启/发版会清零**（只有 root 能重启，实际风险低）；要跨重启持久化就改成 SQLite 每日表
3. 上传正文前先 `HEAD .../content?sha256=<本地摘要>`，200 就跳过上传。
4. 单本正文 >15MB 会被 413 拒绝；快照 >8MB、summary >256KB 同理（payload 只存元数据，TXT 走独立表）。
5. 正文**必须是 UTF-8**：GBK 等编码会在上传时被 400 `INVALID_ENCODING` 挡下（以前用 `errors="replace"` 会静默改坏内容，且下载后 sha256 对不上）。
6. 本地联调跨域：默认放行 `localhost:5173 / localhost:4173 / 127.0.0.1:5173`，可用 `/etc/domino/env` 的 `ALLOWED_ORIGINS`（逗号分隔）改。
5. 静态站行为不变：SPA 回退、`/assets/*` 一年 immutable、`/`、`/sw.js`、`/manifest.webmanifest` 不缓存。

## 错误码

`AUTH_REQUIRED` `AUTH_INVALID` `INVALID_CREDENTIALS` `BAD_JSON` `BAD_REQUEST`
`PAYLOAD_TOO_LARGE` `PROMPT_TOO_LARGE` `SHA_MISMATCH` `EMPTY_CONTENT`
`INVALID_ENCODING` `UNSUPPORTED_MEDIA_TYPE` `MISSING_EXPECTED_REV`
`CONFLICT_REV` `NO_SNAPSHOT` `NO_CONTENT` `CORRUPT_SNAPSHOT`
`AI_UPSTREAM` `AI_EMPTY` `AI_TRUNCATED` `AI_RATE_LIMIT` `AI_DAILY_LIMIT` `AI_NOT_CONFIGURED` `INTERNAL`

- `AI_EMPTY`：上游正常结束但没有任何正文（全被推理占用），**已退还额度**，可直接重试。
- `AI_TRUNCATED`：`max_tokens` 被推理吃光，服务端会自动放大一次预算重试；仍为空才报这个。

上游异常一律返回通用码，不含堆栈、内网地址、上游模型名。

## 运维

压测专用账号由运维用 `make-test-users --prefix qa` 现建：**邀请码只走私下渠道，绝不写进仓库、任务书或文档。**

```bash
# 批量建测试号（一次最多 10 个，已存在的自动跳过）
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py make-test-users --count 5 [--prefix test]

sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py list-users
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py rotate-invite <用户名>
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py revoke-tokens <用户名>
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py stats
systemctl show domino-api -p MemoryCurrent -p MemoryMax
journalctl -u domino-api -n 50 --no-pager
```

Caddy 侧注意：`/api/*` 的 `handle` 必须写在静态 `handle` 之前——Caddy 的 `try_files` 属于 rewrite 阶段，会先于 `handle` 执行，否则 `/api/*` 会被改写成 `/index.html`。
