# DominoRead 云存档 API v2.0.0

入口：`https://<你的域名>/api/v1`（反代到 `127.0.0.1:18300`，TLS 可在边缘或自建反代终结）

- 服务：`systemctl {status,restart} domino-api`，代码目录 `/opt/domino/`，数据 `/var/lib/domino/domino.db`（SQLite WAL）
- 表结构：`schema.py`（`app.py` 与 `manage.py` 共用，含 `MIGRATIONS`）
- 配置：`/etc/domino/env`（`chmod 640 root:domino`），云端内置 AI 的 Key 只在这里，**永不下发前端**
- 内存硬限：`MemoryMax=256M`（`MemoryHigh=200M`）；大请求体串行化 + `--limit-concurrency 128`（多设备 SSE 常连会占并发槽，见 deploy 模板注释）
- 所有 API 响应带 `Cache-Control: no-store`（浏览器/Cloudflare/SW 都不该缓存；但 **Cache API 不认这个头**，前端 SW 仍必须显式放行 `/api/`）
- 备份：`domino-backup.timer` 每天 03:30，`/var/backups/domino/`，保留 7 份

## v2.0.0 变更（校方交付版 · 后端）

- `GET /api/v1/auth/config` 新增 `limits`：`{max_book_bytes, max_snapshot_bytes, max_user_content_bytes, ai_max_tokens_cap}`（限额单一来源，前端不再写死 50MB/16MB/5GB）。
- `POST /api/v1/ai/chat` 接受可选 `turn_id`（4–64 位 `[A-Za-z0-9_-]`）：**同一轮提问只计 1 次额度**（同一 `turn_id` 的附带调用不重复扣）；失败退款同时释放 turn 标记；缺省 `turn_id` 退化为按请求计（兼容旧客户端）。请求体样例：`{"messages":[…],"stream":true,"turn_id":"chat-1712345678-abcd"}`。
- 登录限速改为双桶：`IP+用户名`（`AUTH_LOGIN_MAX_PER_WINDOW`，默认 10/分）+ 每 IP 总桶（`AUTH_LOGIN_IP_MAX_PER_WINDOW`，默认 60/分），校园网 NAT 下不连坐；`AUTH_REGISTER_MAX_PER_WINDOW` 等均可环境变量配置。
- 新增 `DELETE /api/v1/books/{book_id}/content`：清空该用户这本书的云端正文，返回 `{ok, deleted}`（回收站彻底清理时调用）。
- 新增 `api_tokens.expires_at` 列（MIGRATIONS 增量）与 `TOKEN_TTL_DAYS`（默认 0=永不过期）；`require_user` 校验未过期。
- 所有 API 响应新增安全头：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Content-Security-Policy: frame-ancestors 'none'`（叠加 no-store）。
- 部署模板：`deploy/env.example` 补全全部 env 键；`deploy/domino-api.service` 默认 `--limit-concurrency 128`、`MemoryMax=256M`、打开访问日志；新增 `backend/requirements.txt`。
- 仓库新增 `scripts/check_licenses.py`（零 GPL 扫描）；CI 改为全分支触发并含后端测试与许可扫描；新增测试 `backend/tests/test_v20_backend.py`（21 项）。

## v1.9.0 变更（后台建号与 UI/UX 落地）

- 新增 `POST /api/v1/admin/users`：管理员直接创建账号（`{username, password, role?}`，role 默认 `user`），校验用户名/密码规则与重名 409，写入 `create_user` 审计日志；不受公开注册开关与 `max_users` 限制。返回 `{user_id, username, role}`。
- （前端配套）v1.9.0 界面与可访问性整改见根目录 `README.md` 的 v1.9.0 段。

## v1.8.1 变更（实时同步 SSE）

- 新增 `GET /api/v1/cloud/events`（SSE，`text/event-stream`，15s 心跳 `: ping`）：连接建立先发 `{"type":"hello","cloud_rev":N,...}` 补收断线期间错过的变更；`POST /cloud/snapshot` 上传成功后向该账号所有在线订阅推送 `{"type":"cloud_rev","cloud_rev":N,...}`。
- 订阅表为进程内 `dict[user_id] → set[asyncio.Queue]`：每账号上限 32 条连接，队列满丢最旧（永远拿到最新 rev），断连自动清理。
- 前端 `DominoCloud.subscribeCloudEvents`（fetch 流式读取，带 Authorization 头）+ App 里指数退避重连；收到 rev 变化复用现有 `runForegroundCloudSync(true)`（冲突保护不变），本机改动上传防抖 4s → 1.5s。
- **部署注意**：SSE 长连接占用 uvicorn `--limit-concurrency` 名额（原 8），多设备常连需上调（测试实例已改 32）。

## v1.8.0 变更（体验深化与运营闭环）

- **无感引导（P0）**：`CloudLoginModal` 登录/注册成功后若云端 `cloud_rev === 0` 且本地有书，立即静默首传（`autoFirstUploadIfCloudEmpty`）并提示进度，不再等前台同步周期；设置页在「仅本地单机」且藏书 > 3、7 天未导出备份时展示一次导出 JSON 备份的温和提醒。
- **管理后台增强（P1）**：
  - 新表 `admin_audit_logs` 记录配额调整 / 停用 / 改全局配置 / 重置密码 / 删号 / 自助注销，`GET /api/v1/admin/audit-logs?limit=100` 只读查看最近 100 条。
  - `DELETE /api/v1/admin/users/{user_id}` 级联清理快照/正文/AI 用量/Token（禁止删自己）；`POST /api/v1/user/delete-account` 普通用户校验密码后自助注销并清空云端数据（本机 IndexedDB 不受影响）。
  - `system_settings.allowed_models` 白名单：`GET/PUT /api/v1/admin/settings` 读写，`/api/v1/user/capabilities` 与 `/api/v1/ai/models` 下发；普通用户 `/api/v1/ai/chat` 仅可使用白名单内模型（否则 `400 MODEL_NOT_ALLOWED`）。
- **阅读闭环（P2）**：阅读页 AI 抽屉顶部显示普通用户「今日剩余次数」（限额开启时）；书末总结按每批 ≤ 10 块拼图分批聚类后合并（单批失败本地兜底）；尾页海报自适应字号避免与页脚重叠，移动端同步导出 PNG。

## v1.7.0 变更（RBAC 与后台管理）

在 v1.6.0 单用户基线上重新开放多账号与后台管理：

- **用户角色与状态**：`users` 新增 `role`（`admin` / `user`，默认 `user`）、`is_active`（停用后旧 token 立即失效）、`max_content_bytes` / `ai_daily_limit`（每用户配额覆盖，`null` 表示用全局默认）。
- **全局配置**：新表 `system_settings`（`register_enabled` / `max_users` / `default_max_content_bytes` / `default_ai_daily_limit` / `default_ai_model` / `allow_byok`），`GET|PUT /api/v1/admin/settings` 可在线修改，覆盖 env 默认值。
- **AI 用量台账**：新表 `ai_usage_daily`（`user_id` + `date_key` 计数），供能力查询与后台统计。
- **能力下发**：`GET /api/v1/user/capabilities` 返回角色、配额用量、AI 限额与默认模型、功能开关（`is_admin` / `allow_byok` / `allow_eval_lab`）。
- **后台接口**：`GET /api/v1/admin/stats`、`GET /api/v1/admin/users?q=`（搜索/分页）、`PATCH /api/v1/admin/users/{id}`（角色/停用/配额）、`POST /api/v1/admin/users/{id}/reset-password`、`GET|PUT /api/v1/admin/settings`；非管理员一律 403。
- **运维 CLI**：`manage.py set-role <name> <admin|user>`。
- **前端**：首次进入的「纯本地单机 vs 云端账号同步」引导（`ModeOnboardingModal`）、设置页对普通用户隐藏 BYOK/评测实验室、管理后台 `AdminView`。

## v1.6.0 变更（个人独享版）

- **关闭公开注册**：新增 `REGISTER_ENABLED`（默认 `0`），关闭时 `POST /auth/register` 直接返回 `403 REGISTER_DISABLED`，`GET /auth/config` 返回 `register_enabled: false`，`MAX_USERS=1`。
- **取消云端内置 AI 限流**：`AI_DAILY_LIMIT=0`、`AI_BURST_PER_MIN=0`（`<= 0` 表示不限），`AI_MAX_TOKENS_CAP=8192`。
- **放宽个人同步配额**：单本正文 `50MB`（`MAX_CONTENT_BYTES=52428800`）、快照 `16MB`（`MAX_SNAPSHOT_BYTES=16777216`）、总正文配额 `5GB`（`MAX_USER_CONTENT_BYTES=5368709120`，`<= 0` 表示不限）。

## v1.5.0 变更（仓库整合版）

本版把 1.1.4 的前端与 1.2.0 的后端合成一个可交付整体，版本号统一为 `v1.5.0`：

- 后端能力与 v1.2.0 相同：开放注册 API、密码/邀请码双凭据登录、按 IP 限速、每用户 200MB 正文配额。
- 仓库前端提供登录 / 注册双 tab：密码 8–128 位，注册成功自动登录；老账号仍可输入原邀请码，验过后自动升级成密码哈希。
- 灵感画布新增手机横屏模式（整块画布旋转 90° 铺满横屏，`screen.orientation.lock` 只作渐进增强）。
- gzip 上传、快照乐观锁、AI 网关等协议不变，1.1.4 的客户端可以直接接这个后端。

## v1.2.0 变更（开放注册 + 配额）

接口形状向后兼容：老前端只传 `invite_code` 仍能登录，老账号数据不动。

1. **开放注册**：新增 `POST /auth/register`、`GET /auth/config`。
   - 用户名 3–24 位，`^[a-z0-9][a-z0-9_.-]*$`，服务端统一转小写；密码 8–128 位
   - 密码用 PBKDF2-HMAC-SHA256（24 万轮，随机盐），**哈希在取号之前算**，且放线程池（否则单 worker 上所有 SSE 流被卡 ~0.1s）
   - 全局用户数上限 `MAX_USERS=50`（线上值），满了返回 `403 REGISTER_FULL`（带 `max_users`）；重名 `409 USERNAME_TAKEN`
   - 「查总数 → 插入」在 `BEGIN IMMEDIATE` 内完成，并发注册不会超发名额
   - 按 IP 限速 3 次/分钟（登录 10 次/分钟），超限 `429 AUTH_RATE_LIMITED`
2. **登录改为「密码优先，邀请码兜底」**：`POST /auth/login` 同时接受 `password` 和 `invite_code` 字段。
   - 有 `password_hash` 的账号按密码验；老账号（`password_hash` 为 NULL）按明文邀请码验，**验成功后顺势升级成密码哈希** —— 老用户照旧输邀请码就能登录，但库里从此不再存明文凭据
   - 用户名不存在时也做一次等量哈希校验，防用户名枚举
   - 邀请码比较用 bytes（`hmac.compare_digest` 对非 ASCII 串会抛 `TypeError`）；中文/乱码凭据返回 401 而不是 500
   - 每个用户名下只保留最近 `MAX_TOKENS_PER_USER=20` 个有效登录态，旧的自动吊销
3. **每用户正文存储配额**：`MAX_USER_CONTENT_BYTES=200MB`（线上值），超限 `413 USER_QUOTA_EXCEEDED`（带 `limit_bytes` / `used_bytes`）。
   - 覆盖同一本书只按增量计（`used - old_size + size`），替换一本 8MB 的书不该再扣 8MB
   - 已用量在 `BEGIN IMMEDIATE` 内计算，两个并发上传不会双双「还够」而超发
4. **gzip 请求体（1.1.4 起已支持，本版未改）**：`Content-Encoding: gzip` 的正文上传与 JSON 请求体都会先解压，**解压后按各自上限判定**（正文 15MB / 快照 8MB+256KB+64KB），防 zip-bomb：超限 `413 PAYLOAD_TOO_LARGE`（带 `limit_bytes`），坏包 `400 BAD_GZIP`。
5. **快照乐观锁校验收紧**：`force` 必须是 JSON 布尔（字符串 `"false"` 直接 400）；`expected_cloud_rev` 必须是真整数，`true` / `1.7` / `"1"` 一律 400 —— `int()` 会把它们静默转成合法版本号，等于绕过乐观锁。
6. `manage.py` 新增两个运维命令：`set-password`（重置密码并吊销该用户全部登录态）、`delete-user --yes`（彻底删除用户及其快照/正文/token，用来清误注册账号腾名额）。
7. 正文接口的 Content-Type 黑名单补上 `application/x-zip-compressed`、`application/msword`。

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

### 注册（v1.2.0 起开放）

```bash
curl -X POST https://read.hapc.store/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"********","device_name":"iPad"}'
# → {"token":"...","user_id":"...","username":"alice"}
```

- 用户名：3–24 位，小写字母/数字/`_` `.` `-`，必须以字母或数字开头，服务端转小写
- 密码：8–128 位；`400 BAD_USERNAME` / `400 BAD_PASSWORD` 为格式错误
- 全局上限 50 人（`MAX_USERS`）：`403 REGISTER_FULL`；重名 `409 USERNAME_TAKEN`
- 按 IP 限速 3 次/分钟：`429 AUTH_RATE_LIMITED`（body 带 `retry_after_sec`，响应头带 `Retry-After`）

登录页用 `GET /auth/config`（免鉴权）判断是否还能注册：

```json
{"register_enabled": true, "max_users": 50, "username_min": 3, "username_max": 24,
 "password_min": 8, "password_max": 128}
```

### 登录

```bash
curl -X POST https://read.hapc.store/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"********","device_name":"iPad"}'
# → {"token":"...","user_id":"...","username":"alice"}
```

- 字段二选一：`password`（新账号）或 `invite_code`（老前端/老账号），两者都按「凭据」处理
- 老账号用邀请码登录成功后会**自动升级为密码哈希**，之后照常输入原邀请码即可（等同密码）
- 登录按 IP 限速 10 次/分钟；凭据错误统一 `401 INVALID_CREDENTIALS`（不区分用户名是否存在）
- 没有凭据的账号仍可由运维 CLI 建：`sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py add-user <name>`

Token 存的是 sha256 哈希；同一用户名下只保留最近 20 个有效登录态，旧的自动吊销。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 免鉴权，`{"status":"ok","db":"wal","version":"v2.0.0"}` |
| GET | `/auth/config` | 免鉴权，注册开关与用户名/密码长度约束 |
| POST | `/auth/register` | 开放注册，直接返回 token（受 `MAX_USERS` 与 IP 限速约束） |
| POST | `/auth/login` | 换 token（`password` 或 `invite_code`） |
| POST | `/ai/chat` | 公共测试 AI（服务端 Key），透传 SSE |
| GET | `/cloud/status` | 极轻量：`cloud_rev` / `device_name` / `updated_at` / `summary` |
| GET | `/cloud/snapshot` | 完整 `payload` + `cloud_rev`；没有则 404 `NO_SNAPSHOT` |
| POST | `/cloud/snapshot` | 上传存档，带 `expected_cloud_rev` 做乐观锁；支持 gzip 体 |
| HEAD | `/books/{book_id}/content?sha256=...` | 秒传校验：200 已存在 / 404 需上传 |
| PUT | `/books/{book_id}/content` | 上传 TXT 正文（UTF-8）。二进制文档（`application/epub+zip` / `pdf` / `zip` / `image/*` / `audio/*` / `video/*`）返回 415；`text/plain`、`application/x-www-form-urlencoded`（curl 默认）、`application/octet-stream` 均可 |
| GET | `/books/{book_id}/content` | 按需拉正文，返回 `text/plain`，带 `X-Sha256` / `X-Size` |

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
- `expected_cloud_rev` 必须是真整数：`true`、`1.7`、`"1"` 都返回 400（否则等于绕过乐观锁）
- 正文**不在** payload 里，单独走 `book_contents` 表（上限 15MB/本，每人合计 200MB）
- **content key 约定**：多设备必须能算出同一个键，否则秒传永远打不中。推荐 `book_id` 传 `sha256:<正文hex>`，任何设备算出来都一样（服务端对 `{book_id}` 不做语义校验，冒号安全）

### 前端对接要点

1. SSE 只回 `delta.content` 和 `finish_reason`，`reasoning_content` / `id` / `model` / `system_fingerprint` 全部剥掉；以 `data: [DONE]` 结束。
2. 公共测试 AI 限流：**按 user 计**（不是按 token，同一账号换设备共享额度）40 次/天、6 次/分钟。
   - 超每日 → 429 `AI_DAILY_LIMIT`；超每分钟 → 429 `AI_RATE_LIMIT`
   - **失败不扣次数**：上游故障（`AI_UPSTREAM`）和"只出推理、正文 0 字"（`AI_TRUNCATED` / `AI_EMPTY`）会把额度退还
   - 参数校验（坏 role / 空 messages / 超长提示词）在扣额度之前，不消耗次数
   - 计数在进程内存里，**重启/发版会清零**（只有 root 能重启，实际风险低）；要跨重启持久化就改成 SQLite 每日表
3. 上传正文前先 `HEAD .../content?sha256=<本地摘要>`，200 就跳过上传。
4. 单本正文 >15MB 会被 413 拒绝；快照 >8MB、summary >256KB 同理（payload 只存元数据，TXT 走独立表）。每人正文总量 >200MB → `413 USER_QUOTA_EXCEEDED`，前端应提示删除云端不用的书。
5. 正文**必须是 UTF-8**：GBK 等编码会在上传时被 400 `INVALID_ENCODING` 挡下（以前用 `errors="replace"` 会静默改坏内容，且下载后 sha256 对不上）。
6. 大请求体可以 `Content-Encoding: gzip` 压缩上传，服务端按**解压后**体积判定上限；坏包返回 400 `BAD_GZIP`。
7. 本地联调跨域：默认放行 `localhost:5173 / localhost:4173 / 127.0.0.1:5173`，可用 `/etc/domino/env` 的 `ALLOWED_ORIGINS`（逗号分隔）改。
8. 静态站行为不变：SPA 回退、`/assets/*` 一年 immutable、`/`、`/sw.js`、`/manifest.webmanifest` 不缓存。

## 错误码

`AUTH_REQUIRED` `AUTH_INVALID` `AUTH_RATE_LIMITED` `INVALID_CREDENTIALS`
`BAD_USERNAME` `BAD_PASSWORD` `USERNAME_TAKEN` `REGISTER_FULL`
`BAD_JSON` `BAD_GZIP` `BAD_REQUEST`
`PAYLOAD_TOO_LARGE` `PROMPT_TOO_LARGE` `USER_QUOTA_EXCEEDED` `SHA_MISMATCH` `EMPTY_CONTENT`
`INVALID_ENCODING` `UNSUPPORTED_MEDIA_TYPE` `MISSING_EXPECTED_REV`
`CONFLICT_REV` `NO_SNAPSHOT` `NO_CONTENT` `CORRUPT_SNAPSHOT`
`AI_UPSTREAM` `AI_EMPTY` `AI_TRUNCATED` `AI_RATE_LIMIT` `AI_DAILY_LIMIT` `AI_NOT_CONFIGURED` `INTERNAL`

- `AI_EMPTY`：上游正常结束但没有任何正文（全被推理占用），**已退还额度**，可直接重试。
- `AI_TRUNCATED`：`max_tokens` 被推理吃光，服务端会自动放大一次预算重试；仍为空才报这个。
- `USER_QUOTA_EXCEEDED`：该用户云端正文总量超 200MB，带 `limit_bytes` / `used_bytes`；删书后自动释放。

上游异常一律返回通用码，不含堆栈、内网地址、上游模型名。

## 运维

压测专用账号由运维用 `make-test-users --prefix qa` 现建：**密码/邀请码只走私下渠道，绝不写进仓库、任务书或文档。**

```bash
# 批量建测试号（一次最多 10 个，已存在的自动跳过）
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py make-test-users --count 5 [--prefix test]

sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py list-users
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py add-user <name>          # 默认密码账号（交互输入密码）；--invite 建老式账号
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py set-password <name>      # 重置密码并吊销全部登录态
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py delete-user <name> --yes # 彻底删号（快照+正文+token）
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py rotate-invite <name>
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py revoke-tokens <name>
sudo -u domino /opt/domino/venv/bin/python /opt/domino/manage.py stats
systemctl show domino-api -p MemoryCurrent -p MemoryMax
journalctl -u domino-api -n 50 --no-pager
```

### 线上参数（`/etc/domino/env`，2026-12-11 核对）

| 变量 | 线上值 | 含义 |
|---|---|---|
| `MAX_USERS` | 50 | 全局账号上限，满则关闭注册 |
| `MAX_CONTENT_BYTES` | 15728640（15MB） | 单本正文上限 |
| `MAX_SNAPSHOT_BYTES` | 8388608（8MB） | 快照 payload 上限 |
| `MAX_USER_CONTENT_BYTES` | 209715200（200MB） | 每用户正文总量上限 |
| `AI_DAILY_LIMIT` | 40 | 公共测试 AI 每日次数 |
| `AI_BURST_PER_MIN` | 6 | 公共测试 AI 每分钟次数 |

Caddy 侧注意：`/api/*` 的 `handle` 必须写在静态 `handle` 之前——Caddy 的 `try_files` 属于 rewrite 阶段，会先于 `handle` 执行，否则 `/api/*` 会被改写成 `/index.html`。
