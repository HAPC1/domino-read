#!/usr/bin/env bash
# DominoRead 管理平台（admin-read-test.hapc.store）静态发布脚本
# 用法: sudo ./deploy.sh [--dry-run]
set -euo pipefail

ROOT=/var/www/domino-admin-test
SRC="$(cd "$(dirname "$0")" && pwd)/index.html"
DRY_RUN=0
if [ "${1:-}" = "--dry-run" ]; then DRY_RUN=1; fi

[ -f "$SRC" ] || { echo "FATAL: index.html not found" >&2; exit 1; }
ts=$(date +%Y%m%d-%H%M%S)
REL="$ROOT/releases/$ts"
i=1
while [ -e "$REL" ]; do REL="$ROOT/releases/$ts-$i"; i=$((i + 1)); done

echo "source:  $SRC"
echo "release: $REL"
if [ "$DRY_RUN" = "1" ]; then echo "(dry-run, no changes)"; exit 0; fi

mkdir -p "$REL"
install -m 644 "$SRC" "$REL/index.html"
chmod -R a+rX "$REL"

ln -sfn "$REL" "$ROOT/.current.new"
mv -Tf "$ROOT/.current.new" "$ROOT/current"

code=$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: admin-read-test.hapc.store' http://127.0.0.1/ || true)
echo "self-check /: $code"
if [ "$code" != "200" ]; then echo "WARN: self-check failed, current -> $(readlink -f "$ROOT/current")" >&2; exit 2; fi

ls -1dt "$ROOT"/releases/* | tail -n +6 | xargs -r rm -rf
echo "done -> $(readlink -f "$ROOT/current")"
