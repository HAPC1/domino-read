# DominoRead 独立管理平台

独立于阅读器的 Web 管理后台（云端唯一管理入口），复用后端 `/api/v1/admin/*` 与 `/api/v1/health` 契约：
数据看板、用户管理（新建/配额/停用/重置密码/角色/删除）、全局配置（注册开关、BYOK、默认配额、`allowed_models` 白名单）、审计日志（最近 100 条只读，中文动作标签与筛选）。

- **形态**：单文件静态页 `index.html`（零依赖、零构建、深浅色自适应），`/api/*` 由反代指向同一后端
- **登录**：`POST /api/v1/auth/login` → 校验 `GET /api/v1/user/capabilities` 的 `features.is_admin`；token 存 `localStorage.domino_admin_token_v1`
- **隔离**：阅读器前端不放任何指向管理平台的入口或链接

## 部署示例

```bash
# 通过环境变量指定站点目录与可选自检地址
ADMIN_WEB_ROOT=/var/www/domino-admin \
ADMIN_CHECK_URL=http://127.0.0.1/ \
ADMIN_HOST=admin.example.edu.cn \
sudo -E ./deploy.sh

# 仅演练
./deploy.sh --dry-run
```

反代配置要点：将 `/api/*` 代理到后端 FastAPI 服务，其余静态文件指向 `$ADMIN_WEB_ROOT/current`（建议加 `Cache-Control: no-store` 与 SPA 回退 `index.html`）。
