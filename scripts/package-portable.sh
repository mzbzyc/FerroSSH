#!/usr/bin/env bash
# 生成 Windows 便携版 zip（无需安装，解压后双击 exe 即可；依赖系统自带的 WebView2 Runtime）。
# 用法：先在 apps/desktop 下执行 `npm run tauri build -- --no-bundle`（或完整 `npm run tauri build`），
# 再运行本脚本。
set -euo pipefail
cd "$(dirname "$0")/.."

EXE="target/release/ferrossh-desktop.exe"
if [[ ! -f "$EXE" ]]; then
  echo "未找到 $EXE，请先执行: (cd apps/desktop && npm run tauri build -- --no-bundle)" >&2
  exit 1
fi

VERSION="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' apps/desktop/src-tauri/tauri.conf.json | head -n1)"
OUT_DIR="dist-portable"
STAGE="$OUT_DIR/FerroSSH-${VERSION}-windows-x64"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp "$EXE" "$STAGE/ferrossh-desktop.exe"
cat > "$STAGE/README.txt" <<'EOF'
FerroSSH 便携版（Windows x64）
=============================

使用方式：解压后直接双击 ferrossh-desktop.exe，无需安装。
运行依赖：Microsoft Edge WebView2 Runtime（Windows 11 自带；Windows 10 若缺失请安装
https://developer.microsoft.com/microsoft-edge/webview2/ ）。

数据位置（配置目录）：
  %USERPROFILE%\.ferrossh\settings.json     用户设置（JSONC，支持注释与尾逗号）
  %USERPROFILE%\.ferrossh\settings.schema.json  JSON Schema（VS Code 补全 / 校验）
  %USERPROFILE%\.ferrossh\keybindings.json  自定义快捷键
  %USERPROFILE%\.ferrossh\snippets.json     快捷片段
  %USERPROFILE%\.ferrossh\tasks.json        登录后自动执行的任务
  %USERPROFILE%\.ferrossh\themes\*.json    自定义主题（附带示例 nord.json）
  %USERPROFILE%\.ferrossh\workspaces\*.json 工作区（保存的标签页集合）
  %USERPROFILE%\.ferrossh\state.json        界面状态（上次标签 / 排序 / 收藏 / 最近命令）
  %USERPROFILE%\.ferrossh\known_hosts       首次连接确认过的主机指纹
  %USERPROFILE%\.ferrossh\sessions.json     保存的会话（不含密码 / 私钥口令）
  密码保存在 Windows 凭据管理器（服务名 FerroSSH）

便携模式：
  在 exe 同目录新建 ferrossh-data 文件夹，程序会改用该文件夹存放上述全部配置；
  也可以用环境变量 FERROSSH_HOME 指定任意配置目录。

常用启动参数：
  ferrossh-desktop.exe [user@]host[:port]     启动后预填连接弹窗
  ferrossh-desktop.exe --workspace <名称>     启动后直接打开已保存的工作区
EOF
ZIP="$OUT_DIR/FerroSSH-${VERSION}-windows-x64-portable.zip"
rm -f "$ZIP"
if command -v zip >/dev/null 2>&1; then
  (cd "$OUT_DIR" && zip -qr "$(basename "$ZIP")" "$(basename "$STAGE")")
else
  powershell.exe -NoProfile -Command "Compress-Archive -Path '$(cygpath -w "$STAGE")' -DestinationPath '$(cygpath -w "$ZIP")' -Force"
fi
echo "[ok] $ZIP"
