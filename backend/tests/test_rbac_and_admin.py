#!/usr/bin/env python3
"""RBAC、能力下发与后台管理接口测试（使用临时 SQLite 库，不触碰线上数据）。

    python3 backend/tests/test_rbac_and_admin.py
"""

import os
import sys
import tempfile
from fastapi.testclient import TestClient

_tmpdir = tempfile.TemporaryDirectory()
os.environ["DOMINO_DB"] = os.path.join(_tmpdir.name, "test_domino.db")
os.environ["REGISTER_ENABLED"] = "1"
os.environ["MAX_USERS"] = "10"
os.environ["AI_DAILY_LIMIT"] = "5"
os.environ["MAX_USER_CONTENT_BYTES"] = "1024"

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app  # noqa: E402

app.init_db()
client = TestClient(app.app)

ok = fail = 0


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print("PASS", name)
    else:
        fail += 1
        print("FAIL", name, extra)


# 1) 注册两个用户：alice 与 bob
r1 = client.post("/api/v1/auth/register", json={"username": "alice", "password": "password123"})
r2 = client.post("/api/v1/auth/register", json={"username": "bob", "password": "password123"})
check("注册普通用户成功", r1.status_code == 200 and r2.status_code == 200)
alice_token = r1.json()["token"]
alice_id = r1.json()["user_id"]
bob_token = r2.json()["token"]
bob_id = r2.json()["user_id"]

# 将 alice 设为管理员
conn = app.db()
conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (alice_id,))
conn.close()

# 2) capabilities 校验
cap_bob = client.get("/api/v1/user/capabilities", headers={"Authorization": f"Bearer {bob_token}"})
check("普通用户 capabilities", cap_bob.status_code == 200 and cap_bob.json()["role"] == "user" and cap_bob.json()["features"]["is_admin"] is False)

cap_alice = client.get("/api/v1/user/capabilities", headers={"Authorization": f"Bearer {alice_token}"})
check("管理员 capabilities", cap_alice.status_code == 200 and cap_alice.json()["role"] == "admin" and cap_alice.json()["features"]["is_admin"] is True)

# 3) 越权拦截：普通用户调 /admin/* 返回 403
for path in ("/api/v1/admin/stats", "/api/v1/admin/users", "/api/v1/admin/settings"):
    resp = client.get(path, headers={"Authorization": f"Bearer {bob_token}"})
    check(f"普通用户访问 {path} 被拒", resp.status_code == 403 and resp.json()["error"]["code"] == "FORBIDDEN")

# 4) 管理员查看看板与用户列表
stats_resp = client.get("/api/v1/admin/stats", headers={"Authorization": f"Bearer {alice_token}"})
check("管理员获取 stats", stats_resp.status_code == 200 and stats_resp.json()["total_users"] == 2)

users_resp = client.get("/api/v1/admin/users?q=bob", headers={"Authorization": f"Bearer {alice_token}"})
check("管理员搜索用户", users_resp.status_code == 200 and users_resp.json()["total"] == 1)

# 5) 管理员修改单用户配额 & 停用账号
patch_quota = client.patch(
    f"/api/v1/admin/users/{bob_id}",
    headers={"Authorization": f"Bearer {alice_token}"},
    json={"ai_daily_limit": 100, "max_content_bytes": 2048},
)
check("管理员调整单用户配额", patch_quota.status_code == 200 and patch_quota.json()["ai_daily_limit"] == 100)

disable_bob = client.patch(
    f"/api/v1/admin/users/{bob_id}",
    headers={"Authorization": f"Bearer {alice_token}"},
    json={"is_active": False},
)
check("管理员停用 bob", disable_bob.status_code == 200 and disable_bob.json()["is_active"] is False)

bob_after = client.get("/api/v1/user/capabilities", headers={"Authorization": f"Bearer {bob_token}"})
check("停用后旧 token 立即失效", bob_after.status_code == 401)

# 6) 管理员不能停用或降权自己
self_disable = client.patch(
    f"/api/v1/admin/users/{alice_id}",
    headers={"Authorization": f"Bearer {alice_token}"},
    json={"is_active": False},
)
check("管理员不能停用自己", self_disable.status_code == 400 and self_disable.json()["error"]["code"] == "CANNOT_SELF_DISABLE")

# 7) 全局配置持久化
put_cfg = client.put(
    "/api/v1/admin/settings",
    headers={"Authorization": f"Bearer {alice_token}"},
    json={"register_enabled": False, "allow_byok": True},
)
check("管理员更新全局配置", put_cfg.status_code == 200 and put_cfg.json()["register_enabled"] is False and put_cfg.json()["allow_byok"] is True)

auth_cfg = client.get("/api/v1/auth/config")
check("auth/config 实时反映关闭注册", auth_cfg.status_code == 200 and auth_cfg.json()["register_enabled"] is False)

_tmpdir.cleanup()
print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
