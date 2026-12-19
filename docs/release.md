# 发布、签名与自动更新

本文档说明 FerroSSH 桌面端的版本发布流程：版本号、Tauri updater 密钥与清单、Windows Authenticode / macOS 签名与公证、CI 密钥配置以及各平台打包脚本。

## 1. 版本号

版本号在以下位置保持一致（当前 `0.1.0`）：

- `Cargo.toml` 的 `[workspace.package] version`
- `apps/desktop/package.json` 的 `version`（仅用于 npm 元数据）
- `apps/desktop/src-tauri/tauri.conf.json` 的 `version`（安装包与 updater 比较使用该值）

发布新版本时把三处改为同一语义化版本（例如 `0.2.0`），提交后打 tag：

```bash
git tag v0.2.0
git push origin v0.2.0
```

推送 tag 会触发 `.github/workflows/release.yml`，在 Windows / Linux / macOS 三个平台构建并创建 **草稿 Release**（确认产物无误后手动 Publish）。

## 2. Tauri updater

### 2.1 当前配置

`apps/desktop/src-tauri/tauri.conf.json`：

```json
"plugins": {
  "updater": {
    "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6...",
    "endpoints": [
      "https://github.com/mzbzyc/FerroSSH/releases/latest/download/latest.json"
    ]
  }
}
```

- **注意**：仓库里的 `pubkey` 是随项目生成的占位公钥，对应的私钥没有提交。正式发布前请按 2.2 重新生成密钥对，并把新公钥替换到 `tauri.conf.json`；否则客户端无法验证你签名的更新包。
- 端点指向 GitHub Releases 最新版本的 `latest.json`，由 `release.yml` 在配置了 `TAURI_SIGNING_PRIVATE_KEY` 时通过 `tauri-action` 的 `includeUpdaterJson` 自动生成并上传。
- 前端能力：`capabilities/default.json` 已授予 `updater:default` 与 `process:default`；`src/updater.ts` 封装 `check()` / `downloadAndInstall()` / `relaunch()`。
- 界面入口：启动 4 秒后静默检查一次（仅在发现新版本时发通知）；「设置 → 配置 → 软件更新」提供手动检查、下载并安装与重启。
- CSP 无需为更新放行：更新请求与下载由 Rust 侧完成，不经过 WebView。

### 2.2 生成 updater 密钥对

```bash
cd apps/desktop
npx tauri signer generate -w ~/.tauri/ferrossh-updater.key
```

命令会输出公钥（`*.key.pub` 内容）与私钥文件：

- 公钥 → 替换 `tauri.conf.json` 的 `plugins.updater.pubkey`
- 私钥 → 保存为 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`（可直接填文件内容或路径，CI 建议填文件内容）
- 密钥密码（如设置）→ GitHub Secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`

> 私钥丢失后无法再为已发布客户端签发可验证的更新，请离线备份。

### 2.3 本地构建 updater 产物

`bundle.createUpdaterArtifacts` 默认未开启，本地未配置签名密钥时 `npm run tauri build` 不会生成更新包；需要本地验证时：

```bash
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/ferrossh-updater.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="..."
cd apps/desktop
npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":true}}'
```

产物会附带 `.sig` 签名文件（NSIS / MSI / App / AppImage / deb 等，按平台生成）。`latest.json` 的 `platforms` 字段需包含 `windows-x86_64`、`darwin-aarch64`、`darwin-x86_64`、`linux-x86_64` 等键，由 `tauri-action` 汇总各平台产物生成。

### 2.4 更新包签名校验流程

1. 客户端读取 `latest.json`，比较 `version` 与当前版本（`tauri.conf.json` 的 `version`）；
2. 有新版本时下载对应平台安装包，用内置公钥验证 `.sig`（minisign）；
3. 校验通过后安装（Windows 运行 NSIS 安装包，macOS 替换 `.app`，Linux 替换 AppImage / 安装 deb）；
4. 安装完成后 `relaunch()` 重启应用。

## 3. 代码签名

### 3.1 Windows Authenticode

1. 准备代码签名证书（`.pfx`，含私钥），转成 base64：

   ```bash
   base64 -w0 cert.pfx > cert.pfx.b64
   ```

2. 在 GitHub 仓库 Settings → Secrets and variables → Actions 添加：
   - `WINDOWS_CERTIFICATE`：`cert.pfx.b64` 的内容
   - `WINDOWS_CERTIFICATE_PASSWORD`：pfx 密码

3. `release.yml` 的 PowerShell 步骤会把 pfx 导入 `Cert:\CurrentUser\My`，把证书指纹写入 `WINDOWS_CERT_THUMBPRINT`，随后生成 `apps/desktop/src-tauri/release.conf.json` overlay：

   ```json
   {
     "bundle": {
       "windows": {
         "certificateThumbprint": "<THUMBPRINT>",
         "digestAlgorithm": "sha256",
         "timestampUrl": "http://timestamp.digicert.com"
       }
     }
   }
   ```

   并让 `tauri build` 通过 `--config src-tauri/release.conf.json` 合并该配置（base 配置不写死证书，未配置 Secret 时自动退回未签名构建）。

4. 使用 EV 证书 / HSM 时，可改用 Tauri 的 `bundle.windows.signCommand` 指向自定义签名工具（如 Azure Trusted Signing / signtool），在 `release.conf.json` 中配置。

### 3.2 macOS 签名与公证

`tauri-action` 直接读取以下环境变量（在 `release.yml` 中已从 Secrets 注入）：

| Secret | 说明 |
| --- | --- |
| `APPLE_CERTIFICATE` | Developer ID Application 证书 `.p12` 的 base64 |
| `APPLE_CERTIFICATE_PASSWORD` | p12 密码 |
| `APPLE_SIGNING_IDENTITY` | 证书 Common Name，如 `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | Apple ID 邮箱（公证） |
| `APPLE_PASSWORD` | App 专用密码（公证） |
| `APPLE_TEAM_ID` | 团队 ID |

未配置时产物为未签名 / 未公证的 `.app` 与 `.dmg`，用户首次打开需在「系统设置 → 隐私与安全性」放行或执行 `xattr -dr com.apple.quarantine`。

### 3.3 Linux

Linux 包（deb / rpm / AppImage）无需代码签名；请通过发布页提供 `SHA256SUMS` 便于校验（`scripts/package-linux.sh` 会自动生成）。

## 4. GitHub Secrets 清单

| Secret | 必需 | 用途 |
| --- | --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | 启用自动更新时必需 | updater 签名私钥 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 密钥有密码时 | updater 私钥密码 |
| `WINDOWS_CERTIFICATE` | 可选 | Windows 代码签名 pfx（base64） |
| `WINDOWS_CERTIFICATE_PASSWORD` | 可选 | Windows 证书密码 |
| `APPLE_CERTIFICATE` | 可选 | macOS 签名证书（base64 p12） |
| `APPLE_CERTIFICATE_PASSWORD` | 可选 | macOS 证书密码 |
| `APPLE_SIGNING_IDENTITY` | 可选 | macOS 签名身份 |
| `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | 可选 | macOS 公证 |

`GITHUB_TOKEN` 由 Actions 自动提供，用于创建 Release 与上传产物。

## 5. 工作流

- **CI**（`.github/workflows/ci.yml`）
  - `rust`：ubuntu / windows 上 fmt、clippy、`ssh-core` 测试、CLI 检查、桌面端 `cargo check`；
  - `frontend`：`npm test` + `npm run build`；
  - `audit` / `deny`：`cargo audit` 与 `cargo deny check`；
  - `bundle`（U30）：ubuntu `--bundles deb`、macOS `--bundles app`、windows `--bundles nsis` 打包冒烟，并上传 7 天 artifact。
- **Release**（`.github/workflows/release.yml`）：tag `v*` 触发；三平台构建 + 创建草稿 Release；配置 updater 密钥时附带 `latest.json`。
- **本地打包脚本**
  - Windows：`scripts/package-portable.sh`（便携 zip，需先 `npm run tauri build`）；
  - macOS：`scripts/package-macos.sh`（`.app` zip + `.dmg` + `SHA256SUMS`，可设 `TAURI_TARGET=universal-apple-darwin`）；
  - Linux：`scripts/package-linux.sh`（deb / AppImage / rpm + `SHA256SUMS`）。
  - 本机 Windows 完整打包：`cd apps/desktop && npm run tauri build`（需在未设置代理或代理可用的环境中执行，NSIS 首次会下载工具链）。

## 6. 发布前检查清单

- [ ] 三处版本号一致并已提交
- [ ] `tauri.conf.json` 的 `plugins.updater.pubkey` 为正式公钥
- [ ] `plugins.updater.endpoints` 指向实际 Release 地址
- [ ] GitHub Secrets 已配置（至少 updater 密钥；正式发行建议 Windows / macOS 签名齐全）
- [ ] CI 全绿（含 `bundle` 冒烟）
- [ ] 推送 `v*` tag，检查草稿 Release 中的安装包与 `latest.json`
- [ ] 在旧版本客户端验证「检查更新 → 下载并安装 → 自动重启」
