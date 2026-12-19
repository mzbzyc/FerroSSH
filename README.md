# FerroSSH

**简体中文** | [English](README.en.md)

> 下载安装包与便携版：[GitHub Releases](https://github.com/mzbzyc/FerroSSH/releases)

用 Rust 写的 SSH 客户端（M0–M11：核心能力 + 认证增强 + 保存会话与 MobaXterm 导入 + 单实例 / 会话编辑导出 / 重启恢复 / SFTP 文件管理 + 终端目录跟随 / SFTP 双击交互 + 主题设置 / SFTP 效率增强 / 侧栏分组拖拽与颜色标签 / 双击直连 / 命令行参数 + 文件化配置 / 命令面板与快捷键 / 标签页与终端增强 / 主题、工作区与登录任务 / 通知中心 / 侧栏可拖动分隔线 + 安装包 / 便携版）。

> 项目原名 `rustssh`，现已更名为 **FerroSSH**：桌面端可执行文件为 `ferrossh-desktop.exe`，CLI 为 `ferrossh-cli`，配置目录为 `~/.ferrossh`（环境变量 `FERROSSH_HOME`，便携目录 `ferrossh-data`），钥匙串服务名为 `FerroSSH`。按「不迁移旧数据」策略，旧版 `~/.rustssh` 与旧钥匙串条目不会被读取（可自行删除）。包含：

- `crates/ssh-core`：SSH 能力层（`russh` 0.66 + `russh-sftp` 4.0），含 `~/.ssh/config` 解析、连接认证（密码 / 私钥 / 加密私钥口令 / ssh-agent）、交互式 Shell（CLI 流式 + GUI 读写分离两套接口）、SFTP 列目录 / 分块流式上传下载（带进度回调）/ 新建目录 / 重命名 / 删除（文件或空目录）/ 递归删除（返回条目数）/ 权限与修改时间元数据、远端 shell cwd 监视器（Linux `/proc` / macOS `lsof`）、TOFU 主机密钥校验（`known_hosts`）、系统钥匙串凭据存储、端口转发（本地 `-L` / 远程 `-R` / 动态 SOCKS5 `-D`）、`ProxyJump` 多跳跳板机、保存的会话配置（`~/.ferrossh/sessions.json`，只存认证引用不存明文密码）、MobaXterm 会话导入与导出（ssh config / MobaXterm，均不含密码）
- `crates/ssh-cli`：验证 `ssh-core` 的命令行 demo（含 `sessions` 子命令管理 / 导入 / 导出保存的会话）
- `apps/desktop`：Tauri 2 + React + TypeScript + xterm.js 桌面端（单实例 + 命令行 `[user@]host[:port]` / `ssh://` 打开、侧栏「我的会话」分组树 / 折叠 / 拖拽排序 / 颜色标签 / 双击直连 + `~/.ssh/config` 主机、导入 / 导出会话、会话编辑、重启恢复上次标签、连接弹窗、主机密钥确认弹窗、多标签终端、分屏、终端内搜索、广播输入、快捷片段、端口转发、SFTP 面板（双栏本地/远端、右键菜单、多选批量递归删除、面包屑、收藏、权限/时间列、隐藏文件、直接下载目录、跟随暂停/恢复、在终端 cd 到这里）、主题设置（深色/浅色/跟随系统 + 终端配色））
- `.github/workflows/ci.yml`：CI（fmt / clippy / test / 前端构建 / `cargo audit` / `cargo deny`）
- `deny.toml`：`cargo-deny` 依赖策略（许可证白名单、来源限制、重复版本、安全公告）
- `docs/mvp-plan.md`：MVP 模块拆解、依赖清单、Tauri IPC 设计、里程碑、测试矩阵
- `docs/dev-review.md`：开发评审与优化建议（代码问题 D1–D14、界面/交互建议 U1–U31、功能路线与排期）
- `README.en.md`：英文版 README（与中文版同步维护）

## 快速开始

### 0. 本机工具链（已安装在 D 盘，不占 C 盘）

| 项 | 路径 / 版本 |
|---|---|
| Rust | `rustc 1.100.1` / `cargo 1.100.1`，target `x86_64-pc-windows-gnu` |
| `RUSTUP_HOME` | `D:\rust\rustup` |
| `CARGO_HOME` | `D:\rust\cargo`（`config.toml` 已配置 `rsproxy.cn` 稀疏索引镜像） |
| C 编译器 | `D:\tools\mingw64\bin\gcc.exe`（MinGW-w64 UCRT 16.2.0，给 `ring` 等 C 依赖用） |

Git Bash 里执行一次 `source scripts/dev-env.sh`（或 PowerShell 里设置同名环境变量）即可：

```powershell
$env:RUSTUP_HOME = "D:\rust\rustup"; $env:CARGO_HOME = "D:\rust\cargo"
$env:Path = "D:\rust\cargo\bin;D:\tools\mingw64\bin;" + $env:Path
```

> `russh` 已从默认的 `aws-lc-rs` 切换到 `ring` 加密后端，所以只需要 gcc，不需要 cmake / NASM / MSVC。
>
> Linux 构建还需安装 `pkg-config` 与 `libdbus-1-dev`（`keyring` 的 secret-service 后端依赖）。

### 1. CLI（需要 Rust 1.89+）

```bash
git clone https://github.com/mzbzyc/FerroSSH.git
cd FerroSSH

cargo test                # ssh-core：46 条单测（config / known_hosts / jump / profiles / secrets / import / export / sftp / appconfig）+ 9 条端到端集成测试

cargo run -p ssh-cli -- list
cargo run -p ssh-cli -- exec <alias-or-host> -- "uname -a"
cargo run -p ssh-cli -- ls <alias-or-host> /var/log
cargo run -p ssh-cli -- get <alias-or-host> /var/log/syslog ./syslog   # SFTP 下载（分块流式 + 进度）
cargo run -p ssh-cli -- put <alias-or-host> ./app.tar.gz /tmp/app.tar.gz  # SFTP 上传
cargo run -p ssh-cli -- shell <alias-or-host>

# 端口转发：-L 本地 / -R 远程 / -D 动态 SOCKS5，可同时指定多条，Ctrl+C 结束
cargo run -p ssh-cli -- forward <alias-or-host> -L 8080:127.0.0.1:80 -D 1080
cargo run -p ssh-cli -- forward <alias-or-host> -R 127.0.0.1:9000:127.0.0.1:22

# 跳板机：--jump 覆盖 ssh config 的 ProxyJump，多跳用逗号分隔，也可直接写 ssh config 别名
cargo run -p ssh-cli -- --jump bastion exec <alias-or-host> -- "uname -a"

# 认证增强：加密私钥口令 / ssh-agent
# 为避免明文凭据出现在进程列表与 shell 历史中，--password / --passphrase 默认禁用；请改用环境变量或交互输入
FERROSSH_PASSPHRASE='***' cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519 exec <alias-or-host> -- "id"
FERROSSH_PASSWORD='***' cargo run -p ssh-cli -- exec <alias-or-host> -- "id"
cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519_encrypted shell <alias-or-host>   # 不传口令时交互式询问（不回显，最多 3 次）
cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519 --passphrase '***' --insecure exec <alias-or-host> -- "id"  # 确需命令行传参时加 --insecure
cargo run -p ssh-cli -- --agent exec <alias-or-host> -- "uname -a"              # 自动探测 SSH_AUTH_SOCK / OpenSSH 管道 / Pageant
cargo run -p ssh-cli -- --agent-sock '\\.\pipe\openssh-ssh-agent' exec <alias-or-host> -- "id"

# 首次连接会提示指纹，输入 y 后写入 ~/.ferrossh/known_hosts
cargo run -p ssh-cli -- --save-password shell <alias-or-host>   # 密码存入系统钥匙串

# 会话管理（~/.ferrossh/sessions.json；--sessions-file 可指定其他路径）
cargo run -p ssh-cli -- sessions import-mobaxterm D:/path/to/MobaXterm.ini
cargo run -p ssh-cli -- sessions list
cargo run -p ssh-cli -- sessions delete <id>
cargo run -p ssh-cli -- sessions export --format ssh-config --output ./ssh_config   # 导出 ssh config（不含密码）
cargo run -p ssh-cli -- sessions export --format mobaxterm --output ./MobaXterm.ini # 导出 MobaXterm 书签格式
```

通用参数（子命令前后均可）：`--user`、`--port` / `-p`、`--identity` / `-i`、`--password` / `--passphrase`（默认禁用，需配合 `--insecure`；推荐改用环境变量 `FERROSSH_PASSWORD` / `FERROSSH_PASSPHRASE`、交互式或管道输入）、`--agent`、`--agent-sock`、`--save-password`、`--insecure`（跳过主机密钥校验，仅测试；同时允许命令行明文凭据）、`--config`、`--jump`、`--sessions-file`。

> Git Bash 下给原生 exe 传远端绝对路径（如 `/etc`）会被 MSYS 自动改写成 Windows 路径，需加 `MSYS_NO_PATHCONV=1`，本地路径则写成 `D:/temp/x.bin` 这种 Windows 形式。

认证顺序：`--agent` / `--agent-sock` > `--identity` 私钥 > ssh config 中第一个存在的 `IdentityFile` > `--password` > 钥匙串已保存密码 > 交互式输入。

安全提示：`--password` / `--passphrase` 会出现在进程命令行里，因此默认禁用；请使用环境变量 `FERROSSH_PASSWORD` / `FERROSSH_PASSPHRASE`、交互式输入或管道输入，确需命令行传参请同时加 `--insecure`。密码与私钥口令在终端上都以 `*` 回显（raw mode 不可用时退化为明文读取）。

### 2. 桌面端（需要 Rust + Node 20+，Windows 需 WebView2）

```bash
cd FerroSSH/apps/desktop
npm install
npm run tauri dev        # 开发模式（自动起 Vite 1420 端口 + 编译 Rust 壳）
npm run tauri build      # 打安装包（Windows：NSIS .exe 安装包 + MSI）

# 只编译 release 可执行文件（不打包安装程序），并生成便携版 zip
npm run tauri build -- --no-bundle
(cd ../.. && bash scripts/package-portable.sh)   # 产出 dist-portable/FerroSSH-<version>-windows-x64-portable.zip

# macOS / Linux 发行包（deb / AppImage / rpm / .app zip / .dmg + SHA256SUMS）
bash scripts/package-macos.sh
bash scripts/package-linux.sh
```

> 前端单独校验：`npm run build`（`tsc` 类型检查 + `vite build`）。重新生成图标：`node scripts/gen-icons.mjs`。
>
> 排障：`devUrl` 与 Vite 都固定用 `127.0.0.1:1420`；如果是在受限终端 / 沙箱 Job 里启动出现白窗（WebView2 渲染进程崩溃），加环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--no-sandbox` 即可，正常双击运行不需要。

## 功能说明

### 主机密钥校验（TOFU）

1. `ssh_connect` 默认用 `HostKeyPolicy::Strict`：russh 握手时记录服务器公钥的 SHA256 指纹，**在发送任何认证信息之前**与 `~/.ferrossh/known_hosts` 比对；
2. 未知主机 → 返回 `ConnectError::HostKeyUnknown { host, port, fingerprint }`，前端弹出 `HostKeyDialog` 展示指纹；
3. 用户点击「信任并继续」→ 带 `trustHostKey: true` 重试，后端用 `HostKeyPolicy::TrustAndRecord` 追加记录并继续认证；
4. 指纹与记录不一致 → 返回 `ConnectError::HostKeyMismatch { expected, actual }`，直接阻断并提示，不发送密码；
5. CLI 行为一致：首次连接在终端里询问 `[y/N]`。

FerroSSH 自己的记录文件（每行一条）：`<host>:<port> SHA256:<base64>`，路径 `~/.ferrossh/known_hosts`（Unix 下目录 0700、文件 0600）。校验时会**只读**参考系统 `~/.ssh/known_hosts`：支持 `host` / `[host]:port`、逗号分隔主机列表、`|1|` 哈希主机名（HMAC-SHA1）、`*` / `?` 通配；`@revoked` 命中直接拒绝，`@cert-authority` 行忽略；写入始终只写自有文件，不改动系统文件。

### 凭据存储

- 桌面端连接弹窗勾选「保存密码到系统钥匙串」，认证成功后写入系统凭据库（Windows Credential Manager / macOS Keychain / Linux Secret Service），条目为 `(service="FerroSSH", account="user@host:port#<profileId>")`（同一主机不同会话可保存不同密码；无 profile 的手动连接回退旧键 `user@host:port`）；
- 密码留空时自动尝试读取钥匙串中的已保存密码；
- 读出的密码用 `zeroize::Zeroizing<String>` 包裹，离开作用域自动清零；
- `ssh_forget_password(user, host, port, profileId?)` 可删除已保存的密码（带 profileId 时删除对应会话的条目）。

### 私钥口令与 ssh-agent

**加密私钥口令**
- `Auth::PrivateKey { path, passphrase }` 把口令透传给 `russh::keys::load_secret_key`（OpenSSH 新格式 / PKCS#8 / PKCS#5 加密私钥均可解密）；
- 错误细分：`SshError::PrivateKeyEncrypted { path }`（需要口令但没给）/ `SshError::PrivateKeyDecrypt { path, reason }`（口令错误）/ `SshError::Key`（其他，如文件不存在）；
- `ssh_core::private_key_needs_passphrase(path)` 在连接前探测是否需要口令，`ssh_core::unlock_private_key(path, passphrase)` 只在本地校验口令，不发任何网络包；
- 桌面端连接弹窗新增「私钥口令」密码框，后端把 `PrivateKeyEncrypted` / `PrivateKeyDecrypt` 映射成中文提示（「私钥 xxx 已加密，请在『私钥口令』中填写口令后重试」/「私钥口令错误或无法解密…」）；
- CLI 不传 `--passphrase` 且私钥已加密时，交互式询问口令（raw mode 下只回显 `*`），本地解锁失败可重试，最多 3 次。

**ssh-agent**
- `Auth::Agent { sock: Option<PathBuf> }`：`sock` 为 `None` 时自动探测——Unix 用 `SSH_AUTH_SOCK`；Windows 依次尝试 `SSH_AUTH_SOCK` 指定的命名管道 → OpenSSH 默认管道 `\\.\pipe\openssh-ssh-agent` → PuTTY Pageant；
- 认证流程：`request_identities()` 列出 agent 持有的身份 → 逐个 `authenticate_publickey_with`（证书身份走 `authenticate_certificate_with`）由 agent 签名；服务器拒绝或 agent 拒绝签名时继续尝试下一个身份，全部失败给出 `SshError::Agent` / `SshError::Auth`；
- 私钥始终留在 agent 进程内，本程序只拿到签名结果，不读取私钥文件；
- 桌面端连接弹窗勾选「使用 ssh-agent 认证」（优先于私钥与密码），勾选后可展开填写自定义 agent 套接字 / 命名管道，留空自动探测；CLI 用 `--agent` / `--agent-sock`；
- 注意：PuTTY Pageant 的流是惰性建立的，未运行 Pageant 时连接也会「成功」，直到第一次请求才以 EOF 失败——实现里把这种情况统一报告为「未找到可用的 ssh-agent」。

### SFTP 文件面板（桌面端）

- 标签栏右侧 `SFTP` 按钮打开 / 收起当前会话的文件面板；**单击选中（Ctrl 多选 / Shift 连选），双击目录进入，双击文件下载，双击 `..` 返回上级**；顶部为可点击的面包屑路径（`/` 开头逐级跳转）；
- 列表列：`DIR` / `FILE`、名称、权限（`rwxr-xr-x`）、修改时间（`MM-DD HH:mm`）、文件大小；隐藏文件（`.` 开头）默认不显示，可在设置中开启；
- 下载：双击文件，或点文件行右侧 `↓`。设置里可选「每次询问（另存为）」或「直接下载到目录」（目录留空使用系统下载目录），直接下载完成后底部提示保存路径；目录右键「下载目录」可递归下载整个目录（自动在下载目录下创建对应子目录，空目录也会创建，递归深度上限 16 层）；
- 上传：点「上传」多选本地文件，或直接把本地文件**拖入窗口**上传到当前目录；「上传文件夹」可选择本地文件夹（支持多选），递归创建远端对应目录并上传其中全部文件（空目录也会创建，递归深度上限 16 层以防符号链接成环）；双栏视图下也可在左侧本地列表双击文件或选中后点「上传」，选中的目录同样递归上传；
- 双栏视图（设置中开启）：左侧「本地文件」列本地目录（默认系统下载目录，可进入子目录 / 返回上级 / 刷新 / 上传），右侧远端文件；
- 右键菜单：目录「打开 / 在终端 cd 到此处 / 重命名 / 删除 / 复制路径 / 收藏目录」，文件「下载 / 重命名 / 删除 / 复制路径 / 复制文件名」，空白处「新建目录 / 上传文件到此处 / 刷新 / 在终端 cd 到此处 / 复制当前路径 / 收藏当前目录」；
- 多选与批量删除：工具栏出现「删除所选 (N)」，确认框列出选中项并统计递归删除的条目数（如「将递归删除共 4 项（1 个目录、3 个文件）」），删除目录会递归删除其中全部内容；空目录 / 单文件删除同样显示条目数提示；
- 收藏目录：路径栏右侧 `☆/★` 收藏 / 取消收藏当前目录，下拉框「收藏夹」快速跳转（存于 `state.json` 的 `sftpFavorites`）；
- 新建目录 / 重命名：名称校验拒绝空值、含 `/` 或 `.` / `..`；错误信息中文化（不存在 / 权限不足 / 服务端拒绝 / 不支持 / 连接断开 / 超时）；
- 跟随终端目录：顶部「跟随」按钮（默认开启，状态存于 `state.json` 的 `sftpFollow`）。开启时终端目录变化会自动切换 SFTP 目录，来源有三：
  1. 键入行解析 `cd`（绝对 / 相对路径、`..`、`~`、无参数回 home、`cd x && ...`）；
  2. shell 上报 OSC 7（`ESC ] 7 ; file://host/path`）；
  3. 后端 **shell cwd 监视器**：通过一次 `exec` 按 `SSH_CONNECTION` 找到同一连接下的登录 shell 进程，每 0.4s 轮询 `/proc/<pid>/cwd`（Linux）或 `lsof`（macOS），覆盖 `pushd` / 变量 / 通配 / Tab 补全等无法静态解析的情况；
- **手动导航自动暂停跟随**：在 SFTP 中双击目录、点面包屑或收藏夹时，若跟随开启且终端目录已知，跟随自动暂停，按钮变为「已暂停·恢复跟随」（琥珀色），点击即恢复并回到终端当前目录；关闭跟随后 SFTP 保持自己的浏览位置；
- **终端 cwd 指向已删除目录**（如 `rmdir $(pwd)`）时，SFTP 加载失败会自动回退到上级目录并提示「目录不存在（可能已被删除），已回退到上级目录」；
- **双向同步**：路径栏下方「cd 到这里」把 `cd '<当前目录>'` 发送到终端并聚焦终端，终端目录监视器随后上报新 cwd，跟随自动恢复；
- 进度：底部进度条显示 上传/下载 文件名与百分比（后端每 512KB 推送一次 `sftp://progress`）；传输为 64KB 分块流式读写，SFTP 通道懒加载并缓存，复用当前 SSH 连接。
- 传输中心与同名冲突：所有上传 / 下载（含拖拽、双栏上传、双击下载、整目录递归传输）统一进入 SFTP 底部串行队列，逐任务显示进度与状态，支持取消运行中任务（在下一个 64KB 分块边界结束为「已取消」，可重试）、单条重试 / 移出排队 / 重试失败 / 清除已完成，状态栏同步显示「传输中 N」；设置 → SFTP 可选同名文件处理策略「每次询问 / 覆盖 / 跳过 / 重命名」，询问时弹窗列出冲突文件可一键选择（覆盖 / 跳过同名 / 自动重命名 / 取消），重命名自动生成 `name (1).ext`（保留扩展名并避开已有名称）；设置 → SFTP 还可配置「传输限速」（KB/s，0 表示不限速，按分块累计字节数控制平均速率）。

### 效率功能（M4）

**终端内搜索**
- 终端聚焦时按 `Ctrl+Shift+F` 打开搜索条；输入即时高亮并定位（`SearchAddon`）；
- `Enter` 下一个、`Shift+Enter` 上一个、`Esc` 关闭并回到终端，`Aa` 切换区分大小写。

**分屏**
- 标签栏 `分屏` 按钮选择另一个已打开的会话，两个终端左右并排显示，各自带标题条；
- 点击任一面板（或点击对应标签）即可切换焦点，焦点面板标题条高亮；关闭聚焦面板时另一半自动升为主面板；`取消分屏` 恢复单面板。

**广播输入**
- 标签栏 `广播` 开关：开启后当前终端的键盘输入会同时写入**所有已连接的会话**（状态栏显示 `广播输入：N 个会话`）；
- 适合同时给多台机器敲同一条命令；快捷片段同样遵循广播开关。

**快捷片段**
- 标签栏 `片段` 打开片段面板：点击即把命令发送到当前会话（广播开启时同时发给所有目标）；
- 内置「磁盘使用 / 内存与负载 / 监听端口」示例，可新增（名称、命令、是否追加回车）与删除，存于 `snippets.json`。

**端口转发**
- 标签栏 `转发` 打开管理弹窗，支持三种转发（复用当前 SSH 会话，无需额外连接）：
  - `-L` 本地转发：本机监听 `bind_host:bind_port`，经 SSH 隧道转到远端可达的 `target_host:target_port`；
  - `-R` 远程转发：请求服务端监听 `bind_host:bind_port`，进来的连接经隧道转到本机可达的 `target_host:target_port`；
  - `-D` 动态转发：本机监听 SOCKS5 代理（无认证、仅 CONNECT，域名交给远端解析），如 `socks5://127.0.0.1:1080`；
- 监听端口填 `0` 由系统 / 服务端自动分配，列表展示实际端口；可随时停止并释放端口；
- 会话断开或标签关闭时，后端自动停止该会话名下的全部转发。

**跳板机（ProxyJump）**
- 连接弹窗新增「跳板机 ProxyJump」字段：支持 `[user@]host[:port]`、多跳逗号分隔、`~/.ssh/config` 别名（侧栏选中主机时自动预填 config 里的 `ProxyJump`）；
- 实现上逐跳通过上一跳的 `direct-tcpip` 通道建立下一跳 SSH 连接（`russh::client::connect_stream`），跳板机同样走 known_hosts 校验（未知指纹会弹出确认框，提示的是跳板机的 `host:port`）；
- 跳板机凭据：优先使用 ssh config 中该跳板机的 `IdentityFile`（若该私钥已加密，则改走 ssh-agent 自动探测——跳板机没有交互输入口令的入口），否则使用系统钥匙串里保存的密码（先单独连接跳板机一次并勾选保存密码）；CLI 同样支持 `--jump` 与 ssh config 的 `ProxyJump` 自动生效。

### 保存的会话与 MobaXterm 导入（M5）

**会话模型（`crates/ssh-core/src/profiles.rs`）**
- `SessionProfile { id, name, host, port, user, auth, group, colorTag, jump, source, passwordRequired, createdAt, lastUsedAt }`；
- `AuthRef` 只有三种取值：`Keychain { entry }`（密码在系统钥匙串）、`PrivateKey { path }`（口令不落盘）、`Agent`——**类型里没有密码字段**，从源头保证不会把明文密码写进配置文件；
- 存储于 `~/.ferrossh/sessions.json`（`{ "version": 1, "profiles": [...] }`），写入采用「临时文件 + rename」原子替换；文件损坏时报错而不是静默覆盖；
- 新建 / 更新（`upsert`）会自动补齐 id、`createdAt`、空名称回退 `user@host`、空钥匙串条目名回退 `user@host:port`；按 id 更新时保留原有 `createdAt` 与 `lastUsedAt`；
- 最近使用时间：连接成功后由 `ssh_connect` 的 `profileId` 更新 `lastUsedAt`；若本次把密码存入钥匙串，同时清除 `passwordRequired`。

**MobaXterm 导入（`crates/ssh-core/src/import/mobaxterm.rs`）**
- 解析 `MobaXterm.ini` 中 `[Bookmarks]`、`[Bookmarks_1]`、`[Bookmarks_2]`… 段：`SessionName`、`Host`、`Port`、`UserName`、`SubRep`（`\` 转为分组路径，如 `prod/web`）、`PrivateKey`（`~` 自动展开）、`RemoteCommand`、`ProxyJump`，以及 SSH 网关字段 `GatewayHost` / `GatewayUserName` / `GatewayPort`（拼成跳板机规格）；
- 容错：忽略未知键（如端口转发规则 `2000=#98#1%127.0.0.1%2000%%`）、缺 `Host` 的非 SSH 书签直接跳过、值去引号并解码 `%XX`；文件编码兼容 UTF-8（含 BOM）、UTF-16 LE/BE（带 BOM）与 ANSI（宽松解码，中文会话名不乱码）；
- **不导入密码**：`Pass` 等字段（MobaXterm 加密存储）不读取、不写入，只标记 `passwordRequired`；密码认证的导入会话一律提示首次连接时补录密码；
- 去重规则：名称 + 主机 + 端口 + 用户（不区分大小写）与现有会话重复则跳过，重复导入同一文件不会产生副本；
- 返回导入摘要 `{ source, total, imported, skipped, passwordRequired }`。

**桌面端**
- 侧栏分为「我的会话」与「SSH 配置」两个分区，共用顶部搜索框；「我的会话」显示名称、分组、`user@host:port`、`需补录密码 / 口令` 提示与编辑 / 删除按钮；
- 「导入」按钮（标题提示从 `MobaXterm.ini` 导入）弹出系统文件对话框选择文件，导入后显示摘要（导入数 / 跳过重复数 / 需补录密码数）并刷新列表；
- 点击保存的会话打开连接弹窗并预填主机 / 端口 / 用户 / 私钥 / agent / 跳板机，顶部显示提示（例如密码未迁移需补录）；
- 新建连接时可勾选「连接成功后保存为会话」：按本次认证方式生成 `Keychain` / `PrivateKey` / `Agent` 引用，不保存明文密码与私钥口令。

**CLI**
- `sessions list` 列出保存的会话（id、名称、`user@host:port`、分组、认证方式、是否需补录密码）；
- `sessions import-mobaxterm <path>` 导入并写回会话文件，打印摘要；
- `sessions delete <id>` 删除指定会话。

### 会话编辑 / 导出 / 重启恢复与单实例（M6）

**单实例**
- 接入 `tauri-plugin-single-instance`：再次启动 `ferrossh-desktop.exe` 时不会打开第二个窗口，新进程立即退出（实测耗时 0 秒、退出码 0），已有窗口被取消最小化、显示并置前。

**会话编辑与排序**
- 「我的会话」按 `lastUsedAt` 倒序排列（最近连接过的置顶并显示绿色「最近」标签），其余按名称排序；搜索同时匹配名称 / 主机 / 用户 / 分组；
- 点击会话或行尾 `✎` 打开连接弹窗：标题变为「编辑或连接会话」，新增「分组（可选，用于侧栏归类）」文本框，底部多出「保存修改」按钮（只保存配置不发起连接）；
- 保存时保留原有 `source` / `colorTag` / `createdAt`，认证方式未变则保留 `passwordRequired`，变更认证方式则重置为 `false`（需要重新补录）；主机 / 用户为空时提示「主机和用户名不能为空」；
- 新建连接勾选「连接成功后保存为会话」时也会写入分组。

**导出会话**
- 侧栏「导出」按钮打开导出弹窗，可选 OpenSSH ssh config 或 MobaXterm 两种格式，经系统「另存为」选择保存位置；
- `crates/ssh-core/src/export.rs`：`export_ssh_config`（每个会话一个 `Host <别名>` 块：`HostName` / `User` / 非 22 的 `Port` / `IdentityFile` / `ProxyJump`；别名中的空白 / `#` / `"` 替换为 `-`，重名追加 `-2`、`-3`；含空白的值加双引号）与 `export_mobaxterm_ini`（`[Bookmarks]`、`[Bookmarks_1]`…，`SubRep`（`/`→`\`）、`SessionName`、`Host`、`Port`、`UserName`、`PrivateKey`、`ProxyJump`，值做 `%`→`%25`、空格→`%20`、Tab→`%09` 编码）；
- 两种格式**均不导出密码 / 私钥口令 / 钥匙串条目**，只导出认证方式引用；导出的 MobaXterm 文件可被本程序重新导入（单测覆盖往返）。

**重启恢复上次标签**
- 打开的标签会持久化到 `state.json`（M9 起替代原 `localStorage` key `ferrossh.tabs.v1`，旧数据首次启动自动迁移）：只保存主机 / 端口 / 用户 / 显示名 / 认证引用 / 跳板机等连接参数，**密码、私钥口令、保存密码 / 保存会话勾选与一次性字段全部清空**，最多恢复 20 个标签；
- 重启（或刷新）后，这些标签以「未连接」占位形式出现：标签带 pending 样式、面板显示「上次会话：<名称>」与 `user@host:port`、提示不会保存密码、提供「重新连接」按钮，状态栏显示「未连接」，分屏 / 广播 / 片段 / 转发 / SFTP 按钮禁用；
- 点「重新连接」打开预填好的连接弹窗（来自保存的会话时附带补录提示），连接成功后**替换**该占位标签而不是新增一个；关闭占位标签不会调用后端断开。

**SFTP 文件管理**
- `crates/ssh-core/src/sftp.rs` 新增 `create_dir` / `remove_file` / `remove_dir` / `rename` / `delete(path, is_dir)`，并把 SFTP 状态码翻译成中文错误（不存在 / 权限不足 / 服务端拒绝 / 不支持 / 连接断开 / 超时）；
- Tauri 新增 `sftp_mkdir` / `sftp_delete` / `sftp_rename` 三个 command；
- `SftpPanel` 顶部加「新建目录」，每行加 `✎` 重命名与 `×` 删除（删除有确认弹层，目录提示仅空目录可删），操作成功后自动刷新当前目录列表。

**CLI**
- `sessions export --format ssh-config|mobaxterm [--output <path>]`：不带 `--output` 时输出到标准输出。

### 主题设置 / 侧栏增强 / SFTP P0-P1 / 命令行参数（M8）

**主题与设置（`settings.ts` + `SettingsDialog.tsx`）**
- 侧栏底部「⚙ 设置」打开设置弹窗，改动即时生效并持久化到 `settings.json`（M9 起改为文件化配置，见下文；旧 `localStorage` key `ferrossh.settings.v1` 首次启动自动迁移）：
  - 主题：深色 / 浅色 / 跟随系统（`matchMedia("(prefers-color-scheme: light)")` 监听系统切换，实际生效值写到 `document.documentElement.dataset.theme`，CSS 变量整体切换配色）；
  - 终端配色：跟随应用主题（深色 → 午夜蓝，浅色 → 浅色）或固定 Solarized Dark / Solarized Light / Dracula / Monokai，切换时直接更新 xterm `options.theme`（不重建终端、不丢缓冲）；
  - 双击文件：每次询问（另存为）/ 直接下载到目录；下载目录可手填、系统选择器选择或一键填系统下载目录；
  - SFTP：显示隐藏文件（`.` 开头）、双栏视图（左侧本地文件，右侧远端文件）；
  - 「恢复默认」一键还原所有设置。
- 会话颜色标签（`colors.ts`，8 种预设色）在连接弹窗中以圆形色块选择，保存到 `SessionProfile.colorTag`，侧栏会话名前显示同色圆点。

**侧栏增强（`SessionSidebar.tsx`）**
- 分组树：`group` 按 `/` 分段构建多级分组树（如 `prod/web` → `prod` ▸ `web`），分组标题显示会话数量，可折叠 / 展开，折叠状态持久化（key `ferrossh.groups.collapsed.v1`）；搜索时平铺匹配结果；
- 拖拽排序：会话行可拖拽到另一会话前，跨分组拖动同时把该会话归入目标分组；顺序持久化（key `ferrossh.profiles.order.v1`），刷新 / 重启后保持；
- 双击直连：单击会话延迟 230ms 打开连接弹窗（编辑 / 补录），双击则跳过弹窗直接用已保存凭据连接（`passwordRequired` 为 true 或连接失败时自动回退到弹窗并显示错误 / 补录提示）；最近连接过的会话（按 `lastUsedAt` 最大值）显示「最近」标签。

**SFTP P0 / P1**（详见上文「SFTP 文件面板」）
- 后端：`FileEntry` 增加权限位 `mode` 与修改时间 `modified`；`SftpSession::delete_recursive` 递归删除并返回条目数；`SftpSession::watch_shell_cwd` 真实 cwd 监视器；Tauri 新增 `sftp_delete_recursive` / `local_list_dir` / `take_launch_target` 命令，`ssh://cwd` 事件；`SftpEntryDto` 增加 `mode` / `modified`；
- 前端：右键菜单、Ctrl/Shift 多选与批量递归删除（确认框显示条目数）、权限 / 修改时间列、隐藏文件开关、可点击面包屑、收藏夹、直接下载到目录、本地/远端双栏与本地文件上传、手动导航自动暂停跟随（已暂停·恢复跟随）、cwd 删除后回退上级、「cd 到这里」双向同步、复制路径 / 复制文件名。

**单实例命令行参数**
- `ferrossh-desktop.exe [user@]host[:port]` 或 `ferrossh-desktop.exe ssh://[user@]host[:port]/`：首次启动时在启动后弹出预填好的连接弹窗；已有实例运行时新进程把参数转交给主实例（`cli://open` 事件）并退出，主实例同样弹出预填弹窗；
- 解析逻辑 `parse_open_target` 会跳过可执行文件路径、`-` 开头的开关、包含路径分隔符的参数；主机 / 用户 / 端口做基本校验。

### 文件化配置 / 命令面板 / 标签页与终端增强 / 主题、工作区与任务（M9–M11）

**配置目录与便携模式**
- 所有用户数据集中在配置目录，解析优先级：环境变量 `FERROSSH_HOME` > 便携模式（`ferrossh-desktop.exe` 同目录存在 `ferrossh-data/` 文件夹时使用它）> `~/.ferrossh`；
- 目录结构：

| 文件 / 目录 | 作用 |
|---|---|
| `settings.json` | 用户设置（JSONC，支持 `//`、`/* */` 注释与尾逗号，`$schema` 指向同目录 `settings.schema.json`） |
| `settings.schema.json` | JSON Schema，供 VS Code 等编辑器补全 / 校验 |
| `keybindings.json` | 自定义快捷键数组 `[{ "key": "ctrl+alt+9", "command": "view.toggleTheme", "when": "!terminal" }]`，后出现者优先覆盖默认键位 |
| `snippets.json` | 快捷片段（由原 localStorage 迁移而来） |
| `tasks.json` | 登录任务 `{ "version": 1, "tasks": [{ "id", "name", "profiles": [], "commands": [], "delayMs": 500 }] }` |
| `themes/*.json` | 自定义主题文件（默认附带示例 `nord.json`） |
| `workspaces/*.json` | 工作区（保存的标签页集合） |
| `state.json` | 界面状态：上次标签页、会话排序、分组折叠、SFTP 收藏 / 跟随、最近使用的命令 |
| `sessions.json` / `known_hosts` | 保存的会话与已确认的主机指纹（M2 / M5 已有） |

- 首次启动自动生成全部默认文件（含注释模板与示例主题），不覆盖已有文件；旧版 `localStorage`（`ferrossh.settings.v1` / `snippets.v1` / `tabs.v1` / `profiles.order.v1` / `groups.collapsed.v1` / `sftp.favorites.v1` / `sftp.follow.v1`）在首次加载时自动迁移写入对应文件后清除；
- 写入采用「临时文件 + rename」原子写；保存 `settings.json` 时与磁盘已有内容合并（保留用户手写的未知字段，但注释会丢失）；文件损坏 / JSONC 语法错误时回退默认值并在界面通知中报告，不阻塞启动；
- 热加载：后端线程每 900ms 轮询配置目录内受监视文件的 `(mtime, 大小)`，有变化时推送 `config://changed` 事件（附带变更文件名），前端防抖 150ms 后重新加载并与上次快照做规范化 JSON 比较，有实际变化才应用并提示「配置文件已从磁盘重新加载」；应用自身写入不会触发重复加载；
- 设置弹窗新增：配置目录展示（便携模式带「便携」徽标）、搜索过滤、「在 settings.json 中编辑」、打开 settings.json / keybindings.json / tasks.json / 主题文件夹 / 工作区文件夹 / 配置目录、重新加载配置；每项设置带单项重置按钮。

**自定义主题（`themes/*.json`）**
- 格式：`{ "name": "Nord", "base": "dark" | "light", "colors": { "bg", "panel", "panel2", "border", "text", "muted", "accent", "accentStrong", "danger", "ok", "warn", "terminalBg" }, "terminal": { "background", "foreground", "cursor", "selectionBackground", "black" … "brightWhite" } }`（`colors` / `terminal` 均可只写需要的字段）；
- 应用方式：以 `base` 作为基础主题，再把 `colors` 映射成 CSS 变量内联写到 `documentElement`；终端配色 = 设置里的基础终端方案 + 主题 `terminal` 字段覆盖；
- 设置弹窗「自定义主题」下拉选择（内置主题 / 自定义主题），「导入主题…」通过文件对话框选择 JSON（校验 `base` 与颜色字段均为字符串，同名覆盖、不同名重名自动追加 `-2`），「删除」删除当前选中的自定义主题文件；主题文件被外部删除时自动回退内置主题；
- 后端命令 `config_save_theme` / `config_import_theme_file` / `config_delete_theme`。

**命令面板、快速打开与快捷键（M10）**
- 命令面板：`Ctrl+Shift+P` 或 `F1`（标签栏「命令」按钮也可），列出全部 38 条命令（按分类：视图 / 会话 / SFTP / 终端 / 标签页 / 主题 / 设置 / 工作区 / 任务），模糊搜索（`fuzzy.ts` 子序列打分），空查询按最近使用排序（记录在 `state.json.recentCommands`，最多 12 条），不可用命令置灰不可执行，Enter 执行 / Esc 关闭；
- 快速打开：`Ctrl+K`（非终端 / 非输入框焦点），模糊搜索保存的会话与 `~/.ssh/config` 主机，或直接输入 `[user@]host[:port]` 直连（「直连」项始终排在第一位，选中后打开预填好的连接弹窗）；
- 快捷键（`keybindings.ts`）：内置默认键位表，用户 `keybindings.json` 中后出现的绑定覆盖前面的；`when` 条件支持 `terminal` / `input` / `sftp` / `sidebar` / `connected`，可用 `!` 取反、`&&` 连接；全局在捕获阶段监听（弹窗 / 命令面板打开时不拦截，终端占用的字符组合默认带 `!terminal`，不会抢走 Shell 输入）；默认键位：

| 快捷键 | 命令 |
|---|---|
| `Ctrl+Shift+P` / `F1` | 显示所有命令 |
| `Ctrl+K` | 快速打开会话（`!terminal && !input`） |
| `Ctrl+,` | 打开设置（`!terminal`） |
| `Ctrl+W` | 关闭当前标签（`!terminal && !input`） |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 按最近使用顺序切换标签 |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` / `Ctrl+Shift+F` | 终端复制 / 粘贴 / 查找 |
| `Ctrl+=`（或 `Ctrl+Shift+=`）/ `Ctrl+-` / `Ctrl+0` | 终端字体放大 / 缩小 / 重置 |

- 键盘快捷方式弹窗（命令面板「键盘快捷方式…」或设置弹窗按钮）：搜索过滤、按命令列出当前快捷键与来源（默认 / 自定义 / 未绑定），点击快捷键单元格进入录制（需带 Ctrl / Alt / Meta 或 F1–F12，Esc 取消，保留原 `when`），保存即写入 `keybindings.json`；自动检测同一上下文中的冲突并显示冲突命令名；支持单项重置与「打开 keybindings.json」。

**标签页与终端增强（M10）**
- 标签页：双击标签重命名（重命名同步更新该标签的显示名称 `restore.label`，重连 / 工作区恢复后保持）；右键菜单（重命名 / 固定标签 / 关闭 / 关闭其他标签）；固定标签排在前面并显示 `◆`（「关闭其他标签」保留固定标签）；拖拽标签调整顺序；`Ctrl+Tab` 按最近使用顺序切换；标签过多时显示 `▾` 溢出按钮列出全部标签；
- 终端右键菜单：复制（`Ctrl+Shift+C`）/ 粘贴（`Ctrl+Shift+V`）/ 全选 / 查找（`Ctrl+Shift+F`）/ 清屏 / 字体放大 / 字体缩小 / 重置字体；
- 终端字体缩放：`8–32px`，写入 `settings.json.terminalFontSize`，快捷键、右键菜单、命令面板均可调整，待连接占位标签同样生效。

**工作区与登录任务（M11）**
- 工作区（`workspaces/<名称>.json`，`{ "name", "updatedAt", "tabs": [{ "id", "title", "restore" }] }`，不含密码 / 口令）：命令面板「工作区：保存当前标签为工作区…」把当前所有标签（连接参数）保存为工作区；「工作区：打开工作区…」弹窗列出全部工作区（标签数、更新时间），可打开 / 删除；打开时替换当前标签页（断开已连接会话），保存的会话若无需补录密码则自动连接（不弹主机密钥确认框，失败或需确认时保留为待连接标签并通知），最后聚焦第一个标签；
- 启动参数 `--workspace <名称>`：冷启动时在配置与工作区列表就绪后自动打开对应工作区（可用名称、文件名或 `<名称>.json`，忽略大小写）；找不到时通知「未找到工作区」；已有实例运行时通过 `cli://workspace` 事件转交主实例；
- 登录任务（`tasks.json`）：每个任务 `{ id, name, profiles, commands, delayMs }`，`profiles` 为空 / 省略表示匹配所有会话，否则匹配会话 id、会话名、主机、`user@host` 或标签标题；Shell 就绪后等待 `delayMs` 再逐条发送 `commands`（每条间隔 120ms），完成后通知「已执行登录任务…」；每个会话只自动执行一次，可用命令面板「任务：运行当前会话的登录任务」手动重跑；修改 `tasks.json` 保存后热加载生效。

**侧栏可拖动分隔线**
- 侧栏与主工作区之间的竖线改为可拖动：拖动调整侧栏宽度（`180–520px`，默认 `280px`，写入 `settings.json` 的 `sidebarWidth`），拖动中高亮分隔线并禁止选中文本 / 终端抢事件，终端与 SFTP 随容器宽度自动 `fit`；
- 双击分隔线或按 `Home` 恢复默认宽度；聚焦分隔线后 `←` / `→` 每次微调 `16px`；设置弹窗「外观 → 侧栏宽度」提供滑杆与单项重置，搜索「侧栏」可直达。

**状态栏与通知中心（M11）**
- 状态栏左侧：连接状态、主机 `user@host:port`、当前目录；右侧：主题与终端配色（点击打开设置）、配置（打开配置目录，便携模式显示「配置（便携）」）、通知中心；
- 通知：`notify()` 同时写入通知列表（最多 50 条，带时间与级别样式）并弹出 4.5 秒自动消失的 toast；通知中心按钮显示未读数量「通知 (N)」，点开弹层查看历史、一键清空（仅清空当前会话内列表）。

## 桌面端结构

```
apps/desktop/
├── package.json / vite.config.ts / tsconfig.json
├── index.html
├── scripts/gen-icons.mjs          # 纯 Node 生成 PNG/ICO 图标
├── src/
│   ├── main.tsx / App.tsx         # 应用容器（1167 行）：标签页状态、TOFU 重试流程、分屏 / 广播 / 转发、文件化配置与语言切换、命令注册表（38 条）与全局快捷键、通知中心、侧栏宽度拖动、启动静默检查更新
│   ├── appCommands.ts             # 命令面板 / 快捷键共用的命令注册表（标题与分类走 i18n）
│   ├── appTypes.ts                # App 层共享类型（PendingHostKey / MenuKind / ConnectResult / Notification / PromptState）
│   ├── i18n.ts                    # i18n 运行时（t 插值、语言解析 / 切换 / 订阅、useI18n）
│   ├── locales/                   # zh-CN.ts（源语言，MessageKey 类型）与 en-US.ts（编译期校验键完整）
│   ├── updater.ts                 # Tauri updater 封装（检查更新 / 下载安装 / 重启）
│   ├── hooks/                     # useConfigFiles（配置加载 / 热重载 / 防抖保存 / 主题导入）/ useProfiles / useTasks / useWorkspaces
│   ├── api.ts                     # invoke / listen 封装、base64 工具、错误归一化
│   ├── config.ts                  # 配置文件类型（ThemeFile / Keybinding / TaskDef / Workspace* / UiState / ConfigSnapshot）、config_* 命令封装、旧 localStorage 迁移读取
│   ├── settings.ts                # 设置模型 / 归一化（含界面语言 language）、主题解析、CSS 变量与自定义主题应用、终端配色方案、下载与 SFTP 选项
│   ├── keybindings.ts             # 默认键位、组合键规范化、when 条件求值、上下文识别与匹配、冲突检测辅助
│   ├── fuzzy.ts                   # 子序列模糊匹配打分（命令面板 / 快速打开）
│   ├── colors.ts                  # 会话颜色标签调色板
│   ├── cwd.ts                     # 远端路径规范化、`cd` 命令解析、OSC 7 解析（纯函数）
│   ├── sftpSort.ts                # SFTP 文件列表排序（名称 / 大小 / 时间，目录优先，纯函数）
│   ├── transferQueue.ts           # SFTP 传输队列纯数据模型（任务创建 / 取下一项 / 汇总统计 / 同名冲突计划 planTransfers、uniqueTransferName）
│   ├── uploadTree.ts              # 整目录递归上传的纯逻辑（展开本地目录树、远端目录创建列表、按目录标记同名冲突）
│   ├── downloadTree.ts            # 整目录递归下载的纯逻辑（展开远端目录树、本地目录创建列表、按目录标记同名冲突）
│   ├── appModel.ts                # App 层纯数据模型（Tab / 会话恢复 / 排序 / 表单脱敏 / 配置归一化 / 钳制等，可单测）
│   ├── sessionBus.ts              # 会话事件总线：全局单例监听 ssh://data / ssh://closed / ssh://cwd 并按 sessionId 分发
│   ├── *.test.ts                  # vitest 单元测试（cwd / fuzzy / keybindings / settings / colors / appModel / sftpSort / transferQueue / uploadTree / downloadTree / i18n，77 条）
│   ├── types.ts                   # HostSummary / ConnectRequest / ConnectError / Sftp* / LocalListing / CwdEvent / OpenTarget / Forward* / Snippet / SessionProfile / AuthRef / ImportSummary / ExportFormat
│   ├── styles.css                 # 深 / 浅主题变量 + 全部组件样式（含 M9–M11 弹层 / 通知 / 命令面板等）
│   └── components/
│       ├── SessionSidebar.tsx     # 「我的会话」（分组树 / 折叠 / 拖拽排序 / 颜色圆点 / 双击直连 / 编辑 / 删除）+ ~/.ssh/config 主机列表 + 搜索 + 导入 / 导出 + 设置入口
│       ├── ConnectDialog.tsx      # 主机 / 端口 / 用户 / 分组 / 颜色标签 / 密码 / 私钥 / 私钥口令 / ssh-agent / 跳板机 / 保存密码 / 保存为会话 / 保存修改
│       ├── ExportDialog.tsx       # 导出会话（ssh config / MobaXterm）
│       ├── HostKeyDialog.tsx      # 首次连接指纹确认
│       ├── TopBar.tsx             # 标签栏 / 工具栏分组 / 分屏与片段菜单 / 标签右键与全部标签菜单 / 重命名与拖拽
│       ├── StatusBar.tsx          # 连接状态 / 主机指纹详情 / 广播与传输徽标 / 主题 / 配置 / 通知中心
│       ├── TerminalArea.tsx       # 终端区渲染、可拖动分屏分隔条、恢复标签占位与空状态引导
│       ├── SettingsDialog.tsx     # 设置弹窗（左侧分类导航 / 搜索跨分类过滤 / 外观、界面语言与自定义主题 / 终端字体族与行高 / SFTP / 配置文件链接与重新加载 / 软件更新检查与安装 / 单项重置）
│       ├── KeybindingsDialog.tsx  # 键盘快捷方式（搜索 / 录制 / 冲突高亮与一键替换 / 显示默认值 / 单项重置 / 打开 keybindings.json）
│       ├── CommandPalette.tsx     # 命令面板（分类 / 模糊搜索 / 最近使用 / 禁用项）
│       ├── QuickOpen.tsx          # 快速打开（会话 / ssh config 主机 / user@host 直连）
│       ├── WorkspaceDialog.tsx    # 工作区列表（打开 / 删除 / 保存当前标签）
│       ├── PromptDialog.tsx       # 通用单行输入弹窗（工作区命名）
│       ├── Modal.tsx              # 公共弹窗容器（Esc / 遮罩关闭、焦点圈闭与归还、role=dialog aria-modal）
│       ├── Menu.tsx               # 公共菜单容器（role=menu、打开聚焦首项、方向键/Home/End 导航、Esc 关闭、关闭后归还焦点）
│       ├── Icon.tsx               # 内联 SVG 图标集（关闭 / 折叠 / 编辑 / 设置 / 上下箭头 / 下载 / 重置 / 分屏 / 文件夹 / 文件）
│       ├── ErrorBoundary.tsx      # 渲染错误边界（兜底提示 + 重试，避免整窗白屏）
│       ├── TerminalPane.tsx       # xterm.js + Fit/WebLinks/Search/WebGL addon + 搜索条 + 右键菜单（复制粘贴全选查找清屏字体缩放）+ 多行粘贴确认 + 广播输入 + 键入行跟踪 cd / OSC 7 / ssh://cwd 事件
│       ├── ForwardDialog.tsx      # 端口转发管理（-L / -R / -D 启动、列表、停止）
│       └── SftpPanel.tsx          # 远端/本地文件面板（面包屑 + Ctrl+L 路径输入 / 双栏本地侧右键菜单与多选 / 多选批量递归删除 / 整目录递归上传与下载 / 收藏 / 类型图标与列排序 / 权限时间列 / 隐藏文件 / 直接下载 / 双栏 / 跟随暂停恢复 / cd 到这里 / 底部传输中心：串行队列、进度汇总、重试与清除 / 同名冲突确认弹窗与策略）
└── src-tauri/
    ├── tauri.conf.json            # 窗口 1280x800、CSP、图标、plugins.updater（占位公钥 + GitHub Releases latest.json 端点）
    ├── capabilities/default.json  # core:default + dialog:default + updater:default + process:default
    ├── icons/                     # 已生成
    └── src/                       # lib.rs 入口（插件注册 / setup / invoke_handler）+ state.rs（AppState）+ commands/{ssh,sftp,forward,local,profile,config,launch}.rs（42 个 command、7 个事件、pump_shell 后台泵、单实例、配置目录监听、启动参数解析）
```

### IPC 协议

| 方向 | 名称 | 说明 |
|---|---|---|
| command | `ssh_list_hosts` | 读取 `~/.ssh/config`，返回别名列表（含 `proxyJump`） |
| command | `ssh_connect` | 建连 + 主机密钥校验 + 认证，返回 `sessionId` 与指纹；支持 `jump` 跳板机、`passphrase` 私钥口令、`useAgent` / `agentSock` ssh-agent、`profileId`（更新会话最近使用时间）；失败时 reject `ConnectError` 结构体 |
| command | `ssh_start_shell` | 打开 PTY Shell 并启动后台泵（两阶段连接，避免漏掉首屏输出）；同时启动远端 shell cwd 监视器，变化时推送 `ssh://cwd` |
| command | `ssh_write` | base64 键盘输入 |
| command | `ssh_resize` | 调整 PTY 尺寸 |
| command | `ssh_disconnect` | 关闭通道、停止该会话的转发并断开 |
| command | `ssh_forget_password` | 删除钥匙串中保存的密码 |
| command | `sftp_list` | 列远端目录，返回 `{ path, entries: [{ name, isDir, size, mode, modified }] }`（`mode` 为权限位 `& 0o7777`，`modified` 为 Unix 秒） |
| command | `sftp_download` | 远端 → 本地，分块流式，返回字节数；可选 `transferId`（用于取消）与 `rateLimit`（每秒字节数，0 不限速） |
| command | `sftp_upload` | 本地 → 远端，分块流式，返回字节数；可选 `transferId` 与 `rateLimit` |
| command | `sftp_cancel` | 按 `transferId` 设置取消标志，传输在下一个分块边界返回「传输已取消」 |
| command | `sftp_mkdir` | 在远端新建单层目录 |
| command | `sftp_delete` | 删除远端文件或空目录（`isDir` 区分） |
| command | `sftp_rename` | 重命名 / 移动远端文件或目录（`from`、`to`） |
| command | `sftp_delete_recursive` | 递归删除远端文件或目录（目录先删空其中内容，拒绝删除 `/`），返回删除的条目总数 |
| command | `local_list_dir` | 列本地目录（`path` 为 null 时返回系统下载目录或用户主目录），返回 `{ path, parent, entries: [{ name, isDir, size, modified }] }` |
| command | `local_delete` | 删除本地文件 / 目录（目录递归删除），返回删除的条目总数 |
| command | `local_mkdir` | 在本地目录下新建文件夹，返回新目录路径 |
| command | `local_reveal` | 在系统文件管理器中显示本地文件 / 目录（资源管理器 / Finder / xdg-open） |
| command | `take_launch_target` | 取走首次启动命令行里带的连接目标 `{ user, host, port }`（取一次后清空） |
| command | `forward_start` | 启动一条 `-L` / `-R` / `-D` 转发，返回 `{ id, sessionId, kind, bindHost, bindPort, targetHost, targetPort }` |
| command | `forward_stop` | 停止指定转发并释放监听端口 |
| command | `forward_list` | 列出当前所有运行中的转发 |
| command | `session_profiles_list` | 读取 `~/.ferrossh/sessions.json`，返回 `SessionProfile[]` |
| command | `session_profile_save` | 新增 / 更新一条保存的会话（空 id 自动生成、`createdAt` 自动补齐、钥匙串条目名规范化），返回保存后的会话 |
| command | `session_profile_delete` | 删除指定 id 的会话（不删除钥匙串中的密码） |
| command | `session_import_mobaxterm` | 解析 `MobaXterm.ini` 并合并到会话文件，返回 `{ source, total, imported, skipped, passwordRequired }` |
| command | `session_export_profiles` | 把全部保存的会话导出到指定路径，`format` 为 `ssh-config` 或 `mobaxterm`（不含密码 / 口令），返回导出条数 |
| command | `config_load` | 入参 `legacy`（旧 localStorage 数据，可空）；确保配置目录与默认文件存在并返回 `ConfigSnapshot`（settings / state / snippets / keybindings / tasks / themes / workspaces / errors 等） |
| command | `config_save_settings` | 合并保留未知字段并原子写入 `settings.json`（按 key 排序、带注释头与 `$schema`） |
| command | `config_save_state` | 原子写入 `state.json`（界面状态） |
| command | `config_save_snippets` / `config_save_keybindings` / `config_save_tasks` | 校验并原子写入对应 JSON 文件（快捷键每项必须有非空 `key` 与 `command`） |
| command | `config_save_theme` | 保存自定义主题（按 `id` 写入 `themes/<id>.json`），返回主题列表 |
| command | `config_import_theme_file` | 导入外部主题 JSON 文件（校验后写入 `themes/`，同名覆盖、重名追加 `-2`），返回主题列表 |
| command | `config_delete_theme` | 删除指定自定义主题文件 |
| command | `config_save_workspace` | 入参 `name` / `tabs` / `file?`，保存工作区到 `workspaces/<名称>.json`，返回摘要 `{ name, file, updatedAt, tabCount }` |
| command | `config_load_workspace` | 读取指定工作区文件 `{ name, updatedAt, tabs }` |
| command | `config_delete_workspace` | 删除指定工作区文件（拒绝路径穿越） |
| command | `config_open` | 入参 `kind`（settings / keybindings / snippets / tasks / schema / themes / workspaces / dir），用系统默认程序或文件管理器打开 |
| command | `take_launch_workspace` | 取走首次启动命令行 `--workspace <名称>` 指定的工作区名（取一次后清空） |
| event | `ssh://data` | `{ sessionId, dataBase64 }` 终端输出 |
| event | `ssh://closed` | `{ sessionId, reason }` 连接结束 |
| event | `ssh://cwd` | `{ sessionId, path }` 远端 shell 当前目录变化（后端监视器） |
| event | `cli://open` | `{ user, host, port }` 单实例第二次启动带命令行参数时转发给主实例 |
| event | `sftp://progress` | `{ sessionId, direction, name, done, total }` 传输进度 |
| event | `config://changed` | `string[]` 配置目录中发生变化的文件相对路径（900ms 轮询 mtime / 大小，前端据此热加载） |
| event | `cli://workspace` | `string` 单实例第二次启动带 `--workspace <名称>` 时转发给主实例 |

## CI 与依赖安全审计

`.github/workflows/ci.yml` 包含五个 job：

| job | 内容 |
|---|---|
| `rust`（ubuntu + windows 矩阵） | `cargo fmt --all -- --check`（仅 ubuntu）、`cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings`、`cargo test -p ssh-core`（含进程内服务端与进程内 ssh-agent 的 e2e）、`cargo check -p ssh-cli`、`cargo check -p ferrossh-desktop`（仅 windows，Linux 需要 webkit2gtk 系统库） |
| `frontend` | `npm ci` + `npm run build`（tsc + vite） |
| `audit` | 安装 `cargo-audit` 后运行 `cargo audit`，发现 RUSTSEC 漏洞时失败 |
| `deny` | 安装 `cargo-deny` 后运行 `cargo deny check`（许可证白名单、来源、通配版本、安全公告；`deny.toml` 中忽略 3 条 Linux secret-service 传递依赖的 unmaintained 公告） |
| `bundle`（ubuntu-22.04 / macos-latest / windows-latest 矩阵） | U30 打包冒烟：分别执行 `npm run tauri build -- --bundles deb` / `app` / `nsis`，列出并上传 `target/release/bundle/` artifact（保留 7 天） |

`.github/workflows/release.yml` 在推送 `v*` tag 时触发：三平台构建（macOS 为 universal 二进制）并创建草稿 GitHub Release；按 Secrets 自动生成 `apps/desktop/src-tauri/release.conf.json` overlay（配置了 `TAURI_SIGNING_PRIVATE_KEY` 时开启 `createUpdaterArtifacts` 并附带 `latest.json`，配置了 `WINDOWS_CERTIFICATE` 时写入证书指纹）。签名、updater 密钥与 Secrets 清单见 [`docs/release.md`](docs/release.md)。

本机执行（GitHub 访问受限时用 gitcode 上的 advisory-db 镜像，克隆到 `D:/rust/advisory-db`）：

```bash
bash scripts/audit.sh          # 等价于 cargo audit --db D:/rust/advisory-db --no-fetch --stale
```

当前审计结果：**0 个漏洞（vulnerability）**；有 6 条 `unmaintained` 警告（3 条公告 RUSTSEC-2026-0370/0371/0372，对应 `zbus_names` / `zvariant` / `zvariant_derive` 的 4.x 与 5.x 两个版本，来自 `keyring` 在 Linux 上的 `secret-service` 后端，Windows / macOS 构建不会编译它们），`cargo audit` 默认不因 warning 失败。

依赖策略检查：`bash scripts/deny.sh`（等价于 `cargo deny check`，使用根目录 `deny.toml`；本机无 GitHub 访问时自动从 `D:/rust/advisory-db` 本地镜像克隆缓存并以 `--offline` 运行）。本机结果（cargo-deny 0.22.3）：`advisories ok, bans ok, licenses ok, sources ok`（`deny.toml` 中 3 条 Linux secret-service 忽略公告因当前依赖图未命中而给出 warning，不阻断）；三个 workspace crate 已加 `publish = false`，使 `allow-wildcard-paths` 对内部 path 依赖生效。

## 打包与发布

### Windows 安装包 / 便携版

- `npm run tauri build`：产出 NSIS 安装包 `target/release/bundle/nsis/FerroSSH_<version>_x64-setup.exe` 与 MSI `target/release/bundle/msi/FerroSSH_<version>_x64_en-US.msi`（首次打包需要 `%LOCALAPPDATA%\tauri\NSIS-*` 与 `WixTools-*`，Tauri 会自动下载；本机已有缓存）；
- `npm run tauri build -- --no-bundle` 只编译 release 可执行文件；再执行 `bash scripts/package-portable.sh` 生成 `dist-portable/FerroSSH-<version>-windows-x64-portable.zip`（解压后双击 `ferrossh-desktop.exe` 即用，运行依赖系统自带的 WebView2 Runtime）；
- 本机工具链为 `x86_64-pc-windows-gnu`，产物位于 workspace 根目录 `target/release/`。

### 代码签名与自动更新

签名配置与 CI 密钥流程已接入，完整步骤见 [`docs/release.md`](docs/release.md)：

- **Windows Authenticode**：在 GitHub Secrets 配置 `WINDOWS_CERTIFICATE`（pfx 的 base64）与 `WINDOWS_CERTIFICATE_PASSWORD`；`release.yml` 导入证书后把指纹写入 `release.conf.json` overlay（`certificateThumbprint` / `digestAlgorithm: sha256` / `timestampUrl`），base 配置不写死证书，未配置时退回未签名构建；
- **macOS 签名与公证**：配置 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`，由 `tauri-action` 自动签名并公证；
- **Tauri updater**：Rust 侧已注册 `tauri-plugin-updater` / `tauri-plugin-process`，`capabilities/default.json` 已授予 `updater:default` 与 `process:default`；`tauri.conf.json` → `plugins.updater` 配置了占位公钥与 `https://github.com/mzbzyc/FerroSSH/releases/latest/download/latest.json` 端点；前端 `src/updater.ts` 封装检查 / 下载安装 / 重启，启动 4 秒后静默检查一次（发现新版本才通知），设置 → 配置 →「软件更新」可手动检查并安装；
- **发布更新**：用 `npx tauri signer generate` 生成密钥对，把公钥替换进 `tauri.conf.json`，私钥与密码放入 Secrets `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；推送 `v*` tag 后 `release.yml` 会生成带 `.sig` 的更新包与 `latest.json`（草稿 Release，确认后发布）；
- **本地打包脚本**：Windows `scripts/package-portable.sh`、macOS `scripts/package-macos.sh`、Linux `scripts/package-linux.sh`（自动生成 `SHA256SUMS`）。

## 当前限制

- 动态 SOCKS5 代理只支持无认证方式，不支持 BIND / UDP ASSOCIATE
- 跳板机无法单独输入私钥口令：跳板机的加密私钥只能通过 ssh-agent（自动探测）签名
- ssh-agent 只做公钥 / 证书身份认证，未实现 agent 转发（`SSH_AUTH_SOCK` 转发到远端）
- SFTP 支持递归删除目录、批量删除、整目录递归上传 / 下载（创建目标目录并递归传输文件，含空目录）与同名冲突策略（询问 / 覆盖 / 跳过 / 重命名），但仍不支持断点续传；取消传输会在下一个 64KB 分块边界生效，已传输的部分会保留（下载留下不完整的本地文件，上传留下截断的远端文件），需重试覆盖；限速为按分块累计字节数控制的平均速率（`sftpRateLimitKB`，0–102400 KB/s，0 表示不限速）；
- 终端目录跟随通过「解析键入的 `cd` 命令」+「shell 上报 OSC 7」+「后端 cwd 监视器」三路实现：监视器需要远端是 Linux（`/proc/<pid>/cwd`）或 macOS（`lsof`），Windows 等不支持的环境会静默退回前两路（此时 `pushd` / 变量 / Tab 补全后的目录变化无法跟踪）；监视器按 `SSH_CONNECTION` 匹配同连接下的登录 shell，若在终端内再启动嵌套 shell 并 `cd`，仍跟踪最外层登录 shell 的 cwd
- Linux 上钥匙串依赖 Secret Service（需要 DBus + gnome-keyring / KWallet），其传递依赖有 3 条 unmaintained 警告（见上）
- Unix 私钥文件权限过宽（`mode & 0o077 != 0`）只在 CLI 连接时打印警告，不阻止连接；Windows 不做权限检查
- MobaXterm 的 `Pass`（加密密码 / 口令）不导入，导入的密码认证会话首次连接需重新输入密码（可选择存入系统钥匙串）
- 重启恢复（`state.json`）只恢复标签的连接参数为待连接占位标签（不会自动重连，不保存密码 / 私钥口令），最多恢复 20 个标签；工作区打开时仅对无需补录密码的已保存会话自动连接
- 连接保活：每 10s 未收到服务端数据即发 keepalive，连续 3 次无响应判定断开（约 30s 发现半开连接）；建连与 SSH 握手各 10s 超时；断线后终端顶部显示横幅，点击「重新连接」按原参数打开连接弹窗（密码 / 私钥口令需重新输入），不自动重连
- 配置热加载基于 900ms 轮询（非文件系统事件），手工保存后最迟约 1 秒生效；通过界面保存 `settings.json` 会保留未知字段但会丢失手写注释；`keybindings.json` / `tasks.json` 等写回后同样不保留注释（读取时支持 JSONC）
- 快捷键录制要求组合键带 Ctrl / Alt / Meta 或为 F1–F12，不支持录制纯字母 / 符号键；`when` 上下文仅支持 `terminal` / `input` / `sftp` / `sidebar` / `connected`（可用 `!` 取反、`&&` 连接）
- 自定义主题（`themes/*.json`）只能覆盖预定义颜色字段（应用 UI 变量 + 终端 16 色），不支持任意 CSS、背景图或字体；应用内不提供可视化配色编辑器，需编辑 JSON 或导入主题文件
- 登录任务在会话 Shell 就绪后自动执行一次（`delayMs` 后逐条写入 `commands`，不等待命令执行完成），仅支持文本命令；`tasks.json` 修改后需等待热加载生效再连接
- 通知中心列表保存在内存中（最多 50 条），重启后清空；toast 4.5 秒自动消失
- 旧版 localStorage 数据首次启动迁移到配置文件后即清除（回退到旧版本将读不到这些设置）
- 自动更新（Tauri updater）已接入，但仓库中的 `plugins.updater.pubkey` 是占位公钥、端点为 GitHub Releases 地址：正式发布前需替换为正式公钥并在 Release 中提供 `latest.json`；Windows / macOS 安装包签名需在 CI 配置对应 Secrets 后生效（见 `docs/release.md`）
- i18n 已覆盖菜单、工具栏、状态栏、侧栏、全部弹窗、命令面板与通知；`SftpPanel` 内部文案（约 150 条）尚未抽取，切换到 English 时该面板仍显示中文

## 验证状态

- ✅ 前端：`npm install` + `npm run build`（tsc + vite）已在本机通过（93 个模块）；`npm test`（vitest）77 条单元测试全绿（cwd 8 + fuzzy 4 + keybindings 12 + settings 14 + colors 2 + appModel 15 + sftpSort 4 + transferQueue 6 + uploadTree 4 + downloadTree 4 + i18n 4）
- ✅ Rust 全量验证（临时安装 Rust 1.100.1 GNU 工具链与 MinGW-w64 gcc 16.2.0 后执行）：`cargo test -p ssh-core` 46 条单测 + 9 条端到端集成测试全绿（含 D6/D7/D8 新增的 OpenSSH known_hosts 只读解析、profileId 钥匙串键、目录权限测试）；`cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings` 与 `cargo clippy -p ferrossh-desktop -- -D warnings` 通过；`cargo fmt --all -- --check` 通过；`cargo check -p ferrossh-desktop` 与 release 构建通过
- ✅ 本轮重新打包（`npm run tauri build`，`x86_64-pc-windows-gnu`，含 updater / process 插件，约 2 分 18 秒）：`target/release/ferrossh-desktop.exe`（40.1 MB）、NSIS `FerroSSH_0.1.0_x64-setup.exe`（7.68 MiB）、MSI `FerroSSH_0.1.0_x64_en-US.msi`（11.67 MiB）、便携 zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip`（11.3 MiB）
- ✅ 图标：`node scripts/gen-icons.mjs` 已生成并检查
- ✅ `ssh-core`：`cargo test` 通过 —— 46 条单测（appconfig 12 + config 6（Unix 额外 1 条权限测试）+ export 2 + MobaXterm 导入 4 + jump 5 + known_hosts 7（含 OpenSSH 只读解析 / 哈希主机名 / `@revoked` 拒绝）+ profiles 7（含 profileId 钥匙串键与旧键兼容）+ secrets 1 + SFTP 2）+ 9 条端到端集成测试（`crates/ssh-core/tests/e2e.rs`，进程内起 russh 服务端，覆盖 TOFU 未知/信任/匹配/篡改拒绝、错误密码拒绝、exec、交互式 Shell、本地转发 `-L`、SOCKS5 动态转发 `-D`、经跳板机连接并记录两跳指纹、加密私钥（缺口令 / 错口令 / 正确口令）与公钥认证、进程内 ssh-agent（Windows 命名管道 / Unix socket）认证、空 agent 与不可达 agent 的报错）
- ✅ 格式与静态检查：`cargo fmt --all -- --check` 通过；`cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings` 通过
- ✅ 依赖审计：`cargo audit`（0.23.0，advisory-db 本地镜像）扫描 608 个依赖 —— 0 漏洞、6 条 `unmaintained` 警告（3 条公告 RUSTSEC-2026-0370/0371/0372，涉及 Linux `secret-service` 传递依赖 `zbus_names` / `zvariant` / `zvariant_derive` 的 4.x 与 5.x 两个版本，Windows / macOS 构建不会编译它们）；CI 工作流已写入 `.github/workflows/ci.yml`（未在 GitHub 上实际跑过）
- ✅ `ssh-cli`：`cargo build -p ssh-cli` 通过；加密私钥口令询问流程用管道输入验证（2 次错误口令提示 `failed to decrypt private key`，第 3 次正确后继续连接）
- ✅ `ferrossh-desktop`（Tauri 后端）：`cargo check` 与 `cargo build -p ferrossh-desktop` 均通过（产出 `target/debug/ferrossh-desktop.exe`；链接时有一条非致命的 `.rsrc merge failure: multiple non-default manifests` 警告）
- ✅ 真实主机联调（`203.0.113.10`，`OpenSSH_9.6p1 Ubuntu 24.04`）：
  - M1–M3：TOFU 指纹与 `ssh-keyscan` 一致、`exec` 输出正确、SFTP `ls` / `put` / `get` 5MB 文件 sha256 一致、`--save-password` 写入钥匙串后免密码重连成功
  - M4：`-L 18080:127.0.0.1:19999` 经隧道取回远端临时 HTTP 服务内容；`-D 11080` 用 `curl --socks5`（IP 与域名两种请求）取回同样内容；`-R 127.0.0.1:19998:127.0.0.1:18888` 从远端 curl 取回本机 HTTP 服务内容；`--jump demo@203.0.113.10` 以及 ssh config 别名 + `ProxyJump bastion` 均成功执行 `exec`（测试后已清理远端临时服务与端口）
  - 认证增强：`--agent` 在本机（未运行 ssh-agent / Pageant）下返回明确的「未找到可用的 ssh-agent」错误；`-i 加密测试私钥 --passphrase 正确口令` 能解锁并进入服务器认证阶段（返回 `authentication failed`，因测试密钥未授权）
- ✅ 桌面端真实联调（CDP 驱动真实 WebView2，连接 `demo@203.0.113.10`）：连接弹窗 10 个控件（8 文本框 + 2 复选框），勾选 ssh-agent 后出现套接字输入框（占位符 `\\.\pipe\openssh-ssh-agent`）；无 agent 时提示「未找到可用的 ssh-agent」；加密私钥 + 错误口令提示「私钥口令错误或无法解密」；正确口令进入服务器认证阶段并报 `authentication failed`；随后改用密码连接成功，终端显示 Ubuntu 欢迎信息与 `demo@demo:~$` 提示符（截图确认），全程零 JS 报错
- ✅ 桌面端 M4 联调记录（前一轮）：搜索条、分屏、广播、快捷片段、端口转发均通过
- ✅ M5 CLI 验证：`sessions import-mobaxterm` 导入样例 `MobaXterm.ini`（3 个书签 → 3 条会话，2 条 `needs password`，私钥会话分组 `prod/web`、`ProxyJump` 保留），重复导入 0 新增 / 3 跳过；生成的 `sessions.json` 中不含 `Pass` 值
- ✅ M5 桌面端联调（CDP 驱动真实 WebView2，20/20 PASS）：通过 `session_import_mobaxterm` 导入 3 条会话并刷新侧栏（分组与「需补录密码 / 口令」提示正确）；点击 `prod-gateway` 弹窗标题为「连接会话」、预填 `demo@203.0.113.10:22`、显示密码未迁移提示；输入密码连接真实主机成功，终端显示 Ubuntu 欢迎语与提示符（截图确认），`sessions.json` 写入 `lastUsedAt` 且不含明文密码；「新建连接 + 保存为会话」连接成功后侧栏新增会话并写入 keychain 引用、无明文密码；删除会话后侧栏与文件同步移除；搜索过滤正常；全程零 JS 报错
- ✅ M6 CLI 验证：`sessions import-mobaxterm` 导入样例 3 条书签（`prod-gateway`、`web-01`、`db primary`），`sessions export --format ssh-config` 输出 4 个 `Host` 块（`db primary` 别名转为 `db-primary`、`web-01` 带 `Port 2222` 与 `IdentityFile`、`db primary` 带 `ProxyJump`），`--format mobaxterm` 输出 `[Bookmarks]`…`[Bookmarks_3]`（`SubRep=prod\web`、`SessionName=db%20primary`），两种输出均无 `Pass=` / 密码字段
- ✅ M6 桌面端联调（CDP 驱动真实 WebView2，52/52 PASS，全程零 JS 报错）：
  - 侧栏 4 条会话按最近连接排序（`203.0.113.10` 置顶并显示「最近」），每条有 `✎` 编辑与 `×` 删除，「导入 / 导出」按钮文案正确；
  - 编辑 `prod-gateway`：弹窗标题「编辑或连接会话」、含「分组」输入框与「保存修改」按钮（无「保存为会话」勾选）、显示补录提示；修改分组为 `prod/gw` 点「保存修改」后弹窗关闭、侧栏立即显示新分组，`sessions.json` 中 `createdAt` / `source` / `passwordRequired` 均保留；
  - 导出弹窗：标题「导出会话」、2 个格式单选可切换；`session_export_profiles` 导出 ssh config 与 MobaXterm 各返回 4 条，文件内容正确且无密码；
  - 连接真实主机 `203.0.113.10` 成功（终端截图确认 `demo@demo:~$`）；SFTP 面板新建目录 → 重命名 → 进入空目录 → 删除全部成功；删除非空目录被拒绝并显示中文错误提示；`..` 返回上级正常；
  - `localStorage["ferrossh.tabs.v1"]` 只含连接参数（`password` / `passphrase` 为空串、`savePassword` / `saveProfile` / `replaceTabId` 为 false / 空）；
  - 刷新页面后恢复为 1 个 pending 占位标签：面板显示「上次会话：203.0.113.10」与 `demo@203.0.113.10:22`、状态栏「未连接」、SFTP 等按钮禁用；点「重新连接」弹窗预填主机 / 用户且不预填密码，连接成功后仍是 1 个标签（占位标签被替换为真实会话、`localStorage` 中 id 不再是 `pending-*`）；关闭标签后恢复信息变为 `[]`；
  - 单实例：首实例运行中再次启动 `ferrossh-desktop.exe`，新进程 0 秒退出（退出码 0），首实例窗口与 CDP 连接不受影响
- ✅ M7 桌面端联调（CDP 驱动真实 WebView2，28/28 PASS，全程零 JS 报错，连接 `demo@203.0.113.10`）：
  - SFTP 双击交互：单击目录仅选中（`.selected` 高亮、路径不变）；双击目录进入并显示「空目录」；双击 `..` 返回上级；双击行内「重命名」按钮不会误触发进入目录（弹层在打开后 350ms 内忽略遮罩点击）；删除测试目录正常；
  - 终端目录跟随（跟随默认开启）：`cd /tmp` → `/tmp`、`cd ..` → `/`、`cd var` → `/var`、`cd log` → `/var/log`、`cd`（无参数）→ `/home/demo`、`cd ~` → `/home/demo`、`cd /usr && ls` → `/usr`、`cd /tmp; pwd` → `/tmp`、`cd -` 保持原目录；shell 输出 OSC 7（`printf '\033]7;file://demo/var\a'`）→ `/var`；
  - 跟随开关：关闭后 `cd /etc` 不改变 SFTP 路径且状态写入 `localStorage`（`0`），重新开启立即对齐到 `/etc`（写入 `1`）；SFTP 手动返回上级到 `/` 不影响终端 cwd，随后 `cd ..`（从 `/etc`）→ `/`、`cd usr` → `/usr` 仍按终端目录计算；截图确认顶部 4 个按钮排布正常、跟随高亮、选中行左侧高亮条与底部提示文案
  - release 重新打包（`npm run tauri build` 1 分 51 秒）：`ferrossh-desktop.exe`（34.1 MB）、NSIS（6.42 MiB）、MSI（9.71 MiB）、便携 zip（9.84 MB）；release CDP 冒烟 11/11 PASS（`cd /tmp` / `cd ..` / `cd var/log` 跟随、单击选中、双击进入与返回、删除测试目录、关闭跟随后 `cd` 不生效、重新开启对齐 `/etc`、零 JS 报错）
- ✅ M8 桌面端联调（CDP 驱动真实 WebView2，debug 32/32 PASS，全程零 JS 报错，连接 `demo@203.0.113.10`）：
  - 主题与设置：深色 → 浅色 → 跟随系统 → 浅色切换后 `documentElement.dataset.theme` 与 body 背景色正确变化（深色 `rgb(11,18,32)` / 浅色 `rgb(241,245,249)`），终端配色下拉切换并写入 `localStorage["ferrossh.settings.v1"]`，下载方式 / 下载目录 / 隐藏文件 / 双栏设置持久化，截图确认浅色设置弹窗与浅色主界面布局正常；
  - 侧栏：创建带分组测试会话后出现 `prod`（含 `web` / `db` 子组）与 `m8grp` 分组树，折叠 `prod` 后 `aria-expanded=false`、成员隐藏且刷新后保持折叠；编辑会话选红色标签后侧栏显示 `rgb(248,113,113)` 圆点；拖拽 `m8-C` 到 `m8-A` 前顺序变为 C/A/B 且刷新后保持；测试会话已清理；
  - SFTP：双栏本地侧默认列出系统下载目录；权限 `drwx------` 与修改时间 `04-16 22:17` 列格式正确；隐藏文件开关关闭后 `.` 开头条目消失、重新开启恢复；右键菜单含下载 / 重命名 / 删除 / 复制路径 / 复制文件名且复制提示正确；右键空白可新建目录并删除（确认框显示「将递归删除共 1 项」）；`pushd /tmp/m8test` 由后端 cwd 监视器跟随（`/proc/<pid>/cwd`）；双击子目录进入后按钮变为「已暂停·恢复跟随」，点击恢复回到 `/tmp/m8test`；面包屑点击 `/tmp` 暂停、恢复跟随；收藏 `/tmp/m8test` 后经收藏夹下拉跳转；Ctrl 多选 `sub` + `top.txt` 后「删除所选 (2)」确认框显示「将递归删除共 4 项（1 个目录、3 个文件）」，删除后提示「已删除 4 项」且目录为空；双击 `m8dl.txt` 直接下载到设置目录并校验文件内容；双栏本地文件上传到远端成功；「cd 到这里」后终端执行 `cd`、跟随恢复为激活态；终端 `rmdir` 当前目录后 SFTP 自动回退 `/tmp` 并提示「已回退到上级目录」；
  - 双击直连：关闭标签后双击会话直接连上真实主机且无弹窗；单实例命令行参数：运行 `ferrossh-desktop.exe demo@203.0.113.10` 时主实例弹出预填 `demo` / `203.0.113.10` 的连接弹窗，新进程正常退出；
  - 截图确认浅色 / 深色主界面（含 SFTP 双栏）与浅色设置弹窗视觉正常
- ✅ M8 release 重新打包（`npm run tauri build` 1 分 06 秒）：`ferrossh-desktop.exe`（33 MB）、NSIS `FerroSSH_0.1.0_x64-setup.exe`（6.46 MiB）、MSI `FerroSSH_0.1.0_x64_en-US.msi`（9.78 MiB）、便携 zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip`（9.5 MB）；release CDP 冒烟 6/6 PASS（`http://tauri.localhost/` 加载、默认深色切浅色并持久化、双击会话直连、SFTP 双栏 + 权限列 + `pushd` 后端监视器跟随 + 面包屑手动暂停、右键菜单复制当前路径、零 JS 报错）
- ✅ 私钥权限提示：`private_key_permission_warning` 在 Unix 上检测 `mode & 0o077 != 0`（Windows 返回 `None`），CLI 连接时打印 `[warn]`
- ✅ 桌面端打包（`npm run tauri build`，`x86_64-pc-windows-gnu` release 构建约 4 分 12 秒，含 `tauri-plugin-single-instance`）：产出 `target/release/ferrossh-desktop.exe`（34.1 MB）、NSIS 安装包 `target/release/bundle/nsis/FerroSSH_0.1.0_x64-setup.exe`（6.42 MiB）与 MSI `target/release/bundle/msi/FerroSSH_0.1.0_x64_en-US.msi`（9.71 MiB）；`bash scripts/package-portable.sh` 生成 `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip`（9.84 MB，含 exe 与 README.txt）
- ✅ release 可执行文件冒烟（CDP 连接 WebView2，加载内嵌前端 `http://tauri.localhost/`，16/16 PASS）：侧栏加载已保存会话与编辑 / 导出按钮；新建弹窗 12 个输入控件、编辑弹窗 11 个输入控件且有「保存修改」；导出弹窗 2 个格式单选、`session_export_profiles` 返回 1；真实主机 `203.0.113.10` 密码连接成功；SFTP 新建目录 / 重命名 / 删除成功，删除非空目录显示中文错误「删除目录失败：服务端拒绝操作（目录可能非空、目标已存在或无权限）」；刷新后恢复未连接占位标签，重新连接替换占位标签仍为 1 个标签；全程零 JS 报错
- ✅ 依赖策略：`bash scripts/deny.sh`（cargo-deny 0.22.3，离线使用本地 advisory-db 镜像）通过 —— `advisories ok, bans ok, licenses ok, sources ok`（新增 `tauri-plugin-single-instance` 后许可证与来源检查仍通过；因 Cargo.lock 解析到未缓存的 Linux 依赖 `zbus 5.19.0` / `async-executor 1.14.1`，先执行一次 `cargo fetch` 补齐缓存）
- ✅ M9–M11 debug 联调（CDP 驱动真实 WebView2，共 91 项断言全部 PASS，全程零 JS 报错）：
  - Part1（47/47）：首次启动生成全部默认配置文件与示例主题；设置弹窗 17 项（配置目录、主题下拉、搜索过滤、浅色切换、字体滑杆、单项重置、Nord 自定义主题 `--bg=#2e3440` 与写入 `settings.json`）；外部修改 `settings.json` 热加载 7 项（浅色、提示、保留手写注释、终端配色、隐藏文件、字体、恢复默认）；主题导入 / 应用 / 删除 5 项；命令面板 38 条命令、模糊搜索与执行、快速打开（搜索会话 / 直连 `demo@203.0.113.10:22` 预填弹窗 / 取消）8 项；快捷键弹窗录制 `Ctrl+Alt+9`、冲突检测、重置、触发 9 项；
  - Part2（40/40）：外部写入 `tasks.json` 热加载 + 双击会话连接真实主机 `demo@203.0.113.10` + 登录任务自动执行（终端输出 `M9TASK-42` / `M9TASK-DONE` 截图确认）；字体缩放 `Ctrl+=` / `Ctrl+0` 与右键菜单 9 项；标签双击重命名（同步 `restore.label` 与 `state.json`）、固定 / 取消固定、拖拽排序、`Ctrl+Tab` / `Ctrl+Shift+Tab`、`▾` 溢出列表、下拉切换 12 项；命令面板切换 SFTP 面板与跟随开关 3 项；工作区保存（`workspaces/m9-test.json`）/ 弹窗列表 / 打开后替换标签并自动连接两个会话且聚焦首个标签 / 删除 5 项；通知中心计数 / 列表 / 清空 2 项；`Ctrl+W` 关闭标签与关闭其他标签 2 项；截图确认深 / 浅色设置弹窗、命令面板、快捷键弹窗、工作区弹窗、通知弹层、SFTP 并排布局视觉正常；
  - Part3（`--workspace`）：以 `--workspace m9-restart` 启动后恢复标签并自动连接、通知「已打开工作区」、删除工作区（4/4 PASS）；以不存在的 `--workspace no-such-ws` 启动时提示「未找到工作区」且无 JS 报错；
- ✅ M9–M11 release 重新打包（`npm run tauri build` 2 分 14 秒）：`ferrossh-desktop.exe`（34.4 MB）、NSIS `FerroSSH_0.1.0_x64-setup.exe`（6.51 MiB）、MSI `FerroSSH_0.1.0_x64_en-US.msi`（9.86 MiB）、便携 zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip`（9.99 MB）；release CDP 冒烟 12/12 PASS（`FERROSSH_HOME` 独立配置目录下生成全部默认文件、默认深色、状态栏、命令面板 38 条、浅色切换写盘、Nord 自定义主题、外部修改热加载、工作区空状态、快速打开直连真实主机成功、零 JS 报错，截图确认浅色界面与终端正常）
- ✅ 侧栏可拖动分隔线（M9–M11 追加）：`sidebarWidth` 设置（默认 280，范围 180–520，`settings.json` 模板与 Schema 已同步，`appconfig` 单测新增 1 条校验 Schema 合法性 → 共 39 条单测）；重新打包 release（2 分 02 秒，exe 34.4 MB / NSIS 6.51 MiB / MSI 9.86 MiB / 便携 zip 9.99 MB），release CDP 验证 4/4 PASS（新默认模板与 Schema 含 `sidebarWidth`、拖动分隔线写入 `settings.json`、双击复位、零 JS 报错）；debug CDP 验证 13 项通过：拖动分隔线侧栏宽度随鼠标位移变化并写入 `settings.json.sidebarWidth`、拖动中 `sidebar-resizing` 状态类、工作区宽度联动、双击复位 280、键盘 `←` / `→` 微调与 `Home` 复位、拖动范围夹取 180–520、设置弹窗「侧栏宽度」行与搜索「侧栏」过滤、刷新后宽度保持、零 JS 报错；截图确认分隔线悬停高亮与布局正常
- ✅ 项目全面更名为 **FerroSSH**（不迁移旧数据）：全局替换 35 个文件 —— crate `ferrossh-desktop`（lib `ferrossh_desktop_lib`）/ CLI `ferrossh-cli`、bundle id `com.ferrossh.desktop`、`productName` 与窗口标题 `FerroSSH`、配置目录 `~/.ferrossh`、便携目录 `ferrossh-data`、环境变量 `FERROSSH_HOME` / `FERROSSH_NO_SINGLE_INSTANCE`、钥匙串服务名 `FerroSSH`、前端事件前缀 `ferrossh-*` 与旧 localStorage 键前缀 `ferrossh.*`、设置模板 / Schema / 导出文件注释、CI 与打包脚本、文档；旧 `~/.rustssh` 与旧钥匙串 `rustssh` 条目保留但不读取；`ssh-core` 39 单测 + 9 e2e 全绿、clippy / fmt 通过、CLI `ferrossh-cli --help` 名称正确、前端 72 模块构建通过；release 重新打包（2 分 17 秒）：`target/release/ferrossh-desktop.exe`（34.4 MB）、NSIS `FerroSSH_0.1.0_x64-setup.exe`（6.51 MiB）、MSI `FerroSSH_0.1.0_x64_en-US.msi`（9.86 MiB）、便携 zip `dist-portable/FerroSSH-0.1.0-windows-x64-portable.zip`（9.99 MB）；release CDP 冒烟 10/10 PASS（内嵌前端、窗口标题 / 品牌 / 版本 `FerroSSH`、新配置目录生成默认文件、模板与 Schema 品牌及 `sidebarWidth`、状态栏、命令面板 38 条、侧栏拖动写盘、设置弹窗显示新配置目录、未创建 `~/.ferrossh` 且旧 `~/.rustssh` 未被触碰、零 JS 报错），截图确认品牌与布局正常
- ⚠️ 未做：安装包双击 / 静默安装实测（避免改动本机系统）；代码签名与自动更新未接入（见「打包与发布」）

## 许可证

本项目采用 [MIT License](LICENSE) 开源。
