#!/usr/bin/env python3
"""v1.8.1 SSE 实时同步单元测试（进程内订阅表 + 鉴权；真正流式往返由测试实例 e2e 覆盖）。"""
import asyncio
import json
import os
import sys
import tempfile

from fastapi.testclient import TestClient

_tmpdir = tempfile.TemporaryDirectory()
os.environ["DOMINO_DB"] = os.path.join(_tmpdir.name, "test_domino.db")
os.environ["REGISTER_ENABLED"] = "1"
os.environ["MAX_USERS"] = "10"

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


async def _async_checks():
    # 订阅 → 推送 → 队列收到
    q = app._cloud_event_subscribe("u_test")
    check("subscribe returns queue", q is not None)
    app._notify_cloud_change("u_test", 5, "iPad", 1798000000)
    ev = await asyncio.wait_for(q.get(), timeout=1)
    check("notify delivers cloud_rev event",
          ev["type"] == "cloud_rev" and ev["cloud_rev"] == 5 and ev["device_name"] == "iPad",
          str(ev))

    # 队列满（16）后丢最旧，保证拿到最新 rev
    for i in range(1, 20):
        app._notify_cloud_change("u_test", 100 + i, "d", 1)
    check("queue bounded and drops oldest", q.qsize() == 16, q.qsize())
    last = None
    while not q.empty():
        last = q.get_nowait()
    check("newest rev survives queue overflow", last is not None and last["cloud_rev"] == 119, str(last))

    # 退订后清理空集合
    app._cloud_event_unsubscribe("u_test", q)
    check("unsubscribe removes user entry", "u_test" not in app._cloud_event_subs)

    # 达到每账号连接上限后拒绝新订阅
    queues = []
    for _ in range(app._CLOUD_EVENT_MAX_SUBS_PER_USER):
        qq = app._cloud_event_subscribe("u_cap")
        queues.append(qq)
    check("cap reached returns None", app._cloud_event_subscribe("u_cap") is None)
    for qq in queues:
        app._cloud_event_unsubscribe("u_cap", qq)
    check("cap cleanup", "u_cap" not in app._cloud_event_subs)


asyncio.run(_async_checks())

# 鉴权：未带 token 访问 /cloud/events → 401（不是 200 流）
r = client.get("/api/v1/cloud/events")
check("events endpoint requires auth", r.status_code == 401, f"{r.status_code} {r.text[:120]}")

# 路由已注册
check("events route registered",
      any(getattr(route, "path", "") == "/api/v1/cloud/events" for route in app.app.routes))

print(f"SUMMARY {ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
