# DominoRead 管理平台（admin-read-test.hapc.store）

独立于阅读器的 Web 管理后台，只做管理功能，复用测试阅读器后端的 `/api/v1/admin/*`（v1.8 起的能力）：
数据看板、用户管理（配额/停用/重置密码/角色/删除）、全局配置（注册开关、BYOK、默认配额、`allowed_models` 白名单）、审计日志（最近 100 条只读）。

- **线上地址**：https://admin-read-test.hapc.store（仅管理员账号可登录）
- **形态**：单文件静态页 `index.html`（零依赖、零构建、深浅色自适应），`/api/*` 由 Caddy 反代到测试后端 `127.0.0.1:18301`
- **静态根**：`/var/www/domino-admin-test/current`（releases 软链）
- **登录**：`POST /api/v1/auth/login` → 校验 `GET /api/v1/user/capabilities` 的 `features.is_admin`；token 存 `localStorage.domino_admin_token_v1`
- **不依赖**阅读器前端，也不触碰生产 `read.hapc.store`

## 部署（本机）

```bash
# 首次（已完成）：DNS CNAME + cloudflared ingress + Caddy 站点块 + 静态目录，见 skill caddy-site-deploy references/domino-read-api.md
sudo ./deploy.sh          # 发布最新 index.html 到 /var/www/domino-admin-test/releases/<ts> 并原子切 current
sudo ./deploy.sh --dry-run
```

Caddy 站点块形状：`http://admin-read-test.hapc.store`，`handle /api/* → 127.0.0.1:18301`，
其余静态 `root /var/www/domino-admin-test/current`（`Cache-Control: no-store`，`try_files {path} /index.html`）。
