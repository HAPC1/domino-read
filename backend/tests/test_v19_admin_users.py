#!/usr/bin/env python3
"""v1.9 特性测试：管理员后台新建用户接口 POST /api/v1/admin/users。

使用临时 SQLite 库，不触碰线上数据：
    python3 backend/tests/test_v19_admin_users.py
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


def auth(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}"}


# 准备：注册一个管理员 + 一个普通用户
r_admin = client.post("/api/v1/auth/register", json={"username": "root1", "password": "password123"})
r_user = client.post("/api/v1/auth/register", json={"username": "normal1", "password": "password123"})
check("注册 root1 / normal1", r_admin.status_code == 200 and r_user.status_code == 200)
admin_tok, admin_id = r_admin.json()["token"], r_admin.json()["user_id"]
user_tok = r_user.json()["token"]

conn = app.db()
conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (admin_id,))
conn.close()

# 1. 管理员新建普通用户
r = client.post(
    "/api/v1/admin/users",
    headers=auth(admin_tok),
    json={"username": "newbie", "password": "password123", "role": "user"},
)
check("管理员新建用户 200", r.status_code == 200, r.text[:200])
new_uid = r.json().get("user_id", "") if r.status_code == 200 else ""
check("返回 user_id/username/role",
      bool(new_uid) and r.json().get("username") == "newbie" and r.json().get("role") == "user")

# 2. 新用户可正常登录
r_login = client.post(
    "/api/v1/auth/login",
    json={"username": "newbie", "password": "password123", "device_name": "cli"},
)
check("新用户可登录", r_login.status_code == 200 and "token" in r_login.json())

# 3. 审计日志出现 create_user
r_logs = client.get("/api/v1/admin/audit-logs?limit=10", headers=auth(admin_tok))
logs = r_logs.json().get("logs", []) if r_logs.status_code == 200 else []
check("审计日志记录 create_user",
      any(l.get("action") == "create_user" and l.get("target_name") == "newbie" for l in logs),
      str(logs[:3])[:300])

# 4. 重复用户名 409
r_dup = client.post(
    "/api/v1/admin/users",
    headers=auth(admin_tok),
    json={"username": "newbie", "password": "password123"},
)
check("重复用户名 409", r_dup.status_code == 409 and r_dup.json()["error"]["code"] == "USERNAME_TAKEN",
      r_dup.text[:200])

# 5. 非法用户名/短密码 400
r_badname = client.post(
    "/api/v1/admin/users",
    headers=auth(admin_tok),
    json={"username": "Bad Name!", "password": "password123"},
)
check("非法用户名 400", r_badname.status_code == 400)
r_badpw = client.post(
    "/api/v1/admin/users",
    headers=auth(admin_tok),
    json={"username": "okname", "password": "123"},
)
check("短密码 400", r_badpw.status_code == 400)

# 6. 普通用户调用 403
r_forbid = client.post(
    "/api/v1/admin/users",
    headers=auth(user_tok),
    json={"username": "sneak", "password": "password123"},
)
check("普通用户 403", r_forbid.status_code == 403)

# 7. 管理员可创建另一个管理员（role=admin）
r_admin2 = client.post(
    "/api/v1/admin/users",
    headers=auth(admin_tok),
    json={"username": "root2", "password": "password123", "role": "admin"},
)
check("可创建 admin 角色", r_admin2.status_code == 200 and r_admin2.json().get("role") == "admin")

print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
