"""
DominoRead 云存档 API  v1.1
read.hapc.store /api/v1  ← Caddy reverse_proxy 127.0.0.1:18300

设计约束：
  * 单 worker、内存硬限 180MB：大请求体一律先判 Content-Length，再限量流式读取
  * 云存档为「元气骑士式」整体覆盖：cloud_rev 做乐观锁，冲突由前端二选一
  * 公共测试 AI：上游 Key/地址只存在于 /etc/domino/env，响应只回 content，剥离
    reasoning_content / id / model / system_fingerprint，异常只回通用错误码
"""

import asyncio
import gzip
import hashlib
import io
import logging
import hmac
import json
import os
import secrets
import sqlite3
import threading
import time

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.requests import ClientDisconnect

VERSION = "v1.1.4"

DB_PATH = os.environ.get("DOMINO_DB", "/var/lib/domino/domino.db")
MAGPIE_BASE = os.environ.get("MAGPIE_BASE_URL", "http://127.0.0.1:3425/v1").rstrip("/")
MAGPIE_KEY = os.environ.get("MAGPIE_API_KEY", "")
MAGPIE_MODEL = os.environ.get("MAGPIE_MODEL", "auto/deepseek-flash")

MAX_CONTENT_BYTES = int(os.environ.get("MAX_CONTENT_BYTES", 15 * 1024 * 1024))
MAX_SNAPSHOT_BYTES = int(os.environ.get("MAX_SNAPSHOT_BYTES", 8 * 1024 * 1024))
MAX_SUMMARY_BYTES = int(os.environ.get("MAX_SUMMARY_BYTES", 256 * 1024))
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get(
    "ALLOWED_ORIGINS",
    "http://localhost:5173,http://localhost:4173,http://127.0.0.1:5173",
).split(",") if o.strip()]
MAX_AI_BODY = int(os.environ.get("MAX_AI_BODY", 256 * 1024))
MAX_AI_PROMPT_CHARS = int(os.environ.get("MAX_AI_PROMPT_CHARS", 200_000))
AI_DAILY_LIMIT = int(os.environ.get("AI_DAILY_LIMIT", "40"))
AI_BURST_PER_MIN = int(os.environ.get("AI_BURST_PER_MIN", "6"))
AI_MAX_TOKENS_CAP = int(os.environ.get("AI_MAX_TOKENS_CAP", "4096"))
MAX_TOKENS_PER_USER = int(os.environ.get("MAX_TOKENS_PER_USER", "20"))

from schema import SCHEMA


# ---------------------------------------------------------------- 基础设施

def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=15000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    conn = db()
    try:
        conn.executescript(SCHEMA)
    finally:
        conn.close()


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, extra: dict | None = None):
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra or {}


class NoStoreMiddleware:
    """纯 ASGI 中间件，只改响应头。

    不能用 @app.middleware("http")（BaseHTTPMiddleware）：它会外包一层
    receive/send，在大请求体 + 提前返回 413 时会让客户端收到 connection reset
    而不是 413。
    """

    def __init__(self, app_):
        self.app = app_

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
                headers["Pragma"] = "no-cache"
            await send(message)

        await self.app(scope, receive, send_wrapper)


app = FastAPI(
    title="DominoRead API",
    version=VERSION,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


app.add_middleware(NoStoreMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "HEAD", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Content-Encoding"],
    expose_headers=["X-Sha256", "X-Size"],
    max_age=600,
)


@app.on_event("startup")
def _startup() -> None:
    init_db()


class ClientClosedRequest(Exception):
    """客户端在请求体传输途中断开：不回包（也回不了），只记一条日志。"""

    def __init__(self, read_bytes: int = 0):
        self.read_bytes = read_bytes


@app.exception_handler(ClientClosedRequest)
async def _client_closed(_: Request, exc: ClientClosedRequest):
    return Response(status_code=499)


@app.exception_handler(ApiError)
async def _api_error_handler(_: Request, exc: ApiError):
    body = {"error": {"code": exc.code, "message": exc.message}}
    body.update(exc.extra)
    return JSONResponse(body, status_code=exc.status)


@app.exception_handler(Exception)
async def _unhandled(request: Request, exc: Exception):
    # 绝不外泄堆栈 / 内部地址给客户端，但服务端日志必须留痕，否则无从排查
    logging.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        {"error": {"code": "INTERNAL", "message": "服务内部错误"}}, status_code=500
    )


# ---------------------------------------------------------------- 认证

def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def require_user(request: Request) -> sqlite3.Row:
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer "):
        raise ApiError(401, "AUTH_REQUIRED", "需要登录")
    token = header[7:].strip()
    if not token:
        raise ApiError(401, "AUTH_REQUIRED", "需要登录")
    conn = db()
    try:
        row = conn.execute(
            "SELECT u.id, u.username FROM api_tokens t JOIN users u ON u.id = t.user_id"
            " WHERE t.token_hash = ? AND t.revoked_at IS NULL",
            (_token_hash(token),),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(401, "AUTH_INVALID", "登录态无效")
    return row


async def require_user_async(request: Request) -> sqlite3.Row:
    """async 路由专用：把同步 sqlite 查询丢到线程池。

    单 worker 时，同步 DB 调用一旦撞上写锁（大快照/备份），会把整个事件循环
    卡住 —— 所有 SSE 流和 /health 一起停顿。
    """
    return await run_in_threadpool(require_user, request)


async def _read_limited(request: Request, limit: int) -> bytes:
    """超限时不立刻断开（否则客户端看到的是 connection reset 而不是 413）：
    把多余字节读掉丢弃（最多再读 4MB），然后给出干净的 413。"""
    buf = bytearray()
    total = 0
    overflow = False
    grace = limit + 4 * 1024 * 1024
    try:
        async for chunk in request.stream():
            total += len(chunk)
            if not overflow:
                if total > limit:
                    overflow = True
                else:
                    buf.extend(chunk)
            if overflow and total > grace:
                break
    except ClientDisconnect:
        # iOS/移动端在上传中途切后台、锁屏、换网时非常常见：fetch 被中断后
        # Starlette 从 request.stream() 抛 ClientDisconnect。原样冒泡会被
        # ServerErrorMiddleware 当未处理异常，uvicorn 打整段堆栈、连接直接断，
        # 反代侧记成 502，客户端只看到「网络异常」而服务端日志全是噪音。
        logging.warning("client disconnected during body read: path=%s read=%d bytes",
                        request.url.path, total)
        raise ClientClosedRequest(total)
    if overflow:
        logging.warning("413 body too large: read=%d limit=%d path=%s",
                        total, limit, request.url.path)
        raise ApiError(413, "PAYLOAD_TOO_LARGE",
                       f"请求体 {total/1048576:.1f}MB 超过上限 {limit/1048576:.1f}MB",
                       {"limit_bytes": limit, "received_bytes": total})
    return bytes(buf)



def _maybe_gunzip(raw: bytes, request: Request, max_out_bytes: int) -> bytes:
    """支持客户端 Content-Encoding: gzip 上传，并严格限制解压后体积防止 zip-bomb OOM。"""
    enc = (request.headers.get("content-encoding") or "").strip().lower()
    if enc != "gzip":
        return raw
    if not raw:
        return raw
    out = bytearray()
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as gz:
            while True:
                chunk = gz.read(65536)
                if not chunk:
                    break
                if len(out) + len(chunk) > max_out_bytes:
                    raise ApiError(
                        413,
                        "PAYLOAD_TOO_LARGE",
                        f"解压后体积超过上限 {max_out_bytes / 1048576:.1f}MB",
                        {"limit_bytes": max_out_bytes},
                    )
                out.extend(chunk)
    except ApiError:
        raise
    except Exception:
        raise ApiError(400, "BAD_GZIP", "gzip 压缩体无效或已损坏")
    return bytes(out)


async def _json_body(request: Request, limit: int) -> dict:
    raw = await _read_limited(request, limit)
    raw = _maybe_gunzip(raw, request, limit)
    if not raw:
        raise ApiError(400, "BAD_JSON", "请求体为空")
    try:
        body = json.loads(raw)
    except Exception:
        raise ApiError(400, "BAD_JSON", "请求体不是合法 JSON")
    if not isinstance(body, dict):
        raise ApiError(400, "BAD_JSON", "请求体必须是 JSON 对象")
    return body


# 大请求体串行化：把同一时刻的内存峰值钉在「一份 15MB」而不是 N 份
_HEAVY = asyncio.Semaphore(1)


# ---------------------------------------------------------------- 健康检查

@app.get("/api/v1/health")
def health():
    conn = db()
    try:
        mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        conn.execute("SELECT 1").fetchone()
    finally:
        conn.close()
    return {"status": "ok", "db": str(mode).lower(), "version": VERSION}


# ---------------------------------------------------------------- 认证接口

@app.post("/api/v1/auth/login")
async def login(request: Request):
    body = await _json_body(request, 8 * 1024)
    username = str(body.get("username") or "").strip().lower()
    invite = str(body.get("invite_code") or "").strip()
    device = str(body.get("device_name") or "unknown").strip()[:64] or "unknown"

    if not username or not invite:
        raise ApiError(400, "BAD_REQUEST", "需要 username 与 invite_code")

    return await run_in_threadpool(_login_db, username, invite, device)


def _login_db(username: str, invite: str, device: str) -> dict:
    """同步实现：由 run_in_threadpool 调用，避免阻塞事件循环。"""
    conn = db()
    try:
        user = conn.execute(
            "SELECT id, invite_code FROM users WHERE username = ?", (username,)
        ).fetchone()
        # 用 bytes 比较：compare_digest 对非 ASCII 字符串会抛 TypeError，
        # 客户端传中文/乱码邀请码时应是 401 而不是 500（已实测触发过）
        if user is None or not hmac.compare_digest(
            str(user["invite_code"]).encode("utf-8"), invite.encode("utf-8")
        ):
            raise ApiError(401, "INVALID_CREDENTIALS", "用户名或邀请码不正确")

        token = secrets.token_urlsafe(32)
        now = int(time.time())
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO api_tokens (id, user_id, token_hash, device_name, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (secrets.token_hex(8), user["id"], _token_hash(token), device, now),
        )
        # 只保留最近 N 个有效登录态，旧的自动吊销
        conn.execute(
            "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
            " AND id NOT IN (SELECT id FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL"
            " ORDER BY created_at DESC, rowid DESC LIMIT ?)",
            (now, user["id"], user["id"], MAX_TOKENS_PER_USER),
        )
        conn.execute("COMMIT")
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()

    return {"token": token, "user_id": user["id"], "username": username}


# ---------------------------------------------------------------- 云存档

@app.get("/api/v1/cloud/status")
def cloud_status(request: Request):
    user = require_user(request)
    conn = db()
    try:
        row = conn.execute(
            "SELECT cloud_rev, device_name, updated_at, summary_json FROM cloud_snapshots"
            " WHERE user_id = ?",
            (user["id"],),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return {"cloud_rev": 0, "device_name": None, "updated_at": None, "summary": None}
    try:
        summary = json.loads(row["summary_json"] or "{}")
    except Exception:
        summary = {}
    return {
        "cloud_rev": row["cloud_rev"],
        "device_name": row["device_name"],
        "updated_at": row["updated_at"],
        "summary": summary,
    }


@app.get("/api/v1/cloud/snapshot")
def cloud_snapshot(request: Request):
    user = require_user(request)
    conn = db()
    try:
        row = conn.execute(
            "SELECT cloud_rev, device_name, updated_at, payload_json, summary_json"
            " FROM cloud_snapshots WHERE user_id = ?",
            (user["id"],),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(404, "NO_SNAPSHOT", "云端还没有存档")
    try:
        payload = json.loads(row["payload_json"] or "null")
        summary = json.loads(row["summary_json"] or "{}")
    except Exception:
        raise ApiError(500, "CORRUPT_SNAPSHOT", "云端存档损坏")
    result = {
        "cloud_rev": row["cloud_rev"],
        "device_name": row["device_name"],
        "updated_at": row["updated_at"],
        "summary": summary,
        "payload": payload,
    }
    accept_enc = (request.headers.get("accept-encoding") or "").lower()
    if "gzip" in accept_enc:
        raw_json = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(raw_json) > 4096:
            return Response(
                content=gzip.compress(raw_json, compresslevel=5),
                media_type="application/json; charset=utf-8",
                headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"},
            )
    return result


def _upload_snapshot(user_id: str, expected, force: bool, device: str,
                     summary: dict, payload) -> dict:
    payload_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    summary_json = json.dumps(summary, ensure_ascii=False, separators=(",", ":"))
    psize = len(payload_json.encode("utf-8"))
    if psize > MAX_SNAPSHOT_BYTES:
        raise ApiError(413, "PAYLOAD_TOO_LARGE",
                       f"存档 {psize/1048576:.1f}MB 超过 {MAX_SNAPSHOT_BYTES/1048576:.0f}MB 上限，"
                       "请剔除封面图等大字段",
                       {"limit_bytes": MAX_SNAPSHOT_BYTES, "payload_bytes": psize})
    ssize = len(summary_json.encode("utf-8"))
    if ssize > MAX_SUMMARY_BYTES:
        raise ApiError(413, "PAYLOAD_TOO_LARGE",
                       f"summary {ssize/1024:.0f}KB 超过 {MAX_SUMMARY_BYTES/1024:.0f}KB 上限",
                       {"limit_bytes": MAX_SUMMARY_BYTES, "summary_bytes": ssize})

    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT cloud_rev, device_name, updated_at, summary_json FROM cloud_snapshots"
            " WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        current_rev = int(row["cloud_rev"]) if row else 0

        if not force and expected is not None and int(expected) != current_rev:
            conn.execute("ROLLBACK")
            try:
                cloud_summary = json.loads(row["summary_json"] or "{}") if row else {}
            except Exception:
                cloud_summary = {}
            raise ApiError(
                409,
                "CONFLICT_REV",
                "云端存档已被其他设备更新",
                {
                    "cloud": {
                        "cloud_rev": current_rev,
                        "device_name": row["device_name"] if row else None,
                        "updated_at": row["updated_at"] if row else None,
                        "summary": cloud_summary,
                    }
                },
            )

        new_rev = current_rev + 1
        now = int(time.time())
        conn.execute(
            "INSERT INTO cloud_snapshots"
            " (user_id, cloud_rev, device_name, summary_json, payload_json, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(user_id) DO UPDATE SET"
            "   cloud_rev = excluded.cloud_rev,"
            "   device_name = excluded.device_name,"
            "   summary_json = excluded.summary_json,"
            "   payload_json = excluded.payload_json,"
            "   updated_at = excluded.updated_at",
            (user_id, new_rev, device, summary_json, payload_json, now),
        )
        conn.execute("COMMIT")
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()

    return {"cloud_rev": new_rev, "updated_at": now, "device_name": device}


@app.post("/api/v1/cloud/snapshot")
async def cloud_snapshot_upload(request: Request):
    user = await require_user_async(request)

    # 整段（读体 → 解析 → 序列化 → 落库）都在信号量内：
    # 否则 4 个并发 14MB 上传的峰值会摸到 MemoryMax，被 OOM killer 干掉。
    async with _HEAVY:
        # 外层体上限要能容纳 payload + summary + JSON 结构开销，
        # 否则 7.9MB payload + 200KB summary 会被外层 413 提前拦掉
        body = await _json_body(request, MAX_SNAPSHOT_BYTES + MAX_SUMMARY_BYTES + 65536)

        payload = body.get("payload")
        if payload is None:
            raise ApiError(400, "BAD_REQUEST", "缺少 payload")
        summary = body.get("summary")
        if summary is None:
            summary = {}
        if not isinstance(summary, dict):
            raise ApiError(400, "BAD_REQUEST", "summary 必须是对象")

        force_raw = body.get("force", False)
        if not isinstance(force_raw, bool):
            # 曾把字符串 "false" 当 truthy，直接导致覆盖云端存档
            raise ApiError(400, "BAD_REQUEST", "force 必须是布尔值")
        force = force_raw

        expected = body.get("expected_cloud_rev")
        if expected is None:
            # 不传就是盲覆盖，等于放弃乐观锁；除 force 外必须显式给版本
            if not force:
                raise ApiError(400, "MISSING_EXPECTED_REV",
                               "必须携带 expected_cloud_rev（首次上传传 0）")
        else:
            if isinstance(expected, bool):
                raise ApiError(400, "BAD_REQUEST", "expected_cloud_rev 必须是整数")
            try:
                expected = int(expected)
            except (TypeError, ValueError):
                raise ApiError(400, "BAD_REQUEST", "expected_cloud_rev 必须是整数")
            if expected < 0:
                raise ApiError(400, "BAD_REQUEST", "expected_cloud_rev 不能为负")

        device = str(body.get("device_name") or "unknown").strip()[:64] or "unknown"

        return await run_in_threadpool(
            _upload_snapshot, user["id"], expected, force, device, summary, payload
        )


# ---------------------------------------------------------------- 正文分表

def _content_put(user_id: str, book_id: str, digest: str, text: str, size: int) -> None:
    conn = db()
    try:
        conn.execute(
            "INSERT INTO book_contents"
            " (user_id, book_id, sha256, content, size_bytes, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(user_id, book_id) DO UPDATE SET"
            "   sha256 = excluded.sha256,"
            "   content = excluded.content,"
            "   size_bytes = excluded.size_bytes,"
            "   updated_at = excluded.updated_at",
            (user_id, book_id, digest, text, size, int(time.time())),
        )
    finally:
        conn.close()


@app.head("/api/v1/books/{book_id}/content")
def content_head(book_id: str, request: Request, sha256: str | None = None):
    user = require_user(request)
    conn = db()
    try:
        row = conn.execute(
            "SELECT sha256, size_bytes FROM book_contents WHERE user_id = ? AND book_id = ?",
            (user["id"], book_id),
        ).fetchone()
    finally:
        conn.close()
    if row is not None and (sha256 is None or row["sha256"] == sha256.lower()):
        return Response(
            status_code=200,
            headers={"X-Sha256": row["sha256"], "X-Size": str(row["size_bytes"])},
        )
    return Response(status_code=404)


@app.put("/api/v1/books/{book_id}/content")
async def content_put(book_id: str, request: Request, sha256: str | None = None):
    user = await require_user_async(request)
    if not book_id or len(book_id) > 128:
        raise ApiError(400, "BAD_REQUEST", "book_id 非法")

    async with _HEAVY:
        raw = await _read_limited(request, MAX_CONTENT_BYTES)
        raw = _maybe_gunzip(raw, request, MAX_CONTENT_BYTES)

    # 二进制文档直接挡掉：塞进 TEXT 列只会变成乱码。
    # 用黑名单而不是白名单 —— curl --data-binary 默认发 form-urlencoded，
    # 白名单会误伤合法调用。判定放在读体之后，避免大包体提前响应变成 RST。
    ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    if ctype.startswith(("image/", "audio/", "video/")) or ctype in (
        "application/epub+zip", "application/pdf", "application/zip",
        "application/x-zip-compressed", "application/msword",
    ):
        raise ApiError(415, "UNSUPPORTED_MEDIA_TYPE",
                       f"正文只接受纯文本（当前 Content-Type: {ctype}）；"
                       "EPUB/PDF 请先抽取纯文本再上传")

    if not raw:
        raise ApiError(400, "EMPTY_CONTENT", "正文为空")

    digest = hashlib.sha256(raw).hexdigest()
    if sha256 and sha256.lower() != digest:
        raise ApiError(400, "SHA_MISMATCH", "正文与声明的 sha256 不一致")

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        # errors="replace" 会把 GBK 等编码静默改坏，且下载后 sha256 对不上客户端声明值
        raise ApiError(400, "INVALID_ENCODING",
                       "正文必须是 UTF-8：GBK/GB18030 请先用 TextDecoder('gbk') 转码，"
                       "EPUB 请先抽取纯文本（二进制不要走这个接口）")
    await run_in_threadpool(_content_put, user["id"], book_id, digest, text, len(raw))
    return {"book_id": book_id, "sha256": digest, "size_bytes": len(raw), "stored": True}


@app.get("/api/v1/books/{book_id}/content")
def content_get(book_id: str, request: Request):
    user = require_user(request)
    conn = db()
    try:
        row = conn.execute(
            "SELECT sha256, content, size_bytes FROM book_contents"
            " WHERE user_id = ? AND book_id = ?",
            (user["id"], book_id),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(404, "NO_CONTENT", "云端没有这本书的正文")
    return Response(
        content=row["content"],
        media_type="text/plain; charset=utf-8",
        headers={"X-Sha256": row["sha256"], "X-Size": str(row["size_bytes"])},
    )


# ---------------------------------------------------------------- 公共测试 AI

_ai_lock = threading.Lock()
_ai_usage: dict[str, dict] = {}


def _ai_check_quota(user_id: str) -> None:
    now = time.time()
    day = int(now // 86400)
    minute = int(now // 60)
    with _ai_lock:
        if len(_ai_usage) > 512:
            for uid in [u for u, v in _ai_usage.items() if v["day"] != day]:
                _ai_usage.pop(uid, None)
        st = _ai_usage.get(user_id)
        if st is None or st["day"] != day:
            st = {"day": day, "count": 0, "minute": 0, "min_count": 0}
            _ai_usage[user_id] = st
        if st["minute"] != minute:
            st["minute"] = minute
            st["min_count"] = 0
        if st["count"] >= AI_DAILY_LIMIT:
            raise ApiError(429, "AI_DAILY_LIMIT", "公共测试额度今日已用完")
        if st["min_count"] >= AI_BURST_PER_MIN:
            raise ApiError(429, "AI_RATE_LIMIT", "请求过于频繁，请稍后再试")
        st["count"] += 1
        st["min_count"] += 1


def _ai_refund(user_id: str) -> None:
    """上游故障 / 模型没有产出正文时退还额度：失败的请求不该算用户头上，
    否则一次上游抖动就会吃掉 40 次里的几次。"""
    with _ai_lock:
        st = _ai_usage.get(user_id)
        if not st:
            return
        st["count"] = max(0, st["count"] - 1)
        st["min_count"] = max(0, st["min_count"] - 1)


def _clean_messages(body: dict) -> list[dict]:
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        raise ApiError(400, "BAD_REQUEST", "messages 必须是非空数组")
    if len(messages) > 50:
        raise ApiError(400, "BAD_REQUEST", "messages 过多")
    out = []
    total = 0
    for m in messages:
        if not isinstance(m, dict):
            raise ApiError(400, "BAD_REQUEST", "messages 元素必须是对象")
        role = m.get("role")
        content = m.get("content")
        if role not in ("system", "user", "assistant"):
            raise ApiError(400, "BAD_REQUEST", "role 只能是 system/user/assistant")
        if not isinstance(content, str):
            raise ApiError(400, "BAD_REQUEST", "content 必须是字符串")
        total += len(content)
        if total > MAX_AI_PROMPT_CHARS:
            raise ApiError(413, "PROMPT_TOO_LARGE", "提示词过长")
        out.append({"role": role, "content": content})
    return out


def _sse(obj: dict) -> str:
    return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"


@app.post("/api/v1/ai/chat")
async def ai_chat(request: Request):
    user = await require_user_async(request)
    body = await _json_body(request, MAX_AI_BODY)
    messages = _clean_messages(body)
    stream = bool(body.get("stream"))

    max_tokens = body.get("max_tokens")
    if isinstance(max_tokens, bool):
        raise ApiError(400, "BAD_REQUEST", "max_tokens 必须是整数")
    try:
        max_tokens = int(max_tokens) if max_tokens is not None else 2048
    except (TypeError, ValueError):
        raise ApiError(400, "BAD_REQUEST", "max_tokens 必须是整数")
    max_tokens = max(1, min(max_tokens, AI_MAX_TOKENS_CAP))

    if not MAGPIE_KEY:
        # 必须在扣额度之前：否则未配置时每调一次就白扣一次次数
        raise ApiError(503, "AI_NOT_CONFIGURED", "公共测试服务未配置")

    _ai_check_quota(user["id"])

    payload = {"model": MAGPIE_MODEL, "messages": messages,
               "max_tokens": max_tokens, "stream": stream}
    headers = {"Authorization": f"Bearer {MAGPIE_KEY}", "Content-Type": "application/json"}
    url = f"{MAGPIE_BASE}/chat/completions"
    timeout = httpx.Timeout(120.0, connect=5.0)

    async def _call(tokens: int) -> dict:
        p = dict(payload, max_tokens=tokens)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(url, json=p, headers=headers)
        except httpx.HTTPError:
            _ai_refund(user["id"])
            raise ApiError(502, "AI_UPSTREAM", "公共测试服务暂时不可用")
        if resp.status_code != 200:
            _ai_refund(user["id"])
            raise ApiError(502, "AI_UPSTREAM", "公共测试服务暂时不可用")
        try:
            return resp.json()
        except Exception:
            _ai_refund(user["id"])
            raise ApiError(502, "AI_UPSTREAM", "公共测试服务返回异常")

    if not stream:
        obj = await _call(max_tokens)
        choice = (obj.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        usage = obj.get("usage") or {}

        # 推理模型会把预算耗在 reasoning 上导致正文为空：自动放大一次预算重试
        if not (message.get("content") or "") and choice.get("finish_reason") == "length":
            bigger = min(max_tokens * 3, AI_MAX_TOKENS_CAP)
            if bigger > max_tokens:
                obj = await _call(bigger)
                choice = (obj.get("choices") or [{}])[0]
                message = choice.get("message") or {}
                usage = obj.get("usage") or {}

        if not (message.get("content") or "") and choice.get("finish_reason") == "length":
            _ai_refund(user["id"])
            raise ApiError(502, "AI_TRUNCATED",
                           "模型未产出正文（token 预算被推理占用），请重试或调大 max_tokens")
        return {
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": message.get("content") or ""},
                "finish_reason": choice.get("finish_reason"),
            }],
            "usage": {
                "prompt_tokens": usage.get("prompt_tokens"),
                "completion_tokens": usage.get("completion_tokens"),
                "total_tokens": usage.get("total_tokens"),
            },
        }

    async def _pump(client: httpx.AsyncClient, queue: "asyncio.Queue") -> None:
        """上游读取放在独立任务里：主协程 15s 没数据就发心跳，且不会取消到 httpx 的读。"""
        try:
            async with client.stream("POST", url, json=payload, headers=headers) as resp:
                if resp.status_code != 200:
                    await queue.put(("error", None))
                    return
                async for line in resp.aiter_lines():
                    await queue.put(("line", line))
            await queue.put(("eof", None))
        except Exception:
            await queue.put(("error", None))

    async def event_stream():
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)
        client = httpx.AsyncClient(timeout=timeout)
        task = asyncio.create_task(_pump(client, queue))
        produced = False
        failed = False   # 已经给前端发过错误帧
        try:
            while True:
                try:
                    kind, line = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    # 推理模型可能静默几十秒；不打心跳会被 Cloudflare 的 100s 超时掐断
                    yield ": ping\n\n"
                    continue

                if kind == "error":
                    failed = True
                    if not produced:
                        _ai_refund(user["id"])
                    yield _sse({"error": {"code": "AI_UPSTREAM",
                                          "message": "公共测试服务暂时不可用"}})
                    break
                if kind == "eof":
                    break
                if not line or not line.startswith("data:"):
                    continue

                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    obj = json.loads(data)
                except Exception:
                    continue

                # 上游可能把错误塞进 200 的流里：以前会被静默吞掉，客户端只看到空回复
                if isinstance(obj, dict) and obj.get("error"):
                    failed = True
                    if not produced:
                        _ai_refund(user["id"])
                    yield _sse({"error": {"code": "AI_UPSTREAM",
                                          "message": "公共测试服务暂时不可用"}})
                    break

                choice = (obj.get("choices") or [{}])[0]
                delta = choice.get("delta") or {}
                content = delta.get("content")
                finish = choice.get("finish_reason")
                if not content and finish is None:
                    continue  # 丢掉 reasoning_content 等空转
                if content:
                    produced = True
                elif finish == "length" and not produced:
                    # 全是 reasoning、正文 0 字：明确告诉前端，而不是回一个空气泡
                    failed = True
                    _ai_refund(user["id"])
                    yield _sse({"error": {"code": "AI_TRUNCATED",
                                          "message": "模型未产出正文（token 预算被推理占用），请重试"}})
                    break
                yield _sse({
                    "object": "chat.completion.chunk",
                    "choices": [{
                        "index": 0,
                        "delta": {"content": content} if content else {},
                        "finish_reason": finish,
                    }],
                })
        finally:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):
                pass
            await client.aclose()

        if not produced and not failed:
            # 上游"正常"结束（eof / [DONE]）却一个字正文都没有：
            # 不能默默回一个空气泡，额度也要退回去
            _ai_refund(user["id"])
            yield _sse({"error": {"code": "AI_EMPTY",
                                  "message": "模型没有返回正文，请重试"}})

        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
