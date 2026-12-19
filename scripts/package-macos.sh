#!/usr/bin/env bash
# 生成 macOS 分发包（.app 打包为 zip，另附 dmg；依赖 Xcode Command Line Tools 与 Rust / Node）。
# 用法：在仓库根目录执行 scripts/package-macos.sh
# 说明：默认构建当前架构；如需 universal 二进制请先 `rustup target add x86_64-apple-darwin aarch64-apple-darwin`
#       并设置 TAURI_TARGET=universal-apple-darwin。
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' apps/desktop/src-tauri/tauri.conf.json | head -n1)"
ARCH="$(uname -m)"
OUT_DIR="dist-portable"
TARGET_ARGS=()
if [[ -n "${TAURI_TARGET:-}" ]]; then
  TARGET_ARGS=(--target "$TAURI_TARGET")
fi

(cd apps/desktop && npm ci --no-audit --no-fund && npm run tauri build -- --bundles app,dmg "${TARGET_ARGS[@]}")

BUNDLE_DIR="target/release/bundle"
if [[ -n "${TAURI_TARGET:-}" ]]; then
  BUNDLE_DIR="target/${TAURI_TARGET}/release/bundle"
fi
APP_PATH="$(find "$BUNDLE_DIR/macos" -maxdepth 1 -name '*.app' -print -quit 2>/dev/null || true)"
if [[ -z "$APP_PATH" ]]; then
  echo "未找到 .app 产物（$BUNDLE_DIR/macos），请确认 tauri build 成功" >&2
  exit 1
fi

STAGE="$OUT_DIR/FerroSSH-${VERSION}-macos-${ARCH}"
rm -rf "$STAGE"
mkdir -p "$STAGE"
ditto -c -k --keepParent "$APP_PATH" "$STAGE/$(basename "$APP_PATH").zip"
if [[ -d "$BUNDLE_DIR/dmg" ]]; then
  cp "$BUNDLE_DIR/dmg/"*.dmg "$STAGE/" 2>/dev/null || true
fi

cat > "$STAGE/README.txt" <<'README'
FerroSSH macOS 发行包
=====================

使用方式：解压 FerroSSH.app.zip 后把 FerroSSH.app 拖到「应用程序」；或直接打开 dmg。

首次打开：
  - 若提示“无法验证开发者”（未签名 / 未公证的本地构建），在「系统设置 → 隐私与安全性」中允许，
    或执行：xattr -dr com.apple.quarantine /Applications/FerroSSH.app

数据位置（配置目录）：
  ~/.ferrossh/settings.json      用户设置（JSONC）
  ~/.ferrossh/keybindings.json   自定义快捷键
  ~/.ferrossh/snippets.json      快捷片段
  ~/.ferrossh/tasks.json         登录后自动执行的任务
  ~/.ferrossh/themes/*.json      自定义主题
  ~/.ferrossh/workspaces/*.json  工作区
  ~/.ferrossh/state.json         界面状态
  ~/.ferrossh/known_hosts        已信任主机指纹（只读参考 ~/.ssh/known_hosts）
  ~/.ferrossh/sessions.json      保存的会话（不含密码 / 私钥口令）
  密码与私钥口令保存在 macOS 钥匙串（服务名 FerroSSH）

便携模式：在可执行文件旁创建 ferrossh-data 文件夹，或设置环境变量 FERROSSH_HOME 指定配置目录。
README

(cd "$STAGE" && shasum -a 256 ./* > SHA256SUMS)
echo "[ok] $STAGE"
ls -la "$STAGE"
