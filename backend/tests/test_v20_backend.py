#!/usr/bin/env python3
"""v2.0 后端测试：登录限速双桶、按轮次 AI 计费、删除书正文、限额下发、安全头、
token 过期校验、init_db 幂等。

使用临时 SQLite 库，不触碰线上数据：
    python3 backend/tests/test_v20_backend.py
"""

import os
import sys
import tempfile
import time

from fastapi.testclient import TestClient

_tmpdir = tempfile.TemporaryDirectory()
os.environ["DOMINO_DB"] = os.path.join(_tmpdir.name, "test_domino.db")
os.environ["REGISTER_ENABLED"] = "1"
os.environ["MAX_USERS"] = "50"
os.environ["AI_DAILY_LIMIT"] = "10"
os.environ["AI_BURST_PER_MIN"] = "0"
os.environ["AUTH_LOGIN_MAX_PER_WINDOW"] = "3"
os.environ["AUTH_LOGIN_IP_MAX_PER_WINDOW"] = "50"
os.environ["AUTH_REGISTER_MAX_PER_WINDOW"] = "30"
os.environ["TOKEN_TTL_DAYS"] = "0"

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app  # noqa: E402

app.init_db()
app.init_db()  # 幂等：再跑一次不应抛错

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


# 1. init_db 幂等（已跑两次没抛错） + 健康检查安全头
r_health = client.get("/api/v1/health")
check("health 200", r_health.status_code == 200, r_health.text[:100])
h = r_health.headers
check("安全头 nosniff", h.get("x-content-type-options") == "nosniff", str(dict(h)))
check("安全头 X-Frame-Options", h.get("x-frame-options") == "DENY")
check("安全头 CSP frame-ancestors", "frame-ancestors 'none'" in (h.get("content-security-policy") or ""))
check("health 版本 v2.0.0", r_health.json().get("version") == "v2.0.0", r_health.text[:120])

# 2. auth/config 下发 limits
r_cfg = client.get("/api/v1/auth/config")
cfg = r_cfg.json() if r_cfg.status_code == 200 else {}
lim = cfg.get("limits") or {}
check("auth/config 含 limits.max_snapshot_bytes",
      isinstance(lim.get("max_snapshot_bytes"), int) and lim["max_snapshot_bytes"] > 0, r_cfg.text[:200])
check("auth/config 含 limits.max_book_bytes",
      isinstance(lim.get("max_book_bytes"), int) and lim["max_book_bytes"] > 0)

# 准备账号
r1 = client.post("/api/v1/auth/register", json={"username": "alice", "password": "password123"})
check("注册 alice", r1.status_code == 200, r1.text[:200])
tok, uid = r1.json()["token"], r1.json()["user_id"]

# 3. 删除书正文接口
r_put = client.put("/api/v1/books/bk-1/content", headers={**auth(tok), "Content-Type": "text/plain"}, content=b"hello world")
check("上传正文 200", r_put.status_code == 200, r_put.text[:200])
r_del = client.delete("/api/v1/books/bk-1/content", headers=auth(tok))
check("删除正文 200 且 deleted=1",
      r_del.status_code == 200 and r_del.json().get("deleted") == 1, r_del.text[:200])
r_get = client.get("/api/v1/books/bk-1/content", headers=auth(tok))
check("删除后取正文 404", r_get.status_code == 404)
r_del2 = client.delete("/api/v1/books/bk-1/content", headers=auth(tok))
check("重复删除 deleted=0", r_del2.status_code == 200 and r_del2.json().get("deleted") == 0)

# 4. 按轮次计次（_ai_check_quota）
conn = app.db()
row = conn.execute(
    "SELECT id, username, role, is_active, max_content_bytes, ai_daily_limit FROM users WHERE id = ?",
    (uid,),
).fetchone()


def daily_count(u: str) -> int:
    c = app.db()
    try:
        r = c.execute(
            "SELECT count FROM ai_usage_daily WHERE user_id = ? AND date_key = ?",
            (u, app._today_key()),
        ).fetchone()
        return int(r["count"]) if r else 0
    finally:
        c.close()


app._ai_turn_seen.clear()
app._ai_check_quota(row, "turn-aaaa")
app._ai_check_quota(row, "turn-aaaa")
app._ai_check_quota(row, "turn-aaaa")
check("同一 turn 只计 1 次", daily_count(uid) == 1, str(daily_count(uid)))
app._ai_check_quota(row, "turn-bbbb")
check("不同 turn 再计 1 次", daily_count(uid) == 2, str(daily_count(uid)))
app._ai_check_quota(row)
check("无 turn_id 退化为按请求计", daily_count(uid) == 3, str(daily_count(uid)))
app._ai_refund(uid, "turn-bbbb")
check("退款后次数减 1 且释放 turn 标记", daily_count(uid) == 2)
app._ai_check_quota(row, "turn-bbbb")
check("退款后同 turn 重试重新计 1 次", daily_count(uid) == 3, str(daily_count(uid)))
conn.close()

# 5. login 限速双桶：同一用户名 3 次失败后第 4 次 429；换用户名不受该桶牵连
r_phone = client.post("/api/v1/auth/register", json={"username": "bob", "password": "password123"})
check("注册 bob", r_phone.status_code == 200, r_phone.text[:200])
codes = []
for _ in range(3):
    rr = client.post("/api/v1/auth/login", json={"username": "bob", "password": "wrongpass1"})
    codes.append(rr.status_code)
r_4 = client.post("/api/v1/auth/login", json={"username": "bob", "password": "wrongpass1"})
check("同用户名失败 3 次后 429", codes == [401, 401, 401] and r_4.status_code == 429,
      f"{codes} -> {r_4.status_code}")
r_other = client.post("/api/v1/auth/login", json={"username": "alice", "password": "password123"})
check("换用户名不受牵连（登录成功）", r_other.status_code == 200, r_other.text[:150])

# 6. token 过期校验
conn = app.db()
conn.execute("UPDATE api_tokens SET expires_at = 1 WHERE user_id = ?", (uid,))
conn.close()
r_exp = client.get("/api/v1/user/capabilities", headers=auth(tok))
check("过期 token 401", r_exp.status_code == 401)

print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
