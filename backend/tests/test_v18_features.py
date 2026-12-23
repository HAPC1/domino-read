#!/usr/bin/env python3
"""v1.8 特性测试：模型白名单、管理员审计日志、删除用户级联清理、用户自助注销。

使用临时 SQLite 库，不触碰线上数据：
    python3 backend/tests/test_v18_features.py
"""

import os
import sys
import tempfile
import time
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


def auth(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}"}


r1 = client.post("/api/v1/auth/register", json={"username": "alice", "password": "password123"})
r2 = client.post("/api/v1/auth/register", json={"username": "bob", "password": "password123"})
check("注册 alice / bob", r1.status_code == 200 and r2.status_code == 200)
alice_tok, alice_id = r1.json()["token"], r1.json()["user_id"]
bob_tok, bob_id = r2.json()["token"], r2.json()["user_id"]

conn = app.db()
conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (alice_id,))
conn.close()

# ---- 1. allowed_models 白名单 ----
s = client.get("/api/v1/user/capabilities", headers=auth(bob_tok))
check("默认 allowed_models 仅含默认模型",
      s.status_code == 200 and s.json()["ai"]["allowed_models"] == ["auto/deepseek-flash"],
      s.text[:200])

r = client.put("/api/v1/admin/settings", headers=auth(alice_tok),
               json={"default_ai_model": "auto/deepseek-flash", "allowed_models": "not-a-list"})
check("allowed_models 非数组 400", r.status_code == 400, f"{r.status_code} {r.text[:120]}")

r = client.put("/api/v1/admin/settings", headers=auth(alice_tok),
               json={"allowed_models": ["bad model id!", "x"]})
check("allowed_models 非法模型 ID 400", r.status_code == 400, f"{r.status_code} {r.text[:120]}")

r = client.put("/api/v1/admin/settings", headers=auth(alice_tok),
               json={"allowed_models": ["auto/deepseek-flash", "auto/glm", "auto/kimi"]})
check("管理员配置 3 个 allowed_models", r.status_code == 200
      and r.json().get("allowed_models") == ["auto/deepseek-flash", "auto/glm", "auto/kimi"],
      f"{r.status_code} {r.text[:200]}")

s = client.get("/api/v1/user/capabilities", headers=auth(bob_tok))
check("普通用户 capabilities 下发白名单",
      s.status_code == 200 and s.json()["ai"]["allowed_models"] == ["auto/deepseek-flash", "auto/glm", "auto/kimi"],
      s.text[:200])

r = client.post("/api/v1/ai/chat", headers=auth(bob_tok),
                json={"messages": [{"role": "user", "content": "hi"}], "model": "auto/forbidden"})
check("普通用户用白名单外模型被拒 400 MODEL_NOT_ALLOWED",
      r.status_code == 400 and r.json().get("error", {}).get("code") == "MODEL_NOT_ALLOWED",
      f"{r.status_code} {r.text[:160]}")

# ---- 2. 审计日志 ----
s = client.get("/api/v1/admin/audit-logs", headers=auth(bob_tok))
check("普通用户访问审计日志 403", s.status_code == 403, s.text[:120])

s = client.get("/api/v1/admin/audit-logs", headers=auth(alice_tok))
logs = s.json().get("logs", []) if s.status_code == 200 else []
check("审计日志记录全局配置修改",
      s.status_code == 200 and any(l["action"] == "update_settings" and "allowed_models" in l["summary"] for l in logs),
      s.text[:300])

r = client.patch(f"/api/v1/admin/users/{bob_id}", headers=auth(alice_tok),
                 json={"max_content_bytes": 2048, "ai_daily_limit": 7})
check("管理员调整配额", r.status_code == 200, r.text[:120])
s = client.get("/api/v1/admin/audit-logs", headers=auth(alice_tok))
logs = s.json().get("logs", [])
check("审计日志记录配额调整",
      any(l["action"] == "update_user" and l["target_name"] == "bob" and "2048" in l["summary"] for l in logs),
      s.text[:400])

r = client.post(f"/api/v1/admin/users/{bob_id}/reset-password", headers=auth(alice_tok),
                json={"password": "newpassword123"})
check("管理员重置密码", r.status_code == 200, r.text[:120])
s = client.get("/api/v1/admin/audit-logs", headers=auth(alice_tok))
check("审计日志记录重置密码",
      any(l["action"] == "reset_password" and l["target_name"] == "bob" for l in s.json()["logs"]),
      s.text[:300])
# 重置密码吊销了旧 token，重新登录拿新 token
r = client.post("/api/v1/auth/login", json={"username": "bob", "password": "newpassword123"})
bob_tok = r.json()["token"]

# ---- 3. 管理员删除用户：级联清理 ----
# 给 bob 塞入快照 / 正文 / AI 用量行，验证删除时一并清理
conn = app.db()
now = int(time.time())
conn.execute(
    "INSERT INTO cloud_snapshots (user_id, cloud_rev, device_name, summary_json, payload_json, updated_at)"
    " VALUES (?, 1, 'test', '{}', '{}', ?)", (bob_id, now))
conn.execute(
    "INSERT INTO book_contents (user_id, book_id, sha256, content, size_bytes, updated_at)"
    " VALUES (?, 'sha256:abc', 'abc', 'hello', 5, ?)", (bob_id, now))
conn.execute(
    "INSERT INTO ai_usage_daily (user_id, date_key, count, updated_at) VALUES (?, '2026-12-23', 2, ?)",
    (bob_id, now))
conn.close()

r = client.delete(f"/api/v1/admin/users/{alice_id}", headers=auth(alice_tok))
check("管理员不能删除自己 400 CANNOT_DELETE_SELF",
      r.status_code == 400 and r.json().get("error", {}).get("code") == "CANNOT_DELETE_SELF",
      f"{r.status_code} {r.text[:120]}")

r = client.delete(f"/api/v1/admin/users/{bob_id}", headers=auth(alice_tok))
check("管理员删除 bob 成功并返回级联计数",
      r.status_code == 200 and r.json().get("ok") is True
      and r.json().get("snapshots") == 1 and r.json().get("contents") == 1,
      f"{r.status_code} {r.text[:200]}")

s = client.get("/api/v1/user/capabilities", headers=auth(bob_tok))
check("被删用户旧 token 401", s.status_code == 401, s.text[:120])

conn = app.db()
left = {
    "user": conn.execute("SELECT COUNT(*) FROM users WHERE id = ?", (bob_id,)).fetchone()[0],
    "snapshots": conn.execute("SELECT COUNT(*) FROM cloud_snapshots WHERE user_id = ?", (bob_id,)).fetchone()[0],
    "contents": conn.execute("SELECT COUNT(*) FROM book_contents WHERE user_id = ?", (bob_id,)).fetchone()[0],
    "usage": conn.execute("SELECT COUNT(*) FROM ai_usage_daily WHERE user_id = ?", (bob_id,)).fetchone()[0],
    "tokens": conn.execute("SELECT COUNT(*) FROM api_tokens WHERE user_id = ?", (bob_id,)).fetchone()[0],
}
conn.close()
check("级联清理后无残留行", all(v == 0 for v in left.values()), str(left))

s = client.get("/api/v1/admin/audit-logs", headers=auth(alice_tok))
check("审计日志记录删除用户",
      any(l["action"] == "delete_user" and l["target_name"] == "bob" for l in s.json()["logs"]),
      s.text[:300])

# ---- 4. 用户自助注销 ----
r3 = client.post("/api/v1/auth/register", json={"username": "carol", "password": "password123"})
carol_tok, carol_id = r3.json()["token"], r3.json()["user_id"]
r = client.post("/api/v1/user/delete-account", headers=auth(carol_tok), json={"password": "wrong-password"})
check("自助注销密码错误 401", r.status_code == 401, f"{r.status_code} {r.text[:120]}")
r = client.post("/api/v1/user/delete-account", headers=auth(carol_tok), json={"password": "password123"})
check("自助注销成功", r.status_code == 200 and r.json().get("ok") is True, f"{r.status_code} {r.text[:160]}")
conn = app.db()
left_carol = conn.execute("SELECT COUNT(*) FROM users WHERE id = ?", (carol_id,)).fetchone()[0]
conn.close()
check("自助注销后用户行已删除", left_carol == 0)
s = client.get("/api/v1/admin/audit-logs", headers=auth(alice_tok))
check("审计日志记录自助注销",
      any(l["action"] == "delete_account" and l["target_name"] == "carol" for l in s.json()["logs"]),
      s.text[:300])

print(f"SUMMARY {ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
