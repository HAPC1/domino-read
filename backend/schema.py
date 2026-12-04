"""SQLite 表结构（app.py 与 manage.py 共用，避免两处各写一份）"""

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    username    TEXT UNIQUE NOT NULL,
    invite_code TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    token_hash  TEXT UNIQUE NOT NULL,
    device_name TEXT,
    created_at  INTEGER NOT NULL,
    revoked_at  INTEGER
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
"""
