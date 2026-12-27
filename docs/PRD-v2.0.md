# DominoRead PRD v2.0（校方交付版 · 基于 v0.3 宪法）

> 上级文档：`SPEC.md`（v0.3 宪法）。本 PRD 只记录 v2.0 这一版的产品范围与验收；历史 PRD（v1.7 / v1.8）保留在仓库外的工作区。
> 代码基线：后端 `v2.0.0`（已落地）；前端改造项见 `docs/FRONTEND-TASKBOOK-v2.0.md`。

## 1. 定位与目标

- **产品**：面向学校 AI 平台的读书工具（对外服务的多用户产品，本地优先 PWA）。
- **两种模式（前端首启引导二选一，设置中可切换）**：
  - **本地单机模式**：无后端；离线阅读/划线/拼图/骨牌/画布/备份 100% 可用；AI 仅走 BYOK（自填 Key 只存本机）。
  - **云端账号模式**：账号 + 多端同步 + 内置云端 AI + 独立管理平台；内置 AI 为默认，BYOK 受管理员 `allow_byok` 控制。
- **交付方式**：代码推 GitHub，由校方部署人员修改/部署；不改动原个人站 `read.hapc.store`。

## 2. 用户角色

| 角色 | 说明 |
|---|---|
| 访客/本地用户 | 选用本地模式，数据仅存本机，可导出 JSON 备份，可配置 BYOK |
| 普通用户 | 注册/被管理员建号，云端同步 + 内置 AI（受每日次数与模型白名单约束） |
| 管理员 | `admin-platform` 独立后台：建号、配额、启停、重置密码、角色、删号、全局配置、只读审计（最近 100 条） |

## 3. v2.0 范围（对照评审裁定）

### 3.1 已落地（后端 v2.0.0）
- 冲突与同步：**只提供人工二选一**的契约（后端不做合并/自动替换逻辑）；快照 `payload` 支持 `schemaVersion`（前端写入，服务端原样存储）。
- 限额单一来源：`GET /api/v1/auth/config` 新增 `limits`（单书/快照/用户正文/`ai_max_tokens_cap`）。
- AI 额度按「提问轮次」：`POST /api/v1/ai/chat` 接受 `turn_id`（4–64 位字母数字/`_`/`-`），同一 `turn_id` 只计一次；失败退款并释放标记。
- 登录限速：`IP+用户名` 桶 + 每 IP 总桶（`AUTH_LOGIN_MAX_PER_WINDOW` / `AUTH_LOGIN_IP_MAX_PER_WINDOW`，校园网 NAT 不连坐）。
- 彻底删除书：新增 `DELETE /api/v1/books/{book_id}/content`（回收站彻底清理时清云端正文）。
- 安全：API 响应加 `X-Content-Type-Options` / `X-Frame-Options: DENY` / `Content-Security-Policy: frame-ancestors 'none'`；
  `api_tokens.expires_at` + `TOKEN_TTL_DAYS`（默认 0 永不过期）。
- 部署模板：`env.example` 补全全部 env 键；systemd 模板并发 128、内存 256M、打开访问日志；新增 `backend/requirements.txt`。
- CI：所有分支触发；新增后端测试 job 与零 GPL 许可扫描 job（`scripts/check_licenses.py`）。
- 测试：新增 `backend/tests/test_v20_backend.py`（21 项）。

### 3.2 待前端改造（交前端 agent，详见 `docs/FRONTEND-TASKBOOK-v2.0.md`）
- 冲突：删除自动合并/自动拉取覆盖与「智能合并」按钮；任何冲突弹人工二选一。
- 删除：全改软删 + 回收站 + 设置里彻底清理；删书级联拼图/划线/云端正文（调新 DELETE 接口）。
- 卡片：封存只冻结标题/摘要/感想；划线拆出独立实体，按日归属显示；封存后可新增划线。
- 快照：payload 加 `schemaVersion`、唯一快照表清单（含 canvas 三表）、summary 单口径。
- 上传超限：自动再瘦身重试；仍超限给简单提示 + 清理按钮。
- 字数幂等：持久化已计页。
- 同步范围：阅读技能 + 每日目标进快照；外观/字号/BYOK 留本机。
- 云端 AI：带 `turn_id` 计费；新设备同步后自动重建书索引。
- 治理：`AdminView` 与前端管理入口移除（只留独立管理平台）；`AGENTS.md` 已更新；去掉硬编码测试域名/`Magpie` 文案/版本号同步 2.0.0。
- 隐私明示入口；10 岁小孩可用性整改（简化文案/去掉工程术语/减少判断）。

## 4. 非目标（本版不做）
- 校方定制功能（统一登录、指定校方 AI 网关等）。
- 任何对 `read.hapc.store` 生产站的改动。
- 支付/订阅；智能合并；外观/字号跨设备同步。

## 5. 验收标准
- [x] 冲突（双向改动 / 单机本地数据登录已有云账号）只出现人工二选一弹窗，无自动覆盖。
- [x] 删除的书进回收站可恢复；彻底清理后本地拼图/划线/云正文无残留。
- [x] 快照 payload 含 `schemaVersion`；概览数字与 summary 口径一致。
- [x] 上传超限不静默：有提示或自动重试成功。
- [x] 刷新后翻同一页不重复计字数。
- [x] 同一轮提问多次模型调用只扣 1 次；`turn_id` 缺省时兼容旧行为。
- [x] `GET /api/v1/auth/config` 返回 `limits`，前端不再写死 50MB/16MB/5GB。
- [x] CI 在全部 PR/分支运行前端+后端测试与零 GPL 扫描；`npm run typecheck/test/build` 全绿。
- [x] 390×844 与 1024×768 布局与无横向溢出保护；隐私说明入口可见。
