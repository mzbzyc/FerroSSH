#!/usr/bin/env bash
# 用法（Git Bash）：source scripts/dev-env.sh
#
# 本机 Rust 工具链与 MinGW 都安装在 D 盘（不占用 C 盘）：
#   D:\rust\rustup       RUSTUP_HOME
#   D:\rust\cargo        CARGO_HOME（crates 缓存 + rsproxy 镜像配置）
#   D:\tools\mingw64     MinGW-w64 gcc（gnu 工具链的 C 编译器 / 链接器）

export RUSTUP_HOME="D:\\rust\\rustup"
export CARGO_HOME="D:\\rust\\cargo"
export PATH="/d/rust/cargo/bin:/d/tools/mingw64/bin:$PATH"
