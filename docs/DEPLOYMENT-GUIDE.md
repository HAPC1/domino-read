# DominoRead 校方部署指南（v2.0.0）

> 本文件取代旧的 `DEPLOYMENT-TASKBOOK.md`（其域名/端口/配额已过时）。
> 参考拓扑为「单机 + Caddy 反代 + 可选 Cloudflare Tunnel」，**不是唯一方案**；校方按实际环境调整域名/TLS/反代即可。

## 0. 组成
- 前端：`dist/`（`npm run build` 产物），静态托管。
- 后端：`backend/`（FastAPI 单 worker + SQLite WAL），监听 `127.0.0.1:18300`（可改）。
- 管理平台：`admin-platform/`（静态单页），**独立子域**（如 `admin.<domain>`），同源 `/api/*` 反代到同一后端。
- 备份：`backend/backup.py` + `domino-backup.timer`（每天 03:30，保留 7 份）。

## 1. 环境要求
- Linux，Python 3.12+，Node 20/24（仅构建期需要）。
- 反代（Caddy/Nginx）终结 TLS，或由 Cloudflare 边缘终结。
- 内存：后端建议 `MemoryMax=256M`（16MB 快照解析峰值高）；机器可用内存 ≥1G。
- 磁盘：正文/快照随用户增长（每用户默认 5GB 上限，可按需调整）。

## 2. 后端安装
```bash
# 1) 用户与目录
sudo useradd --system --home-dir /opt/domino --shell /usr/sbin/nologin domino
sudo install -d -o domino -g domino -m 755 /opt/domino
sudo install -d -o domino -g domino -m 750 /var/lib/domino
sudo install -d -o root   -g domino -m 750 /etc/domino
sudo install -d -o domino -g domino -m 750 /var/backups/domino

# 2) 代码（app.py / schema.py / manage.py / backup.py）
sudo cp app.py schema.py manage.py backup.py README.md /opt/domino/
sudo chown -R domino:domino /opt/domino

# 3) venv + 依赖
sudo python3 -m venv /opt/domino/venv
sudo /opt/domino/venv/bin/pip -q install -r backend/requirements.txt

# 4) 配置（务必 640）
sudo cp backend/deploy/env.example /etc/domino/env
sudo sed -i 's/REPLACE_WITH_REAL_KEY/<你的上游 Key>/' /etc/domino/env
sudo chown root:domino /etc/domino/env && sudo chmod 640 /etc/domino/env

# 5) 初始化库 + 创建管理员（密码交互输入）
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py init
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py add-user admin
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py set-role admin admin
```
> 也可以在后台 `admin-platform` 里「新建用户」，无需 CLI。

## 3. systemd 单元（模板已含 v2.0 推荐值）
用 `backend/deploy/domino-api.service`：
- `--limit-concurrency 128`（**不要用 8**：每个 SSE 常连占 1 个并发槽，50 用户多设备会打满导致全站 503）；
- `MemoryMax=256M` / `MemoryHigh=200M`；
- 默认打开访问日志（已去掉 `--no-access-log`），便于排障；
- `ReadWritePaths=/var/lib/domino`。

备份：`domino-backup.service` + `domino-backup.timer`（`systemctl enable --now domino-backup.timer`）。

## 4. 反代与静态站
- 前端根目录：`/var/www/domino-read/current`（`releases/<ts>` + `current` 软链，原子切换；deploy 脚本可参考仓库 `deploy.sh` 结构）。
- 反代规则（Caddy 示例见 `backend/deploy/Caddyfile.read.hapc.store.snippet`）：
  - `/api/*` → `127.0.0.1:18300`（`flush_interval -1` 以支持 SSE；`trusted_proxies 127.0.0.1 ::1` 以正确透传客户端 IP）；
  - `/assets/*` → `immutable` 长缓存，缺失分包必须 404（不能回退 index.html）；
  - 其余 SPA 回退 `/index.html`，`Cache-Control: no-cache, no-store, must-revalidate`。
- 管理平台：独立子域，同源 `/api/*` 反代到同一后端（免 CORS）；静态 `Cache-Control: no-store`。
- 若前后端分域：必须在 env 配置 `ALLOWED_ORIGINS`（逗号分隔的精确来源）。

## 5. 关键配置（`/etc/domino/env`，全部有代码默认值）
| 键 | 推荐值 | 说明 |
|---|---|---|
| `REGISTER_ENABLED` | `1` | 公开注册开关（关闭后只能管理员建号） |
| `MAX_USERS` | `50` | 公开注册名额（管理员建号不受限） |
| `AI_DAILY_LIMIT` / `AI_BURST_PER_MIN` | `40` / `6` | 按「提问轮次」计次（<=0 不限） |
| `AI_MAX_TOKENS_CAP` | `8192` | 单次回复上限 |
| `MAX_CONTENT_BYTES` / `MAX_SNAPSHOT_BYTES` / `MAX_USER_CONTENT_BYTES` | `50MB` / `16MB` / `5GB` | 经 `/api/v1/auth/config` 的 `limits` 下发前端 |
| `AUTH_LOGIN_MAX_PER_WINDOW` / `AUTH_LOGIN_IP_MAX_PER_WINDOW` | `10` / `60` | 登录「IP+用户名」桶 + 每 IP 总桶（校园网 NAT 友好） |
| `AUTH_REGISTER_MAX_PER_WINDOW` | `3` | 注册每 IP 限速 |
| `TOKEN_TTL_DAYS` | `0` | 0=不过期；>0 按天过期 |
| `MAGPIE_BASE_URL` / `MAGPIE_API_KEY` / `MAGPIE_MODEL` | — | 云端 AI 上游（OpenAI 兼容）；Key 永不下发前端 |
| `DOMINO_DB` | `/var/lib/domino/domino.db` | SQLite 路径 |

## 6. 必须知道的运维注意事项
1. **客户端 IP 透传**：`_client_ip` 优先用 `CF-Connecting-IP`；**不用 Cloudflare 时**，反代必须设置真实 `X-Forwarded-For`（Caddy `trusted_proxies`），否则登录限速会共用同一桶。
2. **备份**：务必启用 `domino-backup.timer`，并定期做一次恢复演练（备份文件为 `*.db.gz`，解压后替换 DB 时停服务或使用 sqlite backup API）。
3. **SSE 并发**：按「用户数 × 设备数」估算 `--limit-concurrency`，必要时把 SSE 路由与普通 API 分端口/分进程。
4. **管理平台**：唯一后台；前端（阅读器）不应出现管理入口。
5. **测试实例域名/文案**：v2.0 前端任务书要求去除 `read-test.hapc.store` 等硬编码；校方部署前以 `docs/FRONTEND-TASKBOOK-v2.0.md` 验收。

## 7. 上线验收清单
- [ ] `GET /api/v1/health` → `{"status":"ok","db":"wal","version":"v2.0.0"}` 且响应含 `X-Frame-Options: DENY`、`Content-Security-Policy: frame-ancestors 'none'`。
- [ ] `GET /api/v1/auth/config` 返回 `limits`（max_book_bytes/max_snapshot_bytes/max_user_content_bytes/ai_max_tokens_cap）。
- [ ] 管理员登录 `admin-platform` 可建号、改配置、看审计；阅读器无管理入口。
- [ ] 注册/登录、上传快照、上传书正文、AI 对话（带 `turn_id`）走通。
- [ ] 备份 timer 已启用，`/var/backups/domino/` 有文件。
- [ ] 390×844 / 1024×768 无横向溢出。
