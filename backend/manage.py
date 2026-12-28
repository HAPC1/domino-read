#!/usr/bin/env python3
"""DominoRead 运维 CLI（账号也可以由用户在登录页自助注册，这里用于建管理号/测试号与运维）

用法（root 或 domino 用户执行）：
  python3 /opt/domino/manage.py init
  python3 /opt/domino/manage.py add-user alice [--invite CODE]
  python3 /opt/domino/manage.py list-users
  python3 /opt/domino/manage.py set-password alice    # 交互式输入，密码不进 shell 历史
  python3 /opt/domino/manage.py rotate-invite alice
  python3 /opt/domino/manage.py revoke-tokens alice
  python3 /opt/domino/manage.py delete-user alice --yes
  python3 /opt/domino/manage.py stats
  python3 /opt/domino/manage.py make-test-users --count 5 [--prefix test]
"""

import argparse
import getpass
import hashlib
import os
import secrets
import sqlite3
import sys
import time

DB_PATH = os.environ.get("DOMINO_DB", "/var/lib/domino/domino.db")

from schema import MIGRATIONS, SCHEMA  # 与 app.py 共用同一份表结构

PBKDF2_ITERATIONS = 240_000


def read_password(prompt: str) -> str:
    """读一个密码（不回显）。

    不用 --password 传明文：命令行参数会留在 shell 历史（~/.bash_history）里，
    也会在执行期间出现在 `ps` 的进程列表中。

    有终端就用 getpass（不回显）；stdin 是管道时读一行 —— Windows 上 getpass
    直接读控制台而不读 stdin，没有控制台时会永久阻塞，所以必须先判断 isatty。
    """
    if not sys.stdin.isatty():
        pw = sys.stdin.readline().rstrip("\r\n")
        if not pw:
            print("\n未读到密码", file=sys.stderr)
            sys.exit(1)
        return pw
    try:
        return getpass.getpass(prompt)
    except (EOFError, KeyboardInterrupt):
        print("\n已取消", file=sys.stderr)
        sys.exit(1)


def read_new_password() -> str:
    while True:
        pw = read_password("设置密码（至少 8 位，输入不回显）: ")
        if len(pw) < 8:
            print("密码至少 8 位", file=sys.stderr)
            continue
        if pw != read_password("再输入一次确认: "):
            print("两次输入不一致，重来", file=sys.stderr)
            continue
        return pw


def hash_password(password: str, salt: bytes | None = None) -> str:
    """必须和 app.hash_password 保持完全一致（算法、轮数、存储格式）。"""
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt.hex()}${digest.hex()}"


def conn() -> sqlite3.Connection:
    c = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA busy_timeout=15000")
    c.execute("PRAGMA foreign_keys=ON")
    return c


def require_schema() -> None:
    """库还没建表时给人话提示，而不是抛一屏 sqlite3.OperationalError 堆栈。"""
    c = conn()
    try:
        has_users = c.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'"
        ).fetchone()
    finally:
        c.close()
    if not has_users:
        print(
            f"数据库还没有建表：{DB_PATH}\n请先执行：python3 manage.py init",
            file=sys.stderr,
        )
        sys.exit(1)


def new_invite() -> str:
    return "-".join(secrets.token_hex(2) for _ in range(4))


def cmd_init(_args) -> None:
    c = conn()
    try:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(SCHEMA)
        for stmt in MIGRATIONS:
            try:
                c.execute(stmt)
            except sqlite3.OperationalError as exc:
                if "duplicate column" not in str(exc).lower():
                    raise
    finally:
        c.close()
    print(f"schema ok -> {DB_PATH}")


def cmd_add_user(args) -> None:
    # 默认建密码账号（与自助注册一致）；--invite 仍可建老式邀请码账号以兼容旧前端
    if args.invite:
        pw_hash, invite = None, args.invite
    else:
        # 密码不走命令行参数（会进 shell 历史和 ps）。read_password 自己区分终端/管道。
        pw = read_new_password()
        pw_hash, invite = hash_password(pw), ""
    uid = secrets.token_hex(8)
    c = conn()
    try:
        c.execute(
            "INSERT INTO users (id, username, invite_code, password_hash, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (uid, args.username.strip().lower(), invite, pw_hash, int(time.time())),
        )
    except sqlite3.IntegrityError:
        print(f"用户已存在: {args.username}", file=sys.stderr)
        sys.exit(1)
    finally:
        c.close()
    print(f"user_id   = {uid}")
    print(f"username  = {args.username.strip().lower()}")
    if pw_hash:
        print("password  = （已按你输入的密码设置，此处不回显）")
    else:
        print(f"invite    = {invite}")


def cmd_set_role(args) -> None:
    """设置用户角色（admin / user）。"""
    name = args.username.strip().lower()
    role = args.role.strip().lower()
    if role not in ("admin", "user"):
        print("role 必须是 admin 或 user", file=sys.stderr)
        sys.exit(1)
    c = conn()
    try:
        cur = c.execute("UPDATE users SET role = ? WHERE username = ?", (role, name))
        if cur.rowcount == 0:
            print("没有这个用户", file=sys.stderr)
            sys.exit(1)
    finally:
        c.close()
    print(f"已将 {name} 角色设为 {role}")


def cmd_set_password(args) -> None:
    """重置密码并吊销该用户全部登录态（忘密码 / 怀疑泄露时用）。"""
    name = args.username.strip().lower()
    new_pw = read_new_password()
    c = conn()
    try:
        c.execute("BEGIN IMMEDIATE")
        cur = c.execute("UPDATE users SET password_hash = ?, invite_code = '' WHERE username = ?",
                        (hash_password(new_pw), name))
        if cur.rowcount == 0:
            c.execute("ROLLBACK")
            print("没有这个用户", file=sys.stderr)
            sys.exit(1)
        n = c.execute(
            "UPDATE api_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id ="
            " (SELECT id FROM users WHERE username = ?)",
            (int(time.time()), name),
        ).rowcount
        c.execute("COMMIT")
    except SystemExit:
        raise
    except Exception:
        if c.in_transaction:
            c.execute("ROLLBACK")
        raise
    finally:
        c.close()
    print(f"已重置 {name} 的密码，并吊销其 {n} 个登录态")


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
            # 测试号统一用随机密码（不再生成邀请码）；密码只在下面打印一次
            pw = secrets.token_urlsafe(12)
            uid = secrets.token_hex(8)
            c.execute(
                "INSERT INTO users (id, username, invite_code, password_hash, created_at)"
                " VALUES (?, ?, '', ?, ?)",
                (uid, name, hash_password(pw), int(time.time())),
            )
            created.append((name, pw, uid))
    finally:
        c.close()

    if not created:
        print("没有新建账号")
        return
    print(f"{'username':<12} {'password':<18} user_id")
    for name, pw, uid in created:
        print(f"{name:<12} {pw:<18} {uid}")
    print(f"\n共新建 {len(created)} 个（上限 10）—— 密码只显示这一次，请立即保存")


def cmd_list_users(_args) -> None:
    c = conn()
    rows = c.execute(
        "SELECT u.id, u.username, u.created_at,"
        " CASE WHEN u.password_hash IS NOT NULL THEN 'password'"
        "      WHEN u.invite_code <> '' THEN 'invite(明文,待升级)' ELSE '无凭据!' END AS cred,"
        " (SELECT COUNT(*) FROM api_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL) AS tokens,"
        " (SELECT cloud_rev FROM cloud_snapshots s WHERE s.user_id = u.id) AS rev"
        " FROM users u ORDER BY u.created_at"
    ).fetchall()
    c.close()
    if not rows:
        print("（没有任何用户）")
        return
    # 注意：故意不打印 invite_code / password_hash —— 运维终端日志经常被留存和转发
    for r in rows:
        ts = time.strftime("%Y-%m-%d %H:%M", time.localtime(r["created_at"]))
        print(f"{r['username']:<16} id={r['id']}  凭据={r['cred']}"
              f"  在线设备={r['tokens']}  cloud_rev={r['rev']}  建号={ts}")


def cmd_rotate_invite(args) -> None:
    invite = new_invite()
    name = args.username.strip().lower()
    c = conn()
    try:
        c.execute("BEGIN IMMEDIATE")
        cur = c.execute(
            "UPDATE users SET invite_code = ?, password_hash = NULL WHERE username = ?",
            (invite, name),
        )
        if cur.rowcount == 0:
            c.execute("ROLLBACK")
            print("没有这个用户", file=sys.stderr)
            sys.exit(1)
        c.execute(
            "UPDATE api_tokens SET revoked_at = ? WHERE revoked_at IS NULL AND user_id ="
            " (SELECT id FROM users WHERE username = ?)",
            (int(time.time()), name),
        )
        c.execute("COMMIT")
    except SystemExit:
        raise
    except Exception:
        if c.in_transaction:
            c.execute("ROLLBACK")
        raise
    finally:
        c.close()
    print(f"新邀请码 = {invite}（已重置密码并吊销旧登录态）")


def cmd_revoke_tokens(args) -> None:
    c = conn()
    cur = c.execute(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id ="
        " (SELECT id FROM users WHERE username = ?) AND revoked_at IS NULL",
        (int(time.time()), args.username.strip().lower()),
    )
    c.close()
    print(f"已吊销 {cur.rowcount} 个登录态")


def cmd_delete_user(args) -> None:
    """彻底删除一个用户及其全部云数据。不可恢复，必须显式 --yes。

    开放注册后这个命令是刚需：要能清掉误注册的/骚扰的账号，把名额腾出来。
    """
    name = args.username.strip().lower()
    if not args.yes:
        print(f"这会永久删除 {name} 及其云快照与全部正文。确认请加 --yes", file=sys.stderr)
        sys.exit(1)
    c = conn()
    try:
        c.execute("BEGIN IMMEDIATE")
        row = c.execute("SELECT id FROM users WHERE username = ?", (name,)).fetchone()
        if row is None:
            c.execute("ROLLBACK")
            print("没有这个用户", file=sys.stderr)
            sys.exit(1)
        uid = row["id"]
        # 外键约束是 ON 的，必须先删子表
        snaps = c.execute("DELETE FROM cloud_snapshots WHERE user_id = ?", (uid,)).rowcount
        books = c.execute("DELETE FROM book_contents WHERE user_id = ?", (uid,)).rowcount
        c.execute("DELETE FROM ai_usage_daily WHERE user_id = ?", (uid,))
        tokens = c.execute("DELETE FROM api_tokens WHERE user_id = ?", (uid,)).rowcount
        c.execute("DELETE FROM users WHERE id = ?", (uid,))
        c.execute("COMMIT")
    except SystemExit:
        raise
    except Exception:
        if c.in_transaction:
            c.execute("ROLLBACK")
        raise
    finally:
        c.close()
    print(f"已删除用户 {name}：快照 {snaps} 条、正文 {books} 本、登录态 {tokens} 个")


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
    # 不带 --invite 时建密码账号：密码交互输入或从 stdin 读，不接受命令行明文
    a.add_argument("--invite", default=None)
    a.set_defaults(func=cmd_add_user)

    sub.add_parser("list-users").set_defaults(func=cmd_list_users)

    sr = sub.add_parser("set-role")
    sr.add_argument("username")
    sr.add_argument("role", choices=["admin", "user"])
    sr.set_defaults(func=cmd_set_role)

    s = sub.add_parser("set-password")
    s.add_argument("username")
    s.set_defaults(func=cmd_set_password)

    d = sub.add_parser("delete-user")
    d.add_argument("username")
    d.add_argument("--yes", action="store_true")
    d.set_defaults(func=cmd_delete_user)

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
    # 除 init 外的命令都依赖已建表。库为空时给人话提示，而不是抛 sqlite 堆栈。
    if args.cmd != "init":
        require_schema()
    args.func(args)


if __name__ == "__main__":
    main()
