# DominoRead 后端 v1.5.0 · 安装与还原

线上实例：`https://read.hapc.store/api/v1`（单 worker FastAPI + SQLite WAL，`MemoryMax=180M`）

打包内容：

```
app.py             FastAPI 应用（11 个接口 + no-store 中间件 + SSE 代理）
schema.py          SQLite 表结构（app.py / manage.py 共用）
manage.py          运维 CLI：建号 / 批量建测试号 / 轮换邀请码 / 吊销 token / 统计
backup.py          SQLite 热备份（保留 7 份）
README.md          冻结的接口契约（v1.5.0）
deploy/            systemd unit ×3、env.example、Caddyfile 片段
tests/accept.py    接口验收脚本（28 项）
```

---

## 一、从零装一遍

```bash
# 1) 服务用户与目录
sudo useradd --system --home-dir /opt/domino --shell /usr/sbin/nologin domino
sudo install -d -o domino -g domino -m 755 /opt/domino
sudo install -d -o domino -g domino -m 750 /var/lib/domino
sudo install -d -o root   -g domino -m 750 /etc/domino
sudo install -d -o domino -g domino -m 750 /var/backups/domino

# 2) 代码
sudo cp app.py schema.py manage.py backup.py README.md /opt/domino/
sudo chown -R domino:domino /opt/domino

# 3) 独立 venv（不要复用系统 python 的 fastapi，避免被别人升级搞挂）
sudo /usr/bin/python3 -m venv /opt/domino/venv
sudo /opt/domino/venv/bin/pip -q install fastapi "uvicorn[standard]" httpx
sudo chown -R domino:domino /opt/domino/venv

# 4) 配置（务必 chmod 640，里面有上游 Key）
sudo cp deploy/env.example /etc/domino/env
sudo sed -i 's/REPLACE_WITH_REAL_KEY/<真实 Key>/' /etc/domino/env
sudo chown root:domino /etc/domino/env && sudo chmod 640 /etc/domino/env

# 5) 建库 + 首个账号
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py init
# 默认建密码账号：按提示输入两遍密码（不回显）；
# 要建老式邀请码账号（兼容旧前端）则加 --invite <邀请码>。
sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py add-user <用户名>

# 6) 服务
sudo cp deploy/domino-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now domino-api
curl -s http://127.0.0.1:18300/api/v1/health      # {"status":"ok","db":"wal","version":"v1.5.0"}

# 7) 备份定时器
sudo cp deploy/domino-backup.service deploy/domino-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now domino-backup.timer
sudo systemctl start domino-backup                # 手动跑一次验证

# 8) Caddy
#   把 deploy/Caddyfile.read.hapc.store.snippet 合并进 /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy-direct                # 不要 restart
```

## 二、验收

```bash
DOMINO_BASE=http://127.0.0.1:18300/api/v1 \
DOMINO_USER=<用户名> python3 tests/accept.py <密码或邀请码>
# 期望结果：PASS 28 / FAIL 0
```

注意：脚本假定账号是**干净起点**（rev 0、无正文）。跑第二遍前先清空该账号的
`cloud_snapshots` 与 `book_contents`，否则「无存档 404」「未上传 HEAD 404」两项会假失败。

## 三、日常运维

```bash
M="sudo -u domino env DOMINO_DB=/var/lib/domino/domino.db /opt/domino/venv/bin/python /opt/domino/manage.py"
$M list-users
$M add-user alice                            # 默认密码账号（交互输入密码）；--invite <码> 建老式账号
$M set-password alice                        # 重置密码并吊销该用户全部登录态
$M delete-user alice --yes                   # 彻底删号（快照+正文+token）
$M make-test-users --count 5 --prefix test   # 一次最多 10 个，已存在的跳过；密码只在创建时打印一次
$M rotate-invite alice
$M revoke-tokens alice
$M stats

systemctl show domino-api -p MemoryCurrent -p MemoryMax
journalctl -u domino-api -n 50 --no-pager
```

## 四、改代码后

```bash
sudo install -o domino -g domino -m 644 app.py /opt/domino/app.py
sudo systemctl restart domino-api        # 只有这个服务会被重启，Caddy 不动
```

## 五、三条不能忘的坑

1. **Caddy 里 API 的 `handle` 必须在静态 `handle` 之前**。Caddy 的 `try_files` 属 rewrite 阶段、先于 handle 执行，否则 `/api/*` 会被改写成 `index.html`，返回 200 + HTML。
2. **不要给 API 用 `@app.middleware("http")`**（BaseHTTPMiddleware）。它会外包一层 receive/send，大请求体被提前拒绝时客户端收到 `connection reset` 而不是 413。现用的是纯 ASGI 中间件。
3. **备份必须流式压缩**。`backup.py` 用 `shutil.copyfileobj` 分块；改回 `f.read()` 会在库涨到几百 MB 时把整库拉进内存（实测 151MB 库：流式 17MB RSS，一次性读 167MB），凌晨备份足以触发系统 OOM。
4. **正文只收 UTF-8 纯文本**。GBK 需前端转码（`TextDecoder('gbk')`），EPUB/PDF 需先抽文本，否则 400/415。正文键约定 `book_id = sha256:<hex>`，跨设备秒传才成立。
