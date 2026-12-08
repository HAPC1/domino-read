#!/usr/bin/env python3
"""gzip 上传解压的边界测试（不启服务、不写真实库）。

`_maybe_gunzip` 是「客户端用 Content-Encoding: gzip 上传」的唯一入口：线上前端
云存档的 POST /cloud/snapshot 与 PUT /books/{id}/content 都是 gzip 包体。
覆盖四种情况：非 gzip 透传、正常解压、损坏压缩体 400、解压后超限 413（防 zip-bomb）。

    python3 backend/tests/test_gzip_upload.py
"""

import gzip
import io
import os
import sys
from typing import Any

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app  # noqa: E402  (导入本身不连库：init_db 挂在 startup 上)

ok = fail = 0


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print("PASS", name)
    else:
        fail += 1
        print("FAIL", name, extra)


class Req:
    def __init__(self, encoding: str):
        self.headers = {"content-encoding": encoding}


def req(encoding: str) -> Any:
    """只用到 request.headers，用最小替身即可（真实 Request 需要 ASGI scope）。"""
    return Req(encoding)


def gz(payload: bytes) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb") as handle:
        handle.write(payload)
    return buf.getvalue()


raw = b'{"a":1,"b":"\\u4e2d\\u6587"}'

# 1) 没声明 / 声明了别的编码：原样透传
check("passthrough 无 Content-Encoding", app._maybe_gunzip(raw, req(""), 1024) == raw)
check("passthrough identity", app._maybe_gunzip(raw, req("identity"), 1024) == raw)
check("passthrough 空 body", app._maybe_gunzip(b"", req("gzip"), 1024) == b"")

# 2) 正常解压（含 UTF-8 中文）
check("gunzip 正常", app._maybe_gunzip(gz(raw), req("gzip"), 1024) == raw)

# 3) 解压后超过上限：413，且不能把内容读进内存
try:
    app._maybe_gunzip(gz(b"x" * 4096), req("gzip"), 1024)
    check("zip-bomb → 413", False, "没有抛错")
except app.ApiError as exc:
    check("zip-bomb → 413", exc.status == 413 and exc.code == "PAYLOAD_TOO_LARGE", str(exc))

# 4) 损坏的 gzip：400 BAD_GZIP（不是 500）
try:
    app._maybe_gunzip(b"definitely not gzip", req("gzip"), 1024)
    check("坏压缩体 → 400", False, "没有抛错")
except app.ApiError as exc:
    check("坏压缩体 → 400", exc.status == 400 and exc.code == "BAD_GZIP", str(exc))

print(f"\n{ok} passed, {fail} failed")
sys.exit(1 if fail else 0)
