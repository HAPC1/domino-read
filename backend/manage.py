#!/usr/bin/env python3
"""DominoRead 运维 CLI（只有 login，没有 register：账号一律由这里建）

用法（root 或 domino 用户执行）：
  python3 /opt/domino/manage.py init
  python3 /opt/domino/manage.py add-user alice [--invite CODE]
  python3 /opt/domino/manage.py list-users
  python3 /opt/domino/manage.py rotate-invite alice
  python3 /opt/domino/manage.py revoke-tokens alice
  python3 /opt/domino/manage.py stats
  python3 /opt/domino/manage.py make-test-users --count 5 [--prefix test]
"""

import argparse
import os
import secrets
import sqlite3
import sys
import time

DB_PATH = os.environ.get("DOMINO_DB", "/var/lib/domino/domino.db")

from schema import SCHEMA  # 与 app.py 共用同一份表结构


def conn() -> sqlite3.Connection:
    c = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA busy_timeout=15000")
    return c


def new_invite() -> str:
    return "-".join(secrets.token_hex(2) for _ in range(4))


def cmd_init(_args) -> None:
    c = conn()
    c.executescript(SCHEMA)
    c.close()
    print(f"schema ok -> {DB_PATH}")


def cmd_add_user(args) -> None:
    invite = args.invite or new_invite()
    uid = secrets.token_hex(8)
    c = conn()
    try:
        c.execute(
            "INSERT INTO users (id, username, invite_code, created_at) VALUES (?, ?, ?, ?)",
            (uid, args.username.strip().lower(), invite, int(time.time())),
        )
    except sqlite3.IntegrityError:
        print(f"用户已存在: {args.username}", file=sys.stderr)
        sys.exit(1)
    finally:
        c.close()
    print(f"user_id   = {uid}")
    print(f"username  = {args.username.strip().lower()}")
    print(f"invite    = {invite}")


def cmd_make_test_users(args) -> None:
    """一次性批量建测试号，最多 10 个；已存在的跳过，密码/邀请码随机。"""
    count = max(1, min(int(args.count), 10))
    created = []
    c = conn()
    try:
        for i in range(count):
            name = f"{args.prefix}{i + 1}".lower()
            if c.execute("SELECT 1 FROM users WHERE username = ?", (name,)).fetchone():
                print(f"跳过已存在: {name}")
                continue
            invite = new_invite()
            uid = secrets.token_hex(8)
            c.execute(
                "INSERT INTO users (id, username, invite_code, created_at) VALUES (?, ?, ?, ?)",
                (uid, name, invite, int(time.time())),
            )
            created.append((name, invite, uid))
    finally:
        c.close()

    if not created:
        print("没有新建账号")
        return
    print(f"{'username':<12} {'invite_code':<20} user_id")
    for name, invite, uid in created:
        print(f"{name:<12} {invite:<20} {uid}")
    print(f"\n共新建 {len(created)} 个（上限 10）")


def cmd_list_users(_args) -> None:
    c = conn()
    rows = c.execute(
        "SELECT u.id, u.username, u.invite_code, u.created_at,"
        " (SELECT COUNT(*) FROM api_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL) AS tokens,"
        " (SELECT cloud_rev FROM cloud_snapshots s WHERE s.user_id = u.id) AS rev"
        " FROM users u ORDER BY u.created_at"
    ).fetchall()
    c.close()
    if not rows:
        print("（没有任何用户）")
        return
    for r in rows:
        ts = time.strftime("%Y-%m-%d %H:%M", time.localtime(r["created_at"]))
        print(f"{r['username']:<16} id={r['id']}  invite={r['invite_code']}"
              f"  在线设备={r['tokens']}  cloud_rev={r['rev']}  建号={ts}")


def cmd_rotate_invite(args) -> None:
    invite = new_invite()
    c = conn()
    cur = c.execute("UPDATE users SET invite_code = ? WHERE username = ?",
                    (invite, args.username.strip().lower()))
    c.close()
    if cur.rowcount == 0:
        print("没有这个用户", file=sys.stderr)
        sys.exit(1)
    print(f"新邀请码 = {invite}")


def cmd_revoke_tokens(args) -> None:
    c = conn()
    cur = c.execute(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id ="
        " (SELECT id FROM users WHERE username = ?) AND revoked_at IS NULL",
        (int(time.time()), args.username.strip().lower()),
    )
    c.close()
    print(f"已吊销 {cur.rowcount} 个登录态")


def cmd_stats(_args) -> None:
    c = conn()
    def one(sql, *a):
        return c.execute(sql, a).fetchone()[0]
    print(f"users            = {one('SELECT COUNT(*) FROM users')}")
    print(f"active tokens    = {one('SELECT COUNT(*) FROM api_tokens WHERE revoked_at IS NULL')}")
    print(f"snapshots        = {one('SELECT COUNT(*) FROM cloud_snapshots')}")
    print(f"content books    = {one('SELECT COUNT(*) FROM book_contents')}")
    print(f"content bytes    = {one('SELECT COALESCE(SUM(size_bytes),0) FROM book_contents')}")
    c.close()


def main() -> None:
    p = argparse.ArgumentParser(prog="domino-manage")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init").set_defaults(func=cmd_init)

    a = sub.add_parser("add-user")
    a.add_argument("username")
    a.add_argument("--invite", default=None)
    a.set_defaults(func=cmd_add_user)

    sub.add_parser("list-users").set_defaults(func=cmd_list_users)

    r = sub.add_parser("rotate-invite")
    r.add_argument("username")
    r.set_defaults(func=cmd_rotate_invite)

    v = sub.add_parser("revoke-tokens")
    v.add_argument("username")
    v.set_defaults(func=cmd_revoke_tokens)

    sub.add_parser("stats").set_defaults(func=cmd_stats)

    m = sub.add_parser("make-test-users")
    m.add_argument("--count", type=int, default=3)
    m.add_argument("--prefix", default="test")
    m.set_defaults(func=cmd_make_test_users)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
