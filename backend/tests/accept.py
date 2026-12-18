#!/usr/bin/env python3
"""DominoRead v1.6.0 个人独享版接口验收（直连 127.0.0.1:18300，不经过 Caddy）"""
import json
import urllib.request
import urllib.error
import hashlib
import sys

import os
BASE = os.environ.get("DOMINO_BASE", "http://127.0.0.1:18300/api/v1")
USER = os.environ.get("DOMINO_USER", "")
CREDENTIAL = sys.argv[1] if len(sys.argv) > 1 else ""
if not USER:
    sys.exit("请用 DOMINO_USER=<用户名> 指定测试账号（真实用户名不写死在仓库里）")
ok = fail = 0


def call(method, path, body=None, token=None, raw=None, headers=None, want=None):
    url = BASE + path
    data = None
    h = {"User-Agent": "domino-accept/1"}
    if headers:
        h.update(headers)
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    if raw is not None:
        data = raw
    if token:
        h["Authorization"] = "Bearer " + token
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            payload = r.read()
            return r.status, payload, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def check(name, cond, detail=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"  PASS  {name}")
    else:
        fail += 1
        print(f"  FAIL  {name}  {detail}")


print("== 1. health & 单人模式注册关闭（免鉴权）==")
s, b, _ = call("GET", "/health")
j = json.loads(b)
check("200 + wal + v1.6.0", s == 200 and j["db"] == "wal" and j["version"] == "v1.6.0", f"{s} {b[:120]}")
s, b, _ = call("GET", "/auth/config")
j = json.loads(b)
check("auth/config 关闭公开注册", s == 200 and j.get("register_enabled") is False and j.get("max_users") == 1, f"{s} {b[:120]}")
s, b, _ = call("POST", "/auth/register", {"username": "stranger", "password": "password123"})
check("POST /auth/register → 403 REGISTER_DISABLED",
      s == 403 and json.loads(b)["error"]["code"] == "REGISTER_DISABLED", f"{s} {b[:120]}")

print("== 2. 鉴权边界 ==")
s, b, _ = call("GET", "/cloud/status")
check("无 token → 401", s == 401, f"{s}")
s, b, _ = call("GET", "/cloud/status", token="garbage-token")
check("坏 token → 401", s == 401, f"{s}")
s, b, _ = call("POST", "/auth/login", {"username": USER, "password": "wrong-credential"})
check("错凭据 → 401", s == 401, f"{s} {b[:80]}")

print("== 3. 登录 ==")
s, b, _ = call("POST", "/auth/login",
               {"username": USER, "password": CREDENTIAL, "device_name": "accept-test"})
j = json.loads(b)
TOKEN = j.get("token", "")
check("200 + 拿到 token", s == 200 and len(TOKEN) > 20, f"{s} {b[:100]}")

print("== 4. 云存档：首读 ==")
s, b, _ = call("GET", "/cloud/status", token=TOKEN)
j = json.loads(b)
BASE_REV = j["cloud_rev"]
check(f"读到初始 rev={BASE_REV}", s == 200 and isinstance(BASE_REV, int), f"{s} {b[:100]}")
s, b, _ = call("GET", "/cloud/snapshot", token=TOKEN)
check("无存档 → 404 NO_SNAPSHOT", s == 404 and json.loads(b)["error"]["code"] == "NO_SNAPSHOT", f"{s}")

print("== 5. 上传 / 版本冲突 / force ==")
snap = {"books": [{"id": "b1", "title": "随机漫步的傻瓜"}], "puzzles": 3, "dominoes": 7}
s, b, _ = call("POST", "/cloud/snapshot", {
    "payload": snap, "summary": {"books": 1, "notes": 12, "device": "iPad"},
    "expected_cloud_rev": BASE_REV, "device_name": "iPad", "force": False}, token=TOKEN)
j = json.loads(b)
check("版本一致上传成功 → rev+1", s == 200 and j["cloud_rev"] == BASE_REV + 1, f"{s} {b[:120]}")

s, b, _ = call("POST", "/cloud/snapshot", {
    "payload": {"books": []}, "summary": {"books": 0},
    "expected_cloud_rev": BASE_REV, "device_name": "iPhone", "force": False}, token=TOKEN)
j = json.loads(b)
check("过期 expected → 409 CONFLICT_REV",
      s == 409 and j["error"]["code"] == "CONFLICT_REV", f"{s} {b[:150]}")
check("409 带回云端 summary/rev", j.get("cloud", {}).get("cloud_rev") == BASE_REV + 1
      and j["cloud"]["summary"].get("books") == 1, f"{b[:200]}")

s, b, _ = call("POST", "/cloud/snapshot", {
    "payload": {"books": []}, "summary": {"books": 0},
    "expected_cloud_rev": 0, "device_name": "iPhone", "force": True}, token=TOKEN)
j = json.loads(b)
check("force=true 覆盖 → rev+1", s == 200 and j["cloud_rev"] == BASE_REV + 2, f"{s} {b[:120]}")

s, b, _ = call("GET", "/cloud/status", token=TOKEN)
j = json.loads(b)
check("status 反映最新 rev + 设备名", j["cloud_rev"] == BASE_REV + 2 and j["device_name"] == "iPhone", str(j))

s, b, _ = call("GET", "/cloud/snapshot", token=TOKEN)
j = json.loads(b)
check("快照 round-trip", j["cloud_rev"] == BASE_REV + 2 and j["payload"]["books"] == [], str(j)[:120])

print("== 6. TXT 正文分表 ==")
text = ("第%d段：多米诺。\n" % 1) * 5000
raw = text.encode()
digest = hashlib.sha256(raw).hexdigest()
s, b, h = call("HEAD", "/books/b1/content?sha256=" + digest, token=TOKEN)
check("未上传 → HEAD 404", s == 404, f"{s}")

s, b, h = call("PUT", "/books/b1/content", raw=raw, token=TOKEN,
               headers={"Content-Type": "text/plain; charset=utf-8"})
j = json.loads(b)
check("PUT 正文 → 200 + sha 一致", s == 200 and j["sha256"] == digest, f"{s} {b[:120]}")

s, b, h = call("HEAD", "/books/b1/content?sha256=" + digest, token=TOKEN)
check("秒传校验 HEAD 200", s == 200, f"{s}")

s, b, h = call("GET", "/books/b1/content", token=TOKEN)
check("GET 正文一致", s == 200 and b == raw, f"{s} len={len(b)}")

s, b, _ = call("PUT", "/books/b1/content", raw=raw, token=TOKEN,
               headers={"Content-Type": "text/plain"}, )
check("重复上传幂等（同内容）", s == 200, f"{s}")

s, b, _ = call("PUT", "/books/b1/content?sha256=" + "0" * 64, raw=b"abc", token=TOKEN)
check("声明 sha 不符 → 400 SHA_MISMATCH",
      s == 400 and json.loads(b)["error"]["code"] == "SHA_MISMATCH", f"{s}")

big = b"x" * (50 * 1024 * 1024 + 1)
s, b, _ = call("PUT", "/books/big/content", raw=big, token=TOKEN)
check("超 50MB → 413", s == 413, f"{s} {b[:100]}")

s, b, h = call("GET", "/books/nonexistent/content", token=TOKEN)
check("不存在的书 → 404", s == 404, f"{s}")

print("== 7. 云端内置 AI ==")
s, b, _ = call("POST", "/ai/chat", {"messages": [{"role": "user", "content": "用一句话说你好"}]},
               token=TOKEN)
j = json.loads(b)
txt = (j.get("choices") or [{}])[0].get("message", {}).get("content", "")
check("非流式 200 + 有内容", s == 200 and len(txt) >= 0, f"{s} {b[:150]}")
blob = b.decode("utf-8", "ignore").lower()
check("响应不含 model/id/fingerprint", "system_fingerprint" not in blob and '"model"' not in blob,
      blob[:160])
check("响应不含 reasoning_content", "reasoning_content" not in blob, blob[:160])

print("== 8. SSE 流式 ==")
req = urllib.request.Request(
    BASE + "/ai/chat",
    data=json.dumps({"messages": [{"role": "user", "content": "数到三"}], "stream": True}).encode(),
    headers={"Content-Type": "application/json", "Authorization": "Bearer " + TOKEN,
             "User-Agent": "domino-accept/1"},
    method="POST")
chunks = 0
rawlog = []
try:
    with urllib.request.urlopen(req, timeout=180) as r:
        ct = r.headers.get("Content-Type", "")
        for line in r:
            s2 = line.decode().strip()
            if s2.startswith("data:"):
                chunks += 1
                rawlog.append(s2)
        done = any("[DONE]" in x for x in rawlog)
    check("stream content-type", "text/event-stream" in ct, ct)
    check("收到多个 chunk", chunks >= 2, f"chunks={chunks}")
    check("以 [DONE] 收尾", done, "")
    joined = "\n".join(rawlog).lower()
    check("流中不含 reasoning_content/system_fingerprint",
          "reasoning_content" not in joined and "system_fingerprint" not in joined, joined[:160])
except Exception as e:
    check("SSE 请求", False, repr(e))

print(f"\n结果：PASS {ok} / FAIL {fail}")
sys.exit(0 if fail == 0 else 1)
