#!/opt/domino/venv/bin/python
"""SQLite 热备份：脚本内部用 sqlite3 backup API，不需要 sqlite3 CLI。

保留最近 7 份。由 domino-backup.timer 每天 03:30 触发。

注意：库里有书籍 TXT 正文，后期可能几百 MB。压缩必须流式分块
（shutil.copyfileobj），不能 f.read() 一次性读入 —— 这台机只剩几百 MB
可用内存，整库读入会在凌晨备份时直接触发系统 OOM，连带杀掉 API/Hermes。
"""
import glob
import gzip
import os
import shutil
import sqlite3
import time

SRC = os.environ.get("DOMINO_DB", "/var/lib/domino/domino.db")
DEST_DIR = os.environ.get("DOMINO_BACKUP_DIR", "/var/backups/domino")
KEEP = int(os.environ.get("DOMINO_BACKUP_KEEP", "7"))
CHUNK = 1024 * 1024  # 1MB / 次，内存恒定

os.makedirs(DEST_DIR, exist_ok=True)
stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime())
tmp = os.path.join(DEST_DIR, f".domino-{stamp}.db")
final = os.path.join(DEST_DIR, f"domino-{stamp}.db.gz")

try:
    src = sqlite3.connect(SRC, timeout=30)
    dst = sqlite3.connect(tmp)
    try:
        with dst:
            src.backup(dst)
    finally:
        dst.close()
        src.close()

    with open(tmp, "rb") as f, gzip.open(final, "wb", compresslevel=6) as g:
        shutil.copyfileobj(f, g, length=CHUNK)
finally:
    if os.path.exists(tmp):   # 任何一步失败都不留半截临时文件
        os.unlink(tmp)

for old in sorted(glob.glob(os.path.join(DEST_DIR, "domino-*.db.gz")))[:-KEEP]:
    os.unlink(old)

size = os.path.getsize(final)
print(f"backup ok -> {final} ({size/1024:.1f} KB)")
