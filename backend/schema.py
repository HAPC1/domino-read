"""SQLite 表结构（app.py 与 manage.py 共用，避免两处各写一份）

users 表有两套凭据，目的是**不破坏已有账号**：
  - invite_code  : 旧邀请制凭据（明文，仅老账号还在用）
  - password_hash: 新开放注册凭据（PBKDF2-HMAC-SHA256 加盐，格式见 app.hash_password）
新注册的账号 invite_code 为空串且永远不会匹配；老账号 password_hash 为 NULL，
首次用「邀请码」登录成功后会被升级成密码哈希，之后就按普通密码账号处理。
"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id                TEXT PRIMARY KEY,
    username          TEXT UNIQUE NOT NULL,
    invite_code       TEXT NOT NULL DEFAULT '',
    password_hash     TEXT,
    role              TEXT NOT NULL DEFAULT 'user',
    is_active         INTEGER NOT NULL DEFAULT 1,
    max_content_bytes INTEGER,
    ai_daily_limit    INTEGER,
    created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    token_hash  TEXT UNIQUE NOT NULL,
    device_name TEXT,
    created_at  INTEGER NOT NULL,
    revoked_at  INTEGER,
    expires_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON api_tokens(user_id);

CREATE TABLE IF NOT EXISTS cloud_snapshots (
    user_id      TEXT PRIMARY KEY REFERENCES users(id),
    cloud_rev    INTEGER NOT NULL DEFAULT 0,
    device_name  TEXT,
    summary_json TEXT,
    payload_json TEXT,
    updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS book_contents (
    user_id    TEXT NOT NULL REFERENCES users(id),
    book_id    TEXT NOT NULL,
    sha256     TEXT NOT NULL,
    content    TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, book_id)
);
CREATE INDEX IF NOT EXISTS idx_content_sha ON book_contents(user_id, sha256);

CREATE TABLE IF NOT EXISTS system_settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_usage_daily (
    user_id    TEXT NOT NULL REFERENCES users(id),
    date_key   TEXT NOT NULL,
    count      INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, date_key)
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id    TEXT NOT NULL,
    admin_name  TEXT NOT NULL DEFAULT '',
    action      TEXT NOT NULL,
    target_id   TEXT,
    target_name TEXT,
    summary     TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at DESC, id DESC);
"""

# 线上库是用旧版 SCHEMA 建的。CREATE TABLE IF NOT EXISTS
# 不会给已存在的表补列，所以必须单独 ALTER。重复执行会抛 sqlite3.OperationalError
# ("duplicate column name")，调用方捕获后忽略即可。
MIGRATIONS = (
    "ALTER TABLE users ADD COLUMN password_hash TEXT",
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'",
    "ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE users ADD COLUMN max_content_bytes INTEGER",
    "ALTER TABLE users ADD COLUMN ai_daily_limit INTEGER",
    "ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER",
)
