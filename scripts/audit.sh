#!/usr/bin/env bash
# 本地执行 cargo audit。
#
# CI 上由 .github/workflows/ci.yml 的 audit job 直接跑 `cargo audit`；
# 本机访问 GitHub 受限时，这里改用 gitcode 上的 advisory-db 镜像，
# 克隆到 D 盘（不占 C 盘），并跳过 git fetch。
#
# 用法：bash scripts/audit.sh [额外的 cargo audit 参数]
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/dev-env.sh

DB="${RUSTSEC_DB:-D:/rust/advisory-db}"
if [ ! -d "$DB" ]; then
  echo "[audit] cloning advisory-db mirror -> $DB"
  git clone --depth 1 https://gitcode.com/gh_mirrors/ad/advisory-db.git "$DB"
else
  git -C "$DB" pull --ff-only >/dev/null 2>&1 || true
fi

cargo audit --db "$DB" --no-fetch --stale "$@"
