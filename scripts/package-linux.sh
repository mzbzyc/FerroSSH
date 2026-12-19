#!/usr/bin/env bash
# 生成 Linux 分发包（deb / AppImage / rpm，按当前系统可构建的类型自动产出）。
# 依赖：Rust、Node、webkit2gtk-4.1、libdbus-1-dev 等 Tauri Linux 构建依赖（见 .github/workflows/ci.yml）。
# 用法：在仓库根目录执行 scripts/package-linux.sh
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' apps/desktop/src-tauri/tauri.conf.json | head -n1)"
ARCH="$(uname -m)"
OUT_DIR="dist-portable"

(cd apps/desktop && npm ci --no-audit --no-fund && npm run tauri build -- --bundles deb,appimage,rpm)

BUNDLE_DIR="target/release/bundle"
STAGE="$OUT_DIR/FerroSSH-${VERSION}-linux-${ARCH}"
rm -rf "$STAGE"
mkdir -p "$STAGE"

shopt -s nullglob
copied=0
for dir in deb appimage rpm; do
  for file in "$BUNDLE_DIR/$dir"/*; do
    [[ -f "$file" ]] || continue
    cp "$file" "$STAGE/"
    copied=$((copied + 1))
  done
done
shopt -u nullglob
if [[ "$copied" -eq 0 ]]; then
  echo "未找到 Linux 安装包产物（$BUNDLE_DIR/{deb,appimage,rpm}）" >&2
  exit 1
fi

cat > "$STAGE/README.txt" <<'README'
FerroSSH Linux 发行包
=====================

安装：
  deb：    sudo apt install ./FerroSSH_*.deb
  rpm：    sudo rpm -i FerroSSH-*.rpm   （或 sudo dnf install ./FerroSSH-*.rpm）
  AppImage：chmod +x FerroSSH_*.AppImage && ./FerroSSH_*.AppImage

运行依赖（Debian / Ubuntu）：
  libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 libsecret-1-0
  （密码保存在系统钥匙串，通过 Secret Service 实现；无桌面密钥环时需安装 gnome-keyring 或 kwallet）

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
  配置目录与文件权限已收紧为 0700 / 0600。

便携模式：在可执行文件同目录创建 ferrossh-data 文件夹，或设置环境变量 FERROSSH_HOME。
README

(cd "$STAGE" && sha256sum ./* > SHA256SUMS)
echo "[ok] $STAGE"
ls -la "$STAGE"
