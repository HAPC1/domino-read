#!/usr/bin/env bash
# DominoRead 独立管理平台静态发布脚本（校方可移植版）
# 用法:
#   ADMIN_WEB_ROOT=/var/www/domino-admin ADMIN_CHECK_URL=http://127.0.0.1/ ./deploy.sh [--dry-run]
# 可选环境变量：
#   ADMIN_WEB_ROOT   静态发布根目录（默认 /var/www/domino-admin）
#   ADMIN_CHECK_URL  本地自检地址（默认 http://127.0.0.1/，设为空可跳过自检）
#   ADMIN_HOST       自检可选 Host 头（默认空）
set -euo pipefail

ROOT="${ADMIN_WEB_ROOT:-/var/www/domino-admin}"
CHECK_URL="${ADMIN_CHECK_URL-http://127.0.0.1/}"
HOST_HEADER="${ADMIN_HOST:-}"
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

if [ -n "$CHECK_URL" ]; then
  if [ -n "$HOST_HEADER" ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $HOST_HEADER" "$CHECK_URL" || true)
  else
    code=$(curl -s -o /dev/null -w '%{http_code}' "$CHECK_URL" || true)
  fi
  echo "self-check ($CHECK_URL): $code"
  if [ "$code" != "200" ]; then
    echo "WARN: self-check failed, current -> $(readlink -f "$ROOT/current")" >&2
    exit 2
  fi
fi

ls -1dt "$ROOT"/releases/* | tail -n +6 | xargs -r rm -rf
echo "done -> $(readlink -f "$ROOT/current")"
