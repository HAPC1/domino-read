"""
DominoRead 云存档 API  v1.5
read.hapc.store /api/v1  ← Caddy reverse_proxy 127.0.0.1:18300

设计约束：
  * 单 worker、内存硬限 180MB：大请求体一律先判 Content-Length，再限量流式读取
  * 云存档为「元气骑士式」整体覆盖：cloud_rev 做乐观锁，冲突由前端二选一
  * 公共测试 AI：上游 Key/地址只存在于 /etc/domino/env，响应只回 content，剥离
    reasoning_content / id / model / system_fingerprint，异常只回通用错误码
"""

import asyncio
from collections import OrderedDict
import gzip
import hashlib
import hmac
import io
import logging
import json
import os
import re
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

VERSION = "v2.0.0"

DB_PATH = os.environ.get("DOMINO_DB", "/var/lib/domino/domino.db")
MAGPIE_BASE = os.environ.get("MAGPIE_BASE_URL", "http://127.0.0.1:3425/v1").rstrip("/")
MAGPIE_KEY = os.environ.get("MAGPIE_API_KEY", "")
MAGPIE_MODEL = os.environ.get("MAGPIE_MODEL", "auto/deepseek-flash")

MAX_CONTENT_BYTES = int(os.environ.get("MAX_CONTENT_BYTES", 50 * 1024 * 1024))
MAX_SNAPSHOT_BYTES = int(os.environ.get("MAX_SNAPSHOT_BYTES", 16 * 1024 * 1024))
MAX_SUMMARY_BYTES = int(os.environ.get("MAX_SUMMARY_BYTES", 256 * 1024))
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get(
    "ALLOWED_ORIGINS",
    "http://localhost:5173,http://localhost:4173,http://127.0.0.1:5173",
).split(",") if o.strip()]
MAX_AI_BODY = int(os.environ.get("MAX_AI_BODY", 256 * 1024))
MAX_AI_PROMPT_CHARS = int(os.environ.get("MAX_AI_PROMPT_CHARS", 200_000))
# 个人独享模式：<= 0 表示不限次数
AI_DAILY_LIMIT = int(os.environ.get("AI_DAILY_LIMIT", "0"))
AI_BURST_PER_MIN = int(os.environ.get("AI_BURST_PER_MIN", "0"))
AI_MAX_TOKENS_CAP = int(os.environ.get("AI_MAX_TOKENS_CAP", "8192"))
MAX_TOKENS_PER_USER = int(os.environ.get("MAX_TOKENS_PER_USER", "20"))

# ---- 存储配额 ----
# 个人独享模式默认放宽至 5GB（<= 0 表示不限）
MAX_USER_CONTENT_BYTES = int(os.environ.get("MAX_USER_CONTENT_BYTES", str(5 * 1024 * 1024 * 1024)))

# ---- 个人独享：默认关闭公开注册 ----
REGISTER_ENABLED = os.environ.get("REGISTER_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")
MAX_USERS = int(os.environ.get("MAX_USERS", "1"))
USERNAME_MIN, USERNAME_MAX = 3, 24
PASSWORD_MIN, PASSWORD_MAX = 8, 128
# 防剪枝式用户名枚举 + 爆破：按 IP 限速。单 worker 进程内字典即可，重启清零可接受。
AUTH_WINDOW_SEC = 60
# v2.0：登录限速改为「IP+用户名」桶 + 每 IP 总桶，避免校园网 NAT 下全班共用一个桶
AUTH_LOGIN_MAX_PER_WINDOW = int(os.environ.get("AUTH_LOGIN_MAX_PER_WINDOW", "10"))
AUTH_LOGIN_IP_MAX_PER_WINDOW = int(os.environ.get("AUTH_LOGIN_IP_MAX_PER_WINDOW", "60"))
AUTH_REGISTER_MAX_PER_WINDOW = int(os.environ.get("AUTH_REGISTER_MAX_PER_WINDOW", "3"))
AUTH_BUCKETS_MAX = 10_000
TRUST_CF_HEADERS = os.environ.get("TRUST_CF_HEADERS", "0").strip().lower() in ("1", "true", "yes", "on")
# v2.0：token 可选过期（天）。0 = 永不过期（默认，保持旧行为）。
TOKEN_TTL_DAYS = int(os.environ.get("TOKEN_TTL_DAYS", "0"))

PBKDF2_ITERATIONS = 240_000
_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{%d,%d}$" % (USERNAME_MIN - 1, USERNAME_MAX - 1))

from schema import MIGRATIONS, SCHEMA


# ---------------------------------------------------------------- 基础设施

def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=15000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    conn = db()
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        # 老库补列。重复执行拋 "duplicate column name"，说明已迁移过，忽略。
        for stmt in MIGRATIONS:
            try:
                conn.execute(stmt)
            except sqlite3.OperationalError as exc:
                if "duplicate column" not in str(exc).lower():
                    raise
    finally:
        conn.close()


# ---------------------------------------------------------------- 密码与登录限速


def hash_password(password: str, salt: bytes | None = None) -> str:
    """PBKDF2-HMAC-SHA256。存储格式: pbkdf2_sha256$<iter>$<salt_hex>$<hash_hex>。
    用标准库而不是第三方密码库：服务器上不方便装包，且迭代次数写进串里，
    以后调高强度不需要迁移旧哈希。"""
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        # 故意做一次等量计算，避免「账号不存在」比「密码错误」快很多而被计时区分
        hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), b"\x00" * 16, PBKDF2_ITERATIONS)
        return False
    try:
        algo, iter_s, salt_hex, hash_hex = stored.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iterations = int(iter_s)
        expected = bytes.fromhex(hash_hex)
        actual = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


_auth_rate_lock = threading.Lock()
_auth_rate: OrderedDict[str, list[float]] = OrderedDict()


def _client_ip(request: Request) -> str:
    """取限速用的客户端 IP。

    仅当直连对端为本机反代（127.0.0.1 / ::1）时采信转发头；
    CF-Connecting-IP 需显式开启 TRUST_CF_HEADERS=1（防止非 Cloudflare 校内网部署被伪造头绕过限速）。
    """
    peer = (request.client.host if request.client else "?")[:64]
    if peer in ("127.0.0.1", "::1"):
        if TRUST_CF_HEADERS:
            cf = request.headers.get("cf-connecting-ip", "").strip()
            if cf:
                return cf[:64]
        fwd = request.headers.get("x-forwarded-for", "")
        if fwd:
            return fwd.split(",")[-1].strip()[:64] or peer
    return peer


def auth_rate_limit(request: Request, kind: str, limit: int, scope: str = "") -> None:
    """滑动窗口限速（v2.0 支持加 scope，如用户名）。超限返回 429 + Retry-After。"""
    if limit <= 0:
        return
    key = f"{kind}|{scope}|{_client_ip(request)}"
    now = time.monotonic()
    with _auth_rate_lock:
        bucket = _auth_rate.get(key)
        if bucket is None:
            if len(_auth_rate) >= AUTH_BUCKETS_MAX:
                for k in [k for k, v in _auth_rate.items() if not v or v[-1] < now - AUTH_WINDOW_SEC]:
                    _auth_rate.pop(k, None)
                while len(_auth_rate) >= AUTH_BUCKETS_MAX:
                    _auth_rate.popitem(last=False)
            bucket = []
            _auth_rate[key] = bucket
        else:
            _auth_rate.move_to_end(key)
        bucket[:] = [ts for ts in bucket if ts > now - AUTH_WINDOW_SEC]
        if len(bucket) >= limit:
            retry = int(bucket[0] + AUTH_WINDOW_SEC - now) + 1
            raise ApiError(429, "AUTH_RATE_LIMITED", "尝试过于频繁，请稍后再试",
                           {"retry_after_sec": max(1, retry)})
        bucket.append(now)


def _retry_after_headers(exc: "ApiError") -> dict[str, str]:
    """限速 429 时带上 Retry-After。ApiError 定义在下方，这里用字符串注解避免前向引用报错。"""
    sec = exc.extra.get("retry_after_sec")
    return {"Retry-After": str(sec)} if isinstance(sec, int) else {}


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
                # v2.0：基础安全响应头（与 Caddy 静态站头互补）
                if "x-content-type-options" not in headers:
                    headers["X-Content-Type-Options"] = "nosniff"
                if "x-frame-options" not in headers:
                    headers["X-Frame-Options"] = "DENY"
                if "content-security-policy" not in headers:
                    headers["Content-Security-Policy"] = "frame-ancestors 'none'"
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
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Content-Encoding"],    expose_headers=["X-Sha256", "X-Size"],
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
    return JSONResponse(body, status_code=exc.status, headers=_retry_after_headers(exc))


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
            "SELECT u.id, u.username, u.role, u.is_active, u.max_content_bytes, u.ai_daily_limit"
            " FROM api_tokens t JOIN users u ON u.id = t.user_id"
            " WHERE t.token_hash = ? AND t.revoked_at IS NULL"
            " AND (t.expires_at IS NULL OR t.expires_at > ?)",
            (_token_hash(token), int(time.time())),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise ApiError(401, "AUTH_INVALID", "登录态无效")
    if not row["is_active"]:
        raise ApiError(403, "ACCOUNT_DISABLED", "账号已被停用，请联系管理员")
    return row


async def require_user_async(request: Request) -> sqlite3.Row:
    """async 路由专用：把同步 sqlite 查询丢到线程池。

    单 worker 时，同步 DB 调用一旦撞上写锁（大快照/备份），会把整个事件循环
    卡住 —— 所有 SSE 流和 /health 一起停顿。
    """
    return await run_in_threadpool(require_user, request)


def require_admin(request: Request) -> sqlite3.Row:
    user = require_user(request)
    if user["role"] != "admin":
        raise ApiError(403, "FORBIDDEN", "需要管理员权限")
    return user


async def require_admin_async(request: Request) -> sqlite3.Row:
    return await run_in_threadpool(require_admin, request)


def _default_system_settings() -> dict:
    return {
        "register_enabled": REGISTER_ENABLED,
        "max_users": MAX_USERS,
        "default_max_content_bytes": MAX_USER_CONTENT_BYTES,
        "default_ai_daily_limit": AI_DAILY_LIMIT,
        "default_ai_model": MAGPIE_MODEL,
        "allow_byok": False,
        "allowed_models": [],
    }


def _effective_allowed_models(cfg: dict) -> list[str]:
    """v1.8: 普通用户可用的云端模型白名单 = 管理员配置的 allowed_models ∪ 默认模型。

    保证默认模型永远可用；列表非空时才有多模型切换可言。
    """
    default_model = str(cfg.get("default_ai_model") or MAGPIE_MODEL or "").strip()
    raw = cfg.get("allowed_models")
    models: list[str] = []
    if isinstance(raw, list):
        for m in raw:
            s = str(m).strip()
            if s and _MODEL_ID_RE.match(s) and s not in models:
                models.append(s)
    if default_model and default_model not in models:
        models.insert(0, default_model)
    return models


def _audit_log(
    conn: sqlite3.Connection,
    *,
    admin_id: str,
    admin_name: str,
    action: str,
    summary: str,
    target_id: str | None = None,
    target_name: str | None = None,
    now: int | None = None,
) -> None:
    """写入管理操作审计日志（v1.8）。调用方需已持有事务。"""
    conn.execute(
        "INSERT INTO admin_audit_logs (admin_id, admin_name, action, target_id, target_name, summary, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            admin_id,
            admin_name,
            action,
            target_id,
            target_name,
            summary[:500],
            int(now if now is not None else time.time()),
        ),
    )


def _get_system_settings(conn: sqlite3.Connection | None = None) -> dict:
    own = conn is None
    c = conn or db()
    try:
        cfg = _default_system_settings()
        rows = c.execute("SELECT key, value_json FROM system_settings").fetchall()
        for r in rows:
            k = r["key"]
            if k in cfg:
                try:
                    cfg[k] = json.loads(r["value_json"])
                except Exception:
                    pass
        return cfg
    finally:
        if own:
            c.close()


def _today_key() -> str:
    return time.strftime("%Y-%m-%d", time.localtime())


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
    enc = (request.headers.get("content-encoding") or "").strip().lower()

    def _decode_json() -> dict:
        data = _maybe_gunzip(raw, request, limit) if enc == "gzip" else raw
        if not data:
            raise ApiError(400, "BAD_JSON", "请求体为空")
        try:
            body = json.loads(data)
        except Exception:
            raise ApiError(400, "BAD_JSON", "请求体不是合法 JSON")
        if not isinstance(body, dict):
            raise ApiError(400, "BAD_JSON", "请求体必须是 JSON 对象")
        return body

    if len(raw) > 65536 or enc == "gzip":
        return await run_in_threadpool(_decode_json)
    return _decode_json()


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


def _issue_token(conn: sqlite3.Connection, user_id: str, device: str) -> str:
    """签发登录态并只保留最近 N 个有效的。调用方负责事务。"""
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    expires_at = now + TOKEN_TTL_DAYS * 86400 if TOKEN_TTL_DAYS > 0 else None
    conn.execute(
        "INSERT INTO api_tokens (id, user_id, token_hash, device_name, created_at, expires_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (secrets.token_hex(8), user_id, _token_hash(token), device, now, expires_at),
    )
    conn.execute(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL"
        " AND id NOT IN (SELECT id FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL"
        " ORDER BY created_at DESC, rowid DESC LIMIT ?)",
        (now, user_id, user_id, MAX_TOKENS_PER_USER),
    )
    return token


@app.post("/api/v1/auth/register")
async def register(request: Request):
    """公开注册入口。受系统设置 register_enabled 与 max_users 控制。"""
    cfg = await run_in_threadpool(_get_system_settings)
    if not cfg["register_enabled"]:
        raise ApiError(403, "REGISTER_DISABLED", "当前已关闭公开注册，请联系管理员开通账号")
    auth_rate_limit(request, "register", AUTH_REGISTER_MAX_PER_WINDOW)
    body = await _json_body(request, 8 * 1024)
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    device = str(body.get("device_name") or "unknown").strip()[:64] or "unknown"

    if not _USERNAME_RE.match(username):
        raise ApiError(400, "BAD_USERNAME",
                       f"用户名需 {USERNAME_MIN}-{USERNAME_MAX} 位，仅限小写字母、数字、_ . -，且以字母或数字开头")
    if not (PASSWORD_MIN <= len(password) <= PASSWORD_MAX):
        raise ApiError(400, "BAD_PASSWORD",
                       f"密码长度需 {PASSWORD_MIN}-{PASSWORD_MAX} 位")

    # 哈希要算 ~0.1s（PBKDF2 24 万轮），放线程池，否则会卡住事件循环上的所有 SSE 流
    pw_hash = await run_in_threadpool(hash_password, password)
    return await run_in_threadpool(_register_db, username, pw_hash, device)


def _register_db(username: str, pw_hash: str, device: str) -> dict:
    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cfg = _get_system_settings(conn)
        if not cfg["register_enabled"]:
            conn.execute("ROLLBACK")
            raise ApiError(403, "REGISTER_DISABLED", "当前已关闭公开注册，请联系管理员开通账号")
        max_users = int(cfg["max_users"])
        # BEGIN IMMEDIATE 已拿到写锁，这里的 COUNT 和 INSERT 之间不会被别人插队，
        # 所以「检查上限 → 插入」不会竞态超发。
        total = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if max_users > 0 and total >= max_users:
            conn.execute("ROLLBACK")
            raise ApiError(403, "REGISTER_FULL", "注册名额已满", {"max_users": max_users})
        user_id = secrets.token_hex(8)
        conn.execute(
            "INSERT INTO users (id, username, invite_code, password_hash, role, is_active, created_at)"
            " VALUES (?, ?, '', ?, 'user', 1, ?)",
            (user_id, username, pw_hash, int(time.time())),
        )
        token = _issue_token(conn, user_id, device)
        conn.execute("COMMIT")
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    except sqlite3.IntegrityError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        # 不透露「用户名是否存在」以外的信息；注册场景下重名必须如实告知，否则用户没法换
        raise ApiError(409, "USERNAME_TAKEN", "该用户名已被使用")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()
    return {"token": token, "user_id": user_id, "username": username, "role": "user"}


@app.get("/api/v1/auth/config")
def auth_config():
    """登录页用：告诉前端能不能注册、还剩多少名额。不暴露总数等无关信息。"""
    conn = db()
    try:
        cfg = _get_system_settings(conn)
        total = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    finally:
        conn.close()
    max_users = int(cfg["max_users"])
    can_register = bool(cfg["register_enabled"]) and (max_users <= 0 or total < max_users)
    return {"register_enabled": can_register, "max_users": max_users,
            "username_min": USERNAME_MIN, "username_max": USERNAME_MAX,
            "password_min": PASSWORD_MIN, "password_max": PASSWORD_MAX,
            # v2.0：限额单一来源，前端不再各自写死 50MB/16MB/5GB
            "limits": {
                "max_book_bytes": MAX_CONTENT_BYTES,
                "max_snapshot_bytes": MAX_SNAPSHOT_BYTES,
                "max_user_content_bytes": int(cfg["default_max_content_bytes"]),
                "ai_max_tokens_cap": AI_MAX_TOKENS_CAP,
            }}


@app.post("/api/v1/auth/login")
async def login(request: Request):
    body = await _json_body(request, 8 * 1024)
    username = str(body.get("username") or "").strip().lower()
    # 新前端传 password（原样保留首尾空格，与注册/改密一致）；老账号 invite_code 允许 strip。
    raw_password = body.get("password")
    if raw_password is not None and raw_password != "":
        credential = str(raw_password)
    else:
        credential = str(body.get("invite_code") or "").strip()
    device = str(body.get("device_name") or "unknown").strip()[:64] or "unknown"

    if not username or not credential:
        raise ApiError(400, "BAD_REQUEST", "需要 username 与 password")

    # v2.0：每 IP 总桶（防扫号）+ 每 IP+用户名 桶（防定向爆破，校园网 NAT 不再全班连坐）
    auth_rate_limit(request, "login_ip", AUTH_LOGIN_IP_MAX_PER_WINDOW)
    auth_rate_limit(request, "login", AUTH_LOGIN_MAX_PER_WINDOW, scope=username[:64])
    return await run_in_threadpool(_login_db, username, credential, device)


def _login_db(username: str, credential: str, device: str) -> dict:
    """同步实现：由 run_in_threadpool 调用，避免阻塞事件循环。

    校验顺序：先按密码哈希验；老账号（password_hash 为 NULL）再按明文邀请码验，
    验成功后**顺势把邀请码升级成密码哈希** —— 老用户下次照原样输邀请码仍能登录，
    但库里从此不再存明文。
    """
    conn = db()
    try:
        user = conn.execute(
            "SELECT id, username, invite_code, password_hash, role, is_active FROM users WHERE username = ?",
            (username,),
        ).fetchone()

        matched = False
        upgrade_hash: str | None = None
        if user is not None:
            if user["password_hash"]:
                matched = verify_password(credential, user["password_hash"])
            else:
                # 老账号：用 bytes 比较，compare_digest 对非 ASCII 字符串会抛 TypeError
                # （客户端传中文/乱码邀请码时应是 401 而不是 500，线上实测触发过）
                matched = hmac.compare_digest(
                    str(user["invite_code"]).encode("utf-8"), credential.encode("utf-8")
                )
                if matched:
                    upgrade_hash = hash_password(credential)
        else:
            verify_password(credential, None)  # 等量耗时，防用户名枚举

        if not matched:
            raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码不正确")
        if not user["is_active"]:
            raise ApiError(403, "ACCOUNT_DISABLED", "账号已被停用，请联系管理员")

        conn.execute("BEGIN IMMEDIATE")
        if upgrade_hash:
            conn.execute("UPDATE users SET password_hash = ?, invite_code = '' WHERE id = ?",
                         (upgrade_hash, user["id"]))
        token = _issue_token(conn, user["id"], device)
        conn.execute("COMMIT")
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    except sqlite3.IntegrityError:
        # 校验通过到写入之间，账号可能刚被 delete-user 删掉：api_tokens 的外键会失败。
        # 这对用户来说就是「凭据不再有效」，应回 401 而不是 500。
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise ApiError(401, "INVALID_CREDENTIALS", "用户名或密码不正确")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()

    return {"token": token, "user_id": user["id"], "username": user["username"], "role": user["role"]}


# ---------------------------------------------------------------- 云存档

# ---------------------------------------------------------------- 云端变更实时推送（v1.8.1 SSE）

_cloud_event_subs: dict[str, set[asyncio.Queue]] = {}
_CLOUD_EVENT_MAX_SUBS_PER_USER = 32
_CLOUD_EVENT_HEARTBEAT_SEC = 15


def _cloud_event_subscribe(user_id: str) -> asyncio.Queue | None:
    subs = _cloud_event_subs.setdefault(user_id, set())
    if len(subs) >= _CLOUD_EVENT_MAX_SUBS_PER_USER:
        return None
    q: asyncio.Queue = asyncio.Queue(maxsize=16)
    subs.add(q)
    return q


def _cloud_event_unsubscribe(user_id: str, q: asyncio.Queue) -> None:
    subs = _cloud_event_subs.get(user_id)
    if subs is not None:
        subs.discard(q)
        if not subs:
            _cloud_event_subs.pop(user_id, None)


def _disconnect_user_events(user_id: str) -> None:
    """停用/重置密码/删号后立即断开该用户所有在线 SSE 连接。"""
    subs = _cloud_event_subs.get(user_id)
    if not subs:
        return
    for q in list(subs):
        try:
            while q.full():
                q.get_nowait()
            q.put_nowait(None)
        except Exception:
            pass


def _notify_cloud_change(
    user_id: str,
    cloud_rev: int,
    device_name: str | None = None,
    updated_at: int | None = None,
) -> None:
    """在事件循环线程里调用：把 cloud_rev 变化推给该用户所有在线订阅者（非阻塞）。"""
    subs = _cloud_event_subs.get(user_id)
    if not subs:
        return
    payload = {
        "type": "cloud_rev",
        "cloud_rev": cloud_rev,
        "device_name": device_name,
        "updated_at": updated_at,
    }
    for q in list(subs):
        try:
            if q.full():
                try:
                    q.get_nowait()
                except Exception:
                    pass
            q.put_nowait(payload)
        except Exception:
            pass


def _current_cloud_rev(user_id: str) -> dict:
    conn = db()
    try:
        row = conn.execute(
            "SELECT cloud_rev, device_name, updated_at FROM cloud_snapshots WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        return {"cloud_rev": 0, "device_name": None, "updated_at": None}
    return {
        "cloud_rev": int(row["cloud_rev"]),
        "device_name": row["device_name"],
        "updated_at": row["updated_at"],
    }


@app.get("/api/v1/cloud/events")
async def cloud_events(request: Request):
    """SSE：订阅本账号云端存档版本变化。上传成功后由 cloud_snapshot_upload 推送。"""
    user = await require_user_async(request)
    user_id = user["id"]
    existing = _cloud_event_subs.get(user_id)
    if existing is not None and len(existing) >= _CLOUD_EVENT_MAX_SUBS_PER_USER:
        raise ApiError(429, "TOO_MANY_EVENT_STREAMS", "该账号的实时同步连接数已达上限")

    async def event_stream():
        q = _cloud_event_subscribe(user_id)
        if q is None:
            return
        try:
            # 连接建立先补发当前 rev，客户端据此补收断线期间错过的变更
            cur = await run_in_threadpool(_current_cloud_rev, user_id)
            yield _sse({"type": "hello", **cur})
            while True:
                if await request.is_disconnected():
                    break
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=_CLOUD_EVENT_HEARTBEAT_SEC)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if ev is None:
                    break
                yield _sse(ev)
        except asyncio.CancelledError:
            raise
        finally:
            _cloud_event_unsubscribe(user_id, q)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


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
    except sqlite3.IntegrityError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise ApiError(401, "AUTH_INVALID", "登录态无效，请重新登录")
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
            # 只接受真正的整数。int() 会把 1.7 截成 1、把 "1" 转成 1，
            # 等于让调用方用非整数值静默绕过乐观锁。
            if isinstance(expected, bool) or not isinstance(expected, int):
                raise ApiError(400, "BAD_REQUEST", "expected_cloud_rev 必须是整数")
            if expected < 0:
                raise ApiError(400, "BAD_REQUEST", "expected_cloud_rev 不能为负")

        device = str(body.get("device_name") or "unknown").strip()[:64] or "unknown"

        result = await run_in_threadpool(
            _upload_snapshot, user["id"], expected, force, device, summary, payload
        )
        # v1.8.1：上传成功后实时通知该账号的其他在线设备（在事件循环线程里调用）
        _notify_cloud_change(
            user["id"], int(result["cloud_rev"]), device, result.get("updated_at")
        )
        return result


# ---------------------------------------------------------------- 正文分表

def _content_put(user_id: str, book_id: str, digest: str, text: str, size: int) -> None:
    conn = db()
    try:
        # BEGIN IMMEDIATE 拿到写锁后再算已用量：否则两个并发上传都看到「还够」，双双写入而超发。
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT size_bytes FROM book_contents WHERE user_id = ? AND book_id = ?",
            (user_id, book_id),
        ).fetchone()
        old_size = row["size_bytes"] if row else 0
        used = conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM book_contents WHERE user_id = ?",
            (user_id,),
        ).fetchone()[0]
        cfg = _get_system_settings(conn)
        u_row = conn.execute(
            "SELECT role, max_content_bytes FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        if u_row and u_row["role"] == "admin":
            limit_bytes = 0
        elif u_row and u_row["max_content_bytes"] is not None:
            limit_bytes = int(u_row["max_content_bytes"])
        else:
            limit_bytes = int(cfg["default_max_content_bytes"])
        # 覆盖同一本书只算增量；limit_bytes <= 0 时不限制
        if limit_bytes > 0 and used - old_size + size > limit_bytes:
            conn.execute("ROLLBACK")
            raise ApiError(
                413,
                "USER_QUOTA_EXCEEDED",
                "你的云端正文空间已满，请删除不用的书或改用本地备份",
                {
                    "limit_bytes": limit_bytes,
                    "used_bytes": used - old_size,
                },
            )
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
        conn.execute("COMMIT")
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    except sqlite3.IntegrityError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise ApiError(401, "AUTH_INVALID", "登录态无效，请重新登录")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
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
        raw_in = await _read_limited(request, MAX_CONTENT_BYTES)

        # 二进制文档直接挡掉：塞进 TEXT 列只会变成乱码。
        ctype = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        if ctype.startswith(("image/", "audio/", "video/")) or ctype in (
            "application/epub+zip", "application/pdf", "application/zip",
            "application/x-zip-compressed", "application/msword",
        ):
            raise ApiError(415, "UNSUPPORTED_MEDIA_TYPE",
                           f"正文只接受纯文本（当前 Content-Type: {ctype}）；"
                           "EPUB/PDF 请先抽取纯文本再上传")

        def _process_and_store() -> tuple[str, int]:
            raw = _maybe_gunzip(raw_in, request, MAX_CONTENT_BYTES)
            if not raw:
                raise ApiError(400, "EMPTY_CONTENT", "正文为空")
            digest = hashlib.sha256(raw).hexdigest()
            if sha256 and sha256.lower() != digest:
                raise ApiError(400, "SHA_MISMATCH", "正文与声明的 sha256 不一致")
            try:
                text = raw.decode("utf-8")
            except UnicodeDecodeError:
                raise ApiError(400, "INVALID_ENCODING",
                               "正文必须是 UTF-8：GBK/GB18030 请先用 TextDecoder('gbk') 转码，"
                               "EPUB 请先抽取纯文本（二进制不要走这个接口）")
            size = len(raw)
            _content_put(user["id"], book_id, digest, text, size)
            return digest, size

        digest, size = await run_in_threadpool(_process_and_store)
    return {"book_id": book_id, "sha256": digest, "size_bytes": size, "stored": True}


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


@app.delete("/api/v1/books/{book_id}/content")
async def content_delete(book_id: str, request: Request):
    """v2.0：彻底删除一本书时，一并清掉云端的书正文（软删→回收站→彻底清理时调用）。"""
    user = await require_user_async(request)
    if not book_id or len(book_id) > 256:
        raise ApiError(400, "BAD_REQUEST", "book_id 非法")

    def _delete():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            deleted = conn.execute(
                "DELETE FROM book_contents WHERE user_id = ? AND book_id = ?",
                (user["id"], book_id),
            ).rowcount
            conn.execute("COMMIT")
            return {"ok": True, "deleted": int(deleted)}
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    return await run_in_threadpool(_delete)


# ---------------------------------------------------------------- 公共测试 AI

_ai_lock = threading.Lock()
_ai_usage: dict[str, dict] = {}
# v2.0：按「提问轮次」去重计费（turn_key -> (首次计费时间戳, 本轮已调用次数)），短 TTL + 次数封顶防刷
_ai_turn_seen: OrderedDict[str, tuple[float, int]] = OrderedDict()
AI_TURN_CACHE_MAX = 4096
AI_TURN_TTL_SEC = 600
AI_MAX_CALLS_PER_TURN = 8


def _ai_turn_key(user_id: str, turn_id: str | None) -> str | None:
    if not turn_id:
        return None
    return f"{user_id}|{_today_key()}|{turn_id}"


def _ai_check_quota(user: sqlite3.Row, turn_id: str | None = None) -> bool:
    """v2.0：额度按「提问轮次」计——同一 turn_id 在短窗口内（10 分钟、最多 8 次附带调用）不重复扣日额度，
    但每分钟突发限速始终生效。返回 True 表示本次实际扣减了日额度（失败时才可退还）。
    """
    user_id = user["id"]
    is_admin = user["role"] == "admin"
    turn_key = _ai_turn_key(user_id, turn_id)
    now_ts = time.time()

    # 1) 无论是否复用 turn_id，每分钟突发限速始终生效（防单 turn_id 无限并发刷爆上游）
    if not is_admin and AI_BURST_PER_MIN > 0:
        day = int(now_ts // 86400)
        minute = int(now_ts // 60)
        with _ai_lock:
            if len(_ai_usage) > 512:
                for uid in [u for u, v in _ai_usage.items() if v["day"] != day]:
                    _ai_usage.pop(uid, None)
            st = _ai_usage.get(user_id)
            if st is None or st["day"] != day:
                st = {"day": day, "minute": 0, "min_count": 0}
                _ai_usage[user_id] = st
            if st["minute"] != minute:
                st["minute"] = minute
                st["min_count"] = 0
            if st["min_count"] >= AI_BURST_PER_MIN:
                raise ApiError(429, "AI_RATE_LIMIT", "请求过于频繁，请稍后再试")
            st["min_count"] += 1

    # 2) 原子预占 turn_key，防止同 turn_id 并发双扣及超窗/超次滥用
    reserved_new_turn = False
    if turn_key:
        with _ai_lock:
            if len(_ai_turn_seen) >= AI_TURN_CACHE_MAX:
                cutoff = now_ts - AI_TURN_TTL_SEC
                for k in [k for k, v in _ai_turn_seen.items() if v[0] < cutoff]:
                    _ai_turn_seen.pop(k, None)
                while len(_ai_turn_seen) >= AI_TURN_CACHE_MAX:
                    _ai_turn_seen.popitem(last=False)
            prev = _ai_turn_seen.get(turn_key)
            if prev is not None and (now_ts - prev[0]) <= AI_TURN_TTL_SEC and (is_admin or prev[1] < AI_MAX_CALLS_PER_TURN):
                _ai_turn_seen[turn_key] = (prev[0], prev[1] + 1)
                _ai_turn_seen.move_to_end(turn_key)
                return False  # 同一轮附带调用直接放行，不扣日额度
            # 新轮次（或超出单轮上限/过期）：先占位，后续若 DB 失败在 except 中释放
            _ai_turn_seen[turn_key] = (now_ts, 1)
            _ai_turn_seen.move_to_end(turn_key)
            reserved_new_turn = True

    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cfg = _get_system_settings(conn)
        if is_admin:
            daily_limit = 0
        elif user["ai_daily_limit"] is not None:
            daily_limit = int(user["ai_daily_limit"])
        else:
            daily_limit = int(cfg["default_ai_daily_limit"])

        dk = _today_key()
        row = conn.execute(
            "SELECT count FROM ai_usage_daily WHERE user_id = ? AND date_key = ?",
            (user_id, dk),
        ).fetchone()
        used = int(row["count"]) if row else 0
        if daily_limit > 0 and used >= daily_limit:
            conn.execute("ROLLBACK")
            raise ApiError(429, "AI_DAILY_LIMIT", "云端 AI 今日额度已用完")
        conn.execute(
            "INSERT INTO ai_usage_daily (user_id, date_key, count, updated_at)"
            " VALUES (?, ?, 1, ?)"
            " ON CONFLICT(user_id, date_key) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at",
            (user_id, dk, int(time.time())),
        )
        conn.execute("COMMIT")
        return True
    except ApiError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        if reserved_new_turn and turn_key:
            with _ai_lock:
                _ai_turn_seen.pop(turn_key, None)
        raise
    except sqlite3.IntegrityError:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        if reserved_new_turn and turn_key:
            with _ai_lock:
                _ai_turn_seen.pop(turn_key, None)
        raise ApiError(401, "AUTH_INVALID", "登录态无效，请重新登录")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        if reserved_new_turn and turn_key:
            with _ai_lock:
                _ai_turn_seen.pop(turn_key, None)
        raise
    finally:
        conn.close()


def _ai_refund(user_id: str, turn_id: str | None = None) -> None:
    """上游故障 / 模型没有产出正文时退还额度：失败的请求不该算用户头上。

    v2.0：同时清掉 turn 去重标记，避免同一轮重试成功后被「已计费」跳过。
    """
    turn_key = _ai_turn_key(user_id, turn_id)
    with _ai_lock:
        if turn_key:
            _ai_turn_seen.pop(turn_key, None)
        st = _ai_usage.get(user_id)
        if st:
            st["min_count"] = max(0, st["min_count"] - 1)
    conn = db()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE ai_usage_daily SET count = MAX(0, count - 1), updated_at = ?"
            " WHERE user_id = ? AND date_key = ?",
            (int(time.time()), user_id, _today_key()),
        )
        conn.execute("COMMIT")
    except Exception:
        if conn.in_transaction:
            conn.execute("ROLLBACK")
    finally:
        conn.close()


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


_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,128}$")
_TURN_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")


@app.get("/api/v1/ai/models")
async def ai_models(request: Request):
    """列出云端 AI 可用模型；普通用户仅能看到管理员白名单内的模型。"""
    user = await require_user_async(request)
    if not MAGPIE_KEY:
        raise ApiError(503, "AI_NOT_CONFIGURED", "云端 AI 服务未配置")
    url = f"{MAGPIE_BASE}/models"
    headers = {"Authorization": f"Bearer {MAGPIE_KEY}"}
    models: list[dict] = []
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(6.0, connect=3.0)) as client:
            resp = await client.get(url, headers=headers)
        if resp.status_code == 200:
            data = (resp.json() or {}).get("data") or []
            seen: set[str] = set()
            for item in data:
                if not isinstance(item, dict):
                    continue
                mid = str(item.get("id") or "").strip()
                if not mid or mid in seen or not _MODEL_ID_RE.match(mid):
                    continue
                seen.add(mid)
                label = str(item.get("display_name") or mid).strip() or mid
                models.append({"id": mid, "name": label})
    except Exception:
        pass
    cfg = await run_in_threadpool(_get_system_settings)
    default_model = str(cfg.get("default_ai_model") or MAGPIE_MODEL)
    allowed_models = _effective_allowed_models(cfg)
    if not models and default_model:
        models.append({"id": default_model, "name": default_model})
    if user["role"] != "admin":
        known = {m["id"] for m in models}
        models = [m for m in models if m["id"] in allowed_models]
        for mid in allowed_models:
            if mid not in known:
                models.append({"id": mid, "name": mid})
    return {
        "default_model": default_model,
        "models": models,
        "allowed_models": allowed_models,
    }


@app.post("/api/v1/ai/chat")
async def ai_chat(request: Request):
    user = await require_user_async(request)
    body = await _json_body(request, MAX_AI_BODY)
    messages = _clean_messages(body)
    stream = bool(body.get("stream"))
    req_model = str(body.get("model") or "").strip()
    if req_model and not _MODEL_ID_RE.match(req_model):
        raise ApiError(400, "BAD_REQUEST", "model 参数非法")
    cfg = await run_in_threadpool(_get_system_settings)
    default_model = str(cfg.get("default_ai_model") or MAGPIE_MODEL)
    allowed_models = _effective_allowed_models(cfg)
    if user["role"] == "admin":
        target_model = req_model or default_model
    elif req_model:
        if req_model not in allowed_models:
            raise ApiError(400, "MODEL_NOT_ALLOWED", "该模型不在管理员允许的模型列表中")
        target_model = req_model
    else:
        target_model = default_model

    max_tokens = body.get("max_tokens")
    if isinstance(max_tokens, bool):
        raise ApiError(400, "BAD_REQUEST", "max_tokens 必须是整数")
    try:
        max_tokens = int(max_tokens) if max_tokens is not None else 2048
    except (TypeError, ValueError, OverflowError):
        raise ApiError(400, "BAD_REQUEST", "max_tokens 必须是整数")
    max_tokens = max(1, min(max_tokens, AI_MAX_TOKENS_CAP))

    raw_turn_id = body.get("turn_id")
    turn_id: str | None = None
    if raw_turn_id is not None:
        if not isinstance(raw_turn_id, str) or not _TURN_ID_RE.match(raw_turn_id):
            raise ApiError(400, "BAD_REQUEST", "turn_id 必须是 4-64 位字母数字/_/-")
        turn_id = raw_turn_id

    if not MAGPIE_KEY:
        # 必须在扣额度之前：否则未配置时每调一次就白扣一次次数
        raise ApiError(503, "AI_NOT_CONFIGURED", "云端 AI 服务未配置")

    charged = await run_in_threadpool(_ai_check_quota, user, turn_id)
    refunded = False

    async def _maybe_refund() -> None:
        nonlocal refunded
        if charged and not refunded:
            refunded = True
            await run_in_threadpool(_ai_refund, user["id"], turn_id)

    payload = {"model": target_model, "messages": messages,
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
            await _maybe_refund()
            raise ApiError(502, "AI_UPSTREAM", "云端 AI 服务暂时不可用")
        if resp.status_code != 200:
            await _maybe_refund()
            raise ApiError(502, "AI_UPSTREAM", "云端 AI 服务暂时不可用")
        try:
            data = resp.json()
            if not isinstance(data, dict):
                raise ValueError("non-dict")
            return data
        except Exception:
            await _maybe_refund()
            raise ApiError(502, "AI_UPSTREAM", "云端 AI 服务返回异常")

    def _extract_choice(obj: dict) -> tuple[dict, dict, dict]:
        choices = obj.get("choices")
        first = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
        msg = first.get("message") if isinstance(first.get("message"), dict) else {}
        usage = obj.get("usage") if isinstance(obj.get("usage"), dict) else {}
        return first, msg, usage

    if not stream:
        obj = await _call(max_tokens)
        choice, message, usage = _extract_choice(obj)

        # 推理模型会把预算耗在 reasoning 上导致正文为空：自动放大一次预算重试
        if not (message.get("content") or "") and choice.get("finish_reason") == "length":
            bigger = min(max_tokens * 3, AI_MAX_TOKENS_CAP)
            if bigger > max_tokens:
                obj = await _call(bigger)
                choice, message, usage = _extract_choice(obj)

        if not (message.get("content") or "") and choice.get("finish_reason") == "length":
            await _maybe_refund()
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
                        await _maybe_refund()
                    yield _sse({"error": {"code": "AI_UPSTREAM",
                                          "message": "云端 AI 服务暂时不可用"}})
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
                if not isinstance(obj, dict):
                    continue

                # 上游可能把错误塞进 200 的流里：以前会被静默吞掉，客户端只看到空回复
                if obj.get("error"):
                    failed = True
                    if not produced:
                        await _maybe_refund()
                    yield _sse({"error": {"code": "AI_UPSTREAM",
                                          "message": "云端 AI 服务暂时不可用"}})
                    break

                choices = obj.get("choices")
                choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
                delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else {}
                content = delta.get("content")
                finish = choice.get("finish_reason")
                if not content and finish is None:
                    continue  # 丢掉 reasoning_content 等空转
                if content:
                    produced = True
                elif finish == "length" and not produced:
                    # 全是 reasoning、正文 0 字：明确告诉前端，而不是回一个空气泡
                    failed = True
                    await _maybe_refund()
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
            await _maybe_refund()
            yield _sse({"error": {"code": "AI_EMPTY",
                                  "message": "模型没有返回正文，请重试"}})

        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------- 用户能力与后台管理


@app.get("/api/v1/user/capabilities")
def user_capabilities(request: Request):
    user = require_user(request)
    conn = db()
    try:
        cfg = _get_system_settings(conn)
        used_bytes = conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM book_contents WHERE user_id = ?",
            (user["id"],),
        ).fetchone()[0]
        dk = _today_key()
        ai_row = conn.execute(
            "SELECT count FROM ai_usage_daily WHERE user_id = ? AND date_key = ?",
            (user["id"], dk),
        ).fetchone()
        daily_used = int(ai_row["count"]) if ai_row else 0
    finally:
        conn.close()

    is_admin = user["role"] == "admin"
    if is_admin:
        max_bytes = 0
        daily_limit = 0
    else:
        max_bytes = (
            int(user["max_content_bytes"])
            if user["max_content_bytes"] is not None
            else int(cfg["default_max_content_bytes"])
        )
        daily_limit = (
            int(user["ai_daily_limit"])
            if user["ai_daily_limit"] is not None
            else int(cfg["default_ai_daily_limit"])
        )

    default_model = str(cfg.get("default_ai_model") or MAGPIE_MODEL)
    return {
        "user_id": user["id"],
        "username": user["username"],
        "role": user["role"],
        "is_active": bool(user["is_active"]),
        "quota": {
            "used_bytes": int(used_bytes),
            "max_bytes": max_bytes,
        },
        "ai": {
            "daily_limit": daily_limit,
            "daily_used": daily_used,
            "default_model": default_model,
            "allowed_models": _effective_allowed_models(cfg),
        },
        "features": {
            "is_admin": is_admin,
            "allow_byok": is_admin or bool(cfg.get("allow_byok")),
            "allow_eval_lab": is_admin,
        },
    }


@app.get("/api/v1/admin/stats")
def admin_stats(request: Request):
    require_admin(request)
    conn = db()
    try:
        total_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        active_users = conn.execute("SELECT COUNT(*) FROM users WHERE is_active = 1").fetchone()[0]
        total_bytes = conn.execute(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM book_contents"
        ).fetchone()[0]
        total_snapshots = conn.execute("SELECT COUNT(*) FROM cloud_snapshots").fetchone()[0]
        dk = _today_key()
        ai_today = conn.execute(
            "SELECT COALESCE(SUM(count), 0) FROM ai_usage_daily WHERE date_key = ?",
            (dk,),
        ).fetchone()[0]
    finally:
        conn.close()
    return {
        "total_users": int(total_users),
        "active_users": int(active_users),
        "total_storage_bytes": int(total_bytes),
        "total_snapshots": int(total_snapshots),
        "ai_calls_today": int(ai_today),
    }


@app.get("/api/v1/admin/users")
def admin_list_users(request: Request, q: str = "", limit: int = 50, offset: int = 0):
    require_admin(request)
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    dk = _today_key()
    q_clean = q.strip().lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    like = f"%{q_clean}%" if q_clean else "%"
    conn = db()
    try:
        total = conn.execute(
            "SELECT COUNT(*) FROM users WHERE username LIKE ? ESCAPE '\\'",
            (like,),
        ).fetchone()[0]
        rows = conn.execute(
            "SELECT u.id, u.username, u.role, u.is_active, u.max_content_bytes,"
            "       u.ai_daily_limit, u.created_at,"
            "       COALESCE((SELECT SUM(size_bytes) FROM book_contents bc WHERE bc.user_id = u.id), 0) AS used_bytes,"
            "       COALESCE((SELECT count FROM ai_usage_daily ad WHERE ad.user_id = u.id AND ad.date_key = ?), 0) AS ai_today"
            " FROM users u"
            " WHERE u.username LIKE ? ESCAPE '\\'"
            " ORDER BY u.created_at DESC, u.id DESC"
            " LIMIT ? OFFSET ?",
            (dk, like, limit, offset),
        ).fetchall()
    finally:
        conn.close()

    return {
        "total": int(total),
        "users": [
            {
                "id": r["id"],
                "username": r["username"],
                "role": r["role"],
                "is_active": bool(r["is_active"]),
                "max_content_bytes": r["max_content_bytes"],
                "ai_daily_limit": r["ai_daily_limit"],
                "used_bytes": int(r["used_bytes"]),
                "ai_today": int(r["ai_today"]),
                "created_at": int(r["created_at"]),
            }
            for r in rows
        ],
    }


@app.post("/api/v1/admin/users")
async def admin_create_user(request: Request):
    """管理员在后台直接创建账号（不受公开注册开关与名额限制）。v1.9"""
    admin = await require_admin_async(request)
    body = await _json_body(request, 8 * 1024)
    username = str(body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    role = str(body.get("role") or "user").strip()
    if not _USERNAME_RE.match(username):
        raise ApiError(400, "BAD_USERNAME",
                       f"用户名需 {USERNAME_MIN}-{USERNAME_MAX} 位，仅限小写字母、数字、_ . -，且以字母或数字开头")
    if not (PASSWORD_MIN <= len(password) <= PASSWORD_MAX):
        raise ApiError(400, "BAD_PASSWORD", f"密码长度需 {PASSWORD_MIN}-{PASSWORD_MAX} 位")
    if role not in ("admin", "user"):
        raise ApiError(400, "BAD_REQUEST", "role 只能是 admin 或 user")
    pw_hash = await run_in_threadpool(hash_password, password)

    def _create():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            user_id = secrets.token_hex(8)
            conn.execute(
                "INSERT INTO users (id, username, invite_code, password_hash, role, is_active, created_at)"
                " VALUES (?, ?, '', ?, ?, 1, ?)",
                (user_id, username, pw_hash, role, int(time.time())),
            )
            _audit_log(
                conn,
                admin_id=admin["id"],
                admin_name=admin["username"],
                action="create_user",
                summary=f"新建用户 {username}（{'管理员' if role == 'admin' else '普通用户'}）",
                target_id=user_id,
                target_name=username,
            )
            conn.execute("COMMIT")
            return {"user_id": user_id, "username": username, "role": role}
        except sqlite3.IntegrityError:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise ApiError(409, "USERNAME_TAKEN", "该用户名已被使用")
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

    return await run_in_threadpool(_create)


@app.patch("/api/v1/admin/users/{user_id}")
async def admin_update_user(user_id: str, request: Request):
    admin = await require_admin_async(request)
    body = await _json_body(request, 8 * 1024)

    def _update():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            caller = conn.execute(
                "SELECT role, is_active FROM users WHERE id = ?", (admin["id"],)
            ).fetchone()
            if caller is None or caller["role"] != "admin" or not caller["is_active"]:
                conn.execute("ROLLBACK")
                raise ApiError(403, "FORBIDDEN", "当前账号已不具备管理员权限")
            target = conn.execute(
                "SELECT id, username, role, is_active, max_content_bytes, ai_daily_limit FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if target is None:
                conn.execute("ROLLBACK")
                raise ApiError(404, "USER_NOT_FOUND", "用户不存在")

            new_role = target["role"]
            if "role" in body:
                if body["role"] not in ("admin", "user"):
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "BAD_REQUEST", "role 只能是 admin 或 user")
                if user_id == admin["id"] and body["role"] != "admin":
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "CANNOT_SELF_DEMOTE", "不能取消自己的管理员权限")
                new_role = body["role"]

            new_active = int(target["is_active"])
            if "is_active" in body:
                if not isinstance(body["is_active"], bool):
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "BAD_REQUEST", "is_active 必须是布尔值")
                if user_id == admin["id"] and not body["is_active"]:
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "CANNOT_SELF_DISABLE", "不能停用自己的当前账号")
                new_active = 1 if body["is_active"] else 0

            new_max_bytes = target["max_content_bytes"]
            if "max_content_bytes" in body:
                v = body["max_content_bytes"]
                if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v < 0):
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "BAD_REQUEST", "max_content_bytes 必须是非负整数或 null")
                new_max_bytes = v

            new_ai_limit = target["ai_daily_limit"]
            if "ai_daily_limit" in body:
                v = body["ai_daily_limit"]
                if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v < 0):
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "BAD_REQUEST", "ai_daily_limit 必须是非负整数或 null")
                new_ai_limit = v

            if target["role"] == "admin" and int(target["is_active"]) == 1 and (new_role != "admin" or new_active == 0):
                other_admins = conn.execute(
                    "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
                    (user_id,),
                ).fetchone()[0]
                if other_admins < 1:
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "LAST_ADMIN_PROTECTED", "至少需要保留一位启用中的管理员")

            conn.execute(
                "UPDATE users SET role = ?, is_active = ?, max_content_bytes = ?, ai_daily_limit = ?"
                " WHERE id = ?",
                (new_role, new_active, new_max_bytes, new_ai_limit, user_id),
            )
            if new_active == 0:
                conn.execute(
                    "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                    (int(time.time()), user_id),
                )
            changes: list[str] = []
            if new_role != target["role"]:
                changes.append(f"角色 {target['role']} → {new_role}")
            if new_active != int(target["is_active"]):
                changes.append(f"启用状态 {bool(target['is_active'])} → {bool(new_active)}")
            if new_max_bytes != target["max_content_bytes"]:
                changes.append(f"存储配额 {target['max_content_bytes']} → {new_max_bytes}")
            if new_ai_limit != target["ai_daily_limit"]:
                changes.append(f"每日 AI 次数 {target['ai_daily_limit']} → {new_ai_limit}")
            if changes:
                _audit_log(
                    conn,
                    admin_id=admin["id"],
                    admin_name=admin["username"],
                    action="update_user",
                    target_id=user_id,
                    target_name=target["username"],
                    summary=f"更新用户 {target['username']}：" + "；".join(changes),
                )
            conn.execute("COMMIT")
            return {
                "id": user_id,
                "role": new_role,
                "is_active": bool(new_active),
                "max_content_bytes": new_max_bytes,
                "ai_daily_limit": new_ai_limit,
            }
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

    res = await run_in_threadpool(_update)
    if not res["is_active"]:
        _disconnect_user_events(user_id)
    return res


@app.post("/api/v1/admin/users/{user_id}/reset-password")
async def admin_reset_password(user_id: str, request: Request):
    admin = await require_admin_async(request)
    body = await _json_body(request, 8 * 1024)
    password = str(body.get("password") or "")
    if not (PASSWORD_MIN <= len(password) <= PASSWORD_MAX):
        raise ApiError(400, "BAD_PASSWORD", f"密码长度需 {PASSWORD_MIN}-{PASSWORD_MAX} 位")
    pw_hash = await run_in_threadpool(hash_password, password)

    def _reset():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            target = conn.execute(
                "SELECT username FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            if target is None:
                conn.execute("ROLLBACK")
                raise ApiError(404, "USER_NOT_FOUND", "用户不存在")
            conn.execute(
                "UPDATE users SET password_hash = ?, invite_code = '' WHERE id = ?",
                (pw_hash, user_id),
            )
            conn.execute(
                "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
                (int(time.time()), user_id),
            )
            _audit_log(
                conn,
                admin_id=admin["id"],
                admin_name=admin["username"],
                action="reset_password",
                target_id=user_id,
                target_name=target["username"],
                summary=f"重置 {target['username']} 密码并吊销全部登录态",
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
        return {"ok": True}

    res = await run_in_threadpool(_reset)
    _disconnect_user_events(user_id)
    return res


@app.get("/api/v1/admin/settings")
def admin_get_settings(request: Request):
    require_admin(request)
    return _get_system_settings()


@app.put("/api/v1/admin/settings")
async def admin_put_settings(request: Request):
    admin = await require_admin_async(request)
    body = await _json_body(request, 16 * 1024)
    allowed_keys = {
        "register_enabled": bool,
        "max_users": int,
        "default_max_content_bytes": int,
        "default_ai_daily_limit": int,
        "default_ai_model": str,
        "allow_byok": bool,
    }
    updates: dict[str, object] = {}
    for k, expected_type in allowed_keys.items():
        if k not in body:
            continue
        val = body[k]
        if expected_type is bool:
            if not isinstance(val, bool):
                raise ApiError(400, "BAD_REQUEST", f"{k} 必须是布尔值")
        elif expected_type is int:
            if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                raise ApiError(400, "BAD_REQUEST", f"{k} 必须是非负整数")
        elif expected_type is str:
            if not isinstance(val, str) or (val.strip() and not _MODEL_ID_RE.match(val.strip())):
                raise ApiError(400, "BAD_REQUEST", f"{k} 格式非法")
            val = val.strip()
        updates[k] = val

    if "allowed_models" in body:
        raw_models = body["allowed_models"]
        if not isinstance(raw_models, list) or len(raw_models) == 0 or len(raw_models) > 12:
            raise ApiError(400, "BAD_REQUEST", "allowed_models 必须是 1-12 个模型 ID 的数组")
        cleaned: list[str] = []
        for item in raw_models:
            if not isinstance(item, str) or not _MODEL_ID_RE.match(item.strip()):
                raise ApiError(400, "BAD_REQUEST", "allowed_models 含非法模型 ID")
            mid = item.strip()
            if mid not in cleaned:
                cleaned.append(mid)
        updates["allowed_models"] = cleaned

    def _save():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            before = _get_system_settings(conn)
            now = int(time.time())
            for k, v in updates.items():
                conn.execute(
                    "INSERT INTO system_settings (key, value_json, updated_at)"
                    " VALUES (?, ?, ?)"
                    " ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
                    (k, json.dumps(v, ensure_ascii=False), now),
                )
            changed: list[str] = []
            for k, v in updates.items():
                if before.get(k) != v:
                    changed.append(f"{k}: {before.get(k)} → {v}")
            if changed:
                _audit_log(
                    conn,
                    admin_id=admin["id"],
                    admin_name=admin["username"],
                    action="update_settings",
                    summary="修改全局配置：" + "；".join(changed),
                    now=now,
                )
            conn.execute("COMMIT")
            return _get_system_settings(conn)
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    return await run_in_threadpool(_save)


@app.get("/api/v1/admin/audit-logs")
def admin_audit_logs(request: Request, limit: int = 100):
    require_admin(request)
    limit = max(1, min(limit, 100))
    conn = db()
    try:
        rows = conn.execute(
            "SELECT id, admin_id, admin_name, action, target_id, target_name, summary, created_at"
            " FROM admin_audit_logs ORDER BY created_at DESC, id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    finally:
        conn.close()
    return {
        "logs": [
            {
                "id": int(r["id"]),
                "admin_id": r["admin_id"],
                "admin_name": r["admin_name"],
                "action": r["action"],
                "target_id": r["target_id"],
                "target_name": r["target_name"],
                "summary": r["summary"],
                "created_at": int(r["created_at"]),
            }
            for r in rows
        ]
    }


def _delete_user_cascade(conn: sqlite3.Connection, user_id: str) -> dict:
    """级联删除用户及其全部云端数据（快照/正文/AI 用量/Token/用户本身）。"""
    snaps = conn.execute("DELETE FROM cloud_snapshots WHERE user_id = ?", (user_id,)).rowcount
    books = conn.execute("DELETE FROM book_contents WHERE user_id = ?", (user_id,)).rowcount
    usage = conn.execute("DELETE FROM ai_usage_daily WHERE user_id = ?", (user_id,)).rowcount
    tokens = conn.execute("DELETE FROM api_tokens WHERE user_id = ?", (user_id,)).rowcount
    conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return {"snapshots": snaps, "contents": books, "ai_usage": usage, "tokens": tokens}


@app.delete("/api/v1/admin/users/{user_id}")
async def admin_delete_user(user_id: str, request: Request):
    admin = await require_admin_async(request)

    def _delete():
        conn = db()
        try:
            conn.execute("BEGIN IMMEDIATE")
            caller = conn.execute(
                "SELECT role, is_active FROM users WHERE id = ?", (admin["id"],)
            ).fetchone()
            if caller is None or caller["role"] != "admin" or not caller["is_active"]:
                conn.execute("ROLLBACK")
                raise ApiError(403, "FORBIDDEN", "当前账号已不具备管理员权限")
            target = conn.execute(
                "SELECT id, username, role, is_active FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            if target is None:
                conn.execute("ROLLBACK")
                raise ApiError(404, "USER_NOT_FOUND", "用户不存在")
            if user_id == admin["id"]:
                conn.execute("ROLLBACK")
                raise ApiError(400, "CANNOT_DELETE_SELF", "不能删除当前登录的管理员账号")
            if target["role"] == "admin" and int(target["is_active"]) == 1:
                other_admins = conn.execute(
                    "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
                    (user_id,),
                ).fetchone()[0]
                if other_admins < 1:
                    conn.execute("ROLLBACK")
                    raise ApiError(400, "LAST_ADMIN_PROTECTED", "至少需要保留一位启用中的管理员")
            counts = _delete_user_cascade(conn, user_id)
            _audit_log(
                conn,
                admin_id=admin["id"],
                admin_name=admin["username"],
                action="delete_user",
                target_id=user_id,
                target_name=target["username"],
                summary=(
                    f"删除用户 {target['username']}：快照 {counts['snapshots']} 条、"
                    f"正文 {counts['contents']} 本、登录态 {counts['tokens']} 个"
                ),
            )
            conn.execute("COMMIT")
            return {"ok": True, "deleted_user_id": user_id, "username": target["username"], **counts}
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

    res = await run_in_threadpool(_delete)
    _disconnect_user_events(user_id)
    return res


@app.post("/api/v1/user/delete-account")
async def user_delete_account(request: Request):
    """普通用户自助注销：校验密码后清空该账号的全部云端数据（本机 IndexedDB 不受影响）。"""
    user = await require_user_async(request)
    body = await _json_body(request, 8 * 1024)
    password = str(body.get("password") or "")
    if not password:
        raise ApiError(400, "BAD_REQUEST", "需要输入当前密码确认注销")
    auth_rate_limit(request, "delete_account", AUTH_LOGIN_MAX_PER_WINDOW, scope=user["id"])

    def _verify_and_delete():
        conn = db()
        try:
            # 在开启写锁之前完成 PBKDF2 校验，避免 24 万轮哈希长时间占用 SQLite 写锁
            row = conn.execute(
                "SELECT id, username, role, invite_code, password_hash FROM users WHERE id = ?",
                (user["id"],),
            ).fetchone()
            if row is None:
                raise ApiError(401, "AUTH_INVALID", "登录态无效")
            if row["role"] == "admin":
                raise ApiError(400, "CANNOT_DELETE_SELF", "管理员账号不能自助注销，请先移交权限")
            if row["password_hash"]:
                matched = verify_password(password, row["password_hash"])
            else:
                matched = hmac.compare_digest(
                    str(row["invite_code"]).encode("utf-8"), password.encode("utf-8")
                )
            if not matched:
                raise ApiError(401, "INVALID_CREDENTIALS", "密码不正确")

            conn.execute("BEGIN IMMEDIATE")
            fresh = conn.execute(
                "SELECT id, role FROM users WHERE id = ?", (user["id"],)
            ).fetchone()
            if fresh is None:
                conn.execute("ROLLBACK")
                raise ApiError(401, "AUTH_INVALID", "登录态无效")
            if fresh["role"] == "admin":
                conn.execute("ROLLBACK")
                raise ApiError(400, "CANNOT_DELETE_SELF", "管理员账号不能自助注销，请先移交权限")
            counts = _delete_user_cascade(conn, user["id"])
            _audit_log(
                conn,
                admin_id=user["id"],
                admin_name=user["username"],
                action="delete_account",
                target_id=user["id"],
                target_name=user["username"],
                summary=(
                    f"用户自助注销并清空云端数据：快照 {counts['snapshots']} 条、"
                    f"正文 {counts['contents']} 本"
                ),
            )
            conn.execute("COMMIT")
            return {"ok": True, "deleted_user_id": user["id"], **counts}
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

    res = await run_in_threadpool(_verify_and_delete)
    _disconnect_user_events(user["id"])
    return res
