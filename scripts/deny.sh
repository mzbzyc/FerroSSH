#!/usr/bin/env bash
# 依赖策略检查（cargo-deny）：许可证白名单、来源限制、禁止通配版本、重复版本提示、安全公告。
# 用法：bash scripts/deny.sh [check 子命令参数...]（默认等价于 cargo deny check）
#
# 本机无法访问 GitHub 时自动改用 gitcode 上的 advisory-db 镜像（默认 D:/rust/advisory-db，
# 可用环境变量 RUSTSEC_DB 覆盖）：复制到 cargo-deny 期望的缓存目录后以 --offline 运行。
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/dev-env.sh

if ! command -v cargo-deny >/dev/null 2>&1; then
  echo "cargo-deny 未安装：cargo install cargo-deny --locked" >&2
  exit 1
fi

MIRROR="${RUSTSEC_DB:-D:/rust/advisory-db}"
# cargo-deny 的 advisory 数据库缓存路径：$CARGO_HOME/advisory-dbs/advisory-db-<xxhash64(默认 URL 小写)>
DB_CACHE="${CARGO_HOME:-$HOME/.cargo}/advisory-dbs/advisory-db-3157b0e258782691"

if [[ -d "$MIRROR/.git" ]]; then
  if [[ ! -d "$DB_CACHE/.git" ]]; then
    mkdir -p "$(dirname "$DB_CACHE")"
    echo "[deny] 从本地镜像克隆 advisory-db：$MIRROR -> $DB_CACHE"
    git clone --quiet "$MIRROR" "$DB_CACHE"
  else
    # 缓存已存在：把 origin 指向本地镜像并快进同步（不访问网络）
    git -C "$DB_CACHE" remote set-url origin "$MIRROR" 2>/dev/null || true
    timeout 15 git -C "$DB_CACHE" pull --ff-only --quiet >/dev/null 2>&1 || true
  fi
  exec cargo deny --offline check "$@"
else
  exec cargo deny check "$@"
fi
