# Rust SSH 客户端 · MVP 细化方案

> 定位：**Rust 原生 + Tauri 轻量壳 + 会话管理与 SFTP 一体化 + 开源可审计** 的跨平台 SSH 客户端。
> 不追求 MobaXterm 的功能广度（X Server / RDP / VNC / 本地 Cygwin Shell），把"SSH 会话体验"和"凭据安全"做到最好。

---

## 1. 边界：做什么，不做什么

| 做（MVP 范围内） | 不做（或后续通过外部程序兜底） |
|---|---|
| 读取 `~/.ssh/config`，多标签 SSH 终端 | 自研 X Server（工作量等于一个独立项目） |
| 密码 / 私钥认证，known_hosts 校验（TOFU） | RDP / VNC（可后续调用 `mstsc` / FreeRDP） |
| 交互式 Shell（PTY）+ 单条命令执行 | Cygwin 式本地 Shell（Windows 上用 WSL / PowerShell） |
| SFTP 侧栏：列目录、上传、下载、拖拽 | 插件系统（等有真实用户需求再说） |
| 本地 / 远程 / 动态端口转发、多会话同时发送 | 宏录制 / 会话编排（v2） |
| 会话导入导出（含 MobaXterm 格式） | 团队协作 / 云同步（差异化阶段） |

---

## 2. 模块拆解

### 2.1 Rust 侧（本仓库已实现的部分标 ✅）

| 模块 | 位置 | 职责 | 优先级 | 验收标准 |
|---|---|---|---|---|
| 配置解析 | `crates/ssh-core/src/config.rs` ✅ | 解析 `~/.ssh/config`：Host 多别名、通配符、`HostName/User/Port/IdentityFile/ProxyJump`，首值优先 | P0 | 单测覆盖精确匹配、通配符、首值优先、`=` 语法 |
| 会话与认证 | `crates/ssh-core/src/session.rs` ✅ | russh 连接、密码 / 私钥 / 加密私钥口令 / ssh-agent 认证、主机密钥指纹回调、`exec`、交互式 PTY Shell | P0 | 能连 OpenSSH 8/9；错误密码返回 `SshError::Auth`；指纹可展示 |
| SFTP | `crates/ssh-core/src/sftp.rs` ✅ | 复用 SSH 连接的 SFTP 子系统：列目录、路径规范化、文件大小、64KB 分块流式上传 / 下载（带进度回调）、新建目录、重命名、删除（文件 / 空目录）、SFTP 状态码中文错误映射 | P0 | 1GB 文件流式传输内存稳定 |
| 主机密钥校验 | `crates/ssh-core/src/known_hosts.rs` ✅ | TOFU：首次记录指纹，后续比对，不一致则阻断并提示 | P0 | 篡改服务端密钥时连接被拒绝并给出指纹对比（已带 3 条单测） |
| 凭据存储 | `crates/ssh-core/src/secrets.rs` ✅ | 系统钥匙串存取密码；`zeroize` 清理内存（主密码派生与本地加密库仍待做） | P0 | 磁盘上无明文密码；日志无凭据 |
| 端口转发 | `crates/ssh-core/src/forward.rs` ✅ | local / remote / dynamic(SOCKS5)，`ForwardHandle` 管理生命周期，`-L` 监听本地转发、`-R` 由 `ClientHandler::server_channel_open_forwarded_tcpip` 路由、`-D` 最小 SOCKS5（无认证 CONNECT） | P1 | `ssh -L` 等价功能可用（e2e 已覆盖 `-L` / `-D`） |
| 跳板机 | `crates/ssh-core/src/jump.rs` ✅ | 解析 `ProxyJump` / `--jump`（多跳、ssh config 别名），逐跳经 `direct-tcpip` + `connect_stream` 链式建连，每跳都走 known_hosts 校验 | P1 | 两跳、三跳场景可用（e2e 已覆盖单跳代理） |
| 保存的会话与导入导出 | `crates/ssh-core/src/profiles.rs` ✅ / `src/import/` ✅ / `src/export.rs` ✅ | `SessionProfile` / `AuthRef` 存于 `~/.ferrossh/sessions.json`（原子写入、绝不存明文密码）；解析 MobaXterm `MobaXterm.ini` 的 `[Bookmarks*]` 段（主机 / 端口 / 用户 / 分组 / 私钥 / 跳板机），不导入 `Pass`，按 名称+主机+端口+用户 去重；导出 ssh config（别名去重、含空白加引号）与 MobaXterm 书签（`%XX` 编码），两种格式均不导出密码 / 口令 | P1 | 导入 20 条会话不丢字段（已用单测 + CLI 样例验证；密码 / 口令需首次连接补录） |
| Tauri 桥接 | `apps/desktop/src-tauri` ✅ | 把 `ssh-core` 包装成 24 个 IPC command + 5 个事件；`Arc<SshSession>` 共享会话，Shell 泵、SFTP、cwd 监视器、端口转发各自开通道，会话结束时自动清理转发；`tauri-plugin-single-instance` 保证单实例并支持命令行参数打开 | P0 | 前端能建连、收数据、发键盘输入、resize、SFTP 传文件与管理、管理端口转发、编辑导出会话 |
| 审计日志 | 待补 | 记录连接、命令、文件传输事件（脱敏） | P2 | 日志可导出，不含密码 |

### 2.2 前端侧（Tauri + xterm.js）

| 模块 | 职责 | 优先级 |
|---|---|---|
| 终端视图 | xterm.js 挂载、`FitAddon` 自适应、`WebLinksAddon`、`SearchAddon`、`WebglAddon`（大输出性能） | P0 |
| 会话侧栏 | 读 `ssh_list_hosts` + 「我的会话」，分组、搜索、最近连接置顶、编辑 / 删除 / 导入 / 导出（已实现） | P0 |
| 连接弹窗 | 密码 / 私钥 / 私钥口令 / ssh-agent / 跳板机 / 分组、首次连接指纹确认、错误展示、编辑已有会话时「保存修改」（已实现） | P0 |
| 标签页 / 分屏 | 多会话切换，分屏并排显示两个会话（v1，已实现） | P0 / P1 |
| 终端内搜索 | `SearchAddon` + 搜索条：`Ctrl+Shift+F` 打开，Enter / Shift+Enter 上下跳转，`Aa` 区分大小写（已实现） | P1 |
| 广播输入 | 一个开关把当前终端输入同时写入所有已连接会话（已实现） | P1 |
| 快捷片段 | 常用命令列表（localStorage 持久化），点击发送、支持追加回车、可增删（已实现） | P1 |
| 端口转发 UI | 转发管理弹窗：`-L` / `-R` / `-D` 启动、列表展示实际端口、停止（已实现） | P1 |
| SFTP 面板 | 侧栏文件树、单击选中 / 双击进入 / 双击下载、跟随终端目录（`cd` 解析 + OSC 7）、另存为下载、文件对话框 / 拖拽上传、进度条、新建目录 / 重命名 / 删除（已实现） | P1（已实现） |
| 重启恢复 | 标签连接参数存 `localStorage`（不含密码 / 口令），重启后以未连接占位标签呈现，一键重新连接并替换占位标签（已实现） | P1（已实现） |
| 状态管理 | 会话状态、标签状态（用 Zustand 或框架自带 store 即可） | P0 |

---

## 3. 工程结构

```
FerroSSH/
├── Cargo.toml                  # workspace
├── crates/
│   ├── ssh-core/               # 纯 Rust 能力层，不依赖 UI ✅
│   │   ├── src/{lib,config,session,sftp,error,known_hosts,secrets,forward,jump,profiles,export}.rs
│   │   └── src/import/mobaxterm.rs
│   └── ssh-cli/                # 验证 core 的 CLI demo ✅
│       └── src/main.rs
├── apps/
│   └── desktop/                # Tauri 2 应用 ✅
│       ├── src/                # 前端（Vite + TS + xterm.js）
│       └── src-tauri/          # Rust 壳，依赖 ssh-core
└── docs/
    └── mvp-plan.md             # 本文件
```

分层原则：`ssh-core` 不依赖任何 UI 框架，Tauri command 只做参数拼装、事件转发和错误转换，方便以后换 egui 或做 headless 服务端。

---

## 4. 核心数据模型

```rust
// ssh-core 已有
pub struct ResolvedHost {
    pub alias: String,            // 用户输入的别名
    pub hostname: String,         // 真实主机
    pub user: Option<String>,
    pub port: u16,                // 默认 22
    pub identity_files: Vec<PathBuf>,
    pub proxy_jump: Option<String>,
}

pub enum Auth {
    Password(String),
    PrivateKey { path: PathBuf, passphrase: Option<String> },
    Agent { sock: Option<PathBuf> },   // None = 自动探测（SSH_AUTH_SOCK / OpenSSH 管道 / Pageant）
}

// 已实现（profiles.rs）：持久化的会话配置（与 ~/.ssh/config 解耦，UI 自己管理）
// 存储于 ~/.ferrossh/sessions.json（{ version: 1, profiles: [...] }），临时文件 + rename 原子写入
pub struct SessionProfile {
    pub id: String,               // UUID；upsert 时空值自动生成
    pub name: String,             // 显示名；空值回退 user@host
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: AuthRef,            // 只存引用：Keychain 条目名 / 私钥路径 / Agent，绝不存明文
    pub group: Option<String>,    // 分组路径（MobaXterm SubRep，如 prod/web）
    pub color_tag: Option<String>,
    pub jump: Option<String>,     // 跳板机规格，多跳用逗号分隔
    pub source: Option<String>,   // 来源（如 mobaxterm）
    pub password_required: bool,  // 需要用户补录密码 / 口令
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AuthRef {
    Keychain { entry: String },   // 密码存系统钥匙串，空 entry 规范化为 user@host:port
    PrivateKey { path: String },  // 加密私钥口令不落盘，连接时询问
    Agent,                        // 使用 ssh-agent
}
```

前端（TypeScript）对应类型由 Tauri 的 `serde` 序列化自动映射，保持字段名 `snake_case` 或统一用 `#[serde(rename_all = "camelCase")]`。

---

## 5. Cargo 依赖清单

### 5.1 已在用（`crates/`）

| crate | 版本 | 用途 | 备注 |
|---|---|---|---|
| `russh` | 0.66 | SSH 协议（客户端/服务端，tokio 异步） | API 迭代较快，升级前先看 CHANGELOG；所有用法收敛在 `ssh-core` 内 |
| `russh-sftp` | 4.0 | SFTP 客户端 | 复用 russh 的 `ChannelStream`，无需再开 TCP |
| `tokio` | 1 | 异步运行时 | features：`rt-multi-thread, macros, io-std, io-util, net, time, sync, fs` |
| `thiserror` | 2 | 错误类型派生 | 只在 `ssh-core` 用，上层用 `anyhow` 也行 |
| `serde` / `serde_json` | 1 | 会话配置持久化、导入摘要、IPC 序列化 | 已在用（`profiles.rs` / `import/mobaxterm.rs` / Tauri） |
| `uuid` | 1 | 会话 ID、测试临时目录 | 已在用 |
| `zeroize` | 1 | 密码、私钥口令内存清零 | 已在用（`secrets.rs`） |
| `clap` | 4 | CLI 参数解析（仅 demo） | 桌面端不需要 |
| `crossterm` | 0.28 | CLI 交互式 Shell 的 raw mode | 桌面端不需要 |

### 5.2 后续要加（按里程碑）

| crate | 版本 | 里程碑 | 用途 |
|---|---|---|---|
| `serde` / `serde_json` | 1 | M1/M2 | 会话配置持久化、IPC 序列化 |
| `keyring` | 3 | M2 | Windows Credential Manager / macOS Keychain / Linux Secret Service |
| `argon2` | 0.5 | M2 | 主密码派生（若做本地加密库） |
| `chacha20poly1305` | 0.10 | M2 | 本地加密存储（或直接用 `age`） |
| `zeroize` | 1 | M2 | 密码、私钥内存清零 |
| `directories` | 6 | M2 | 跨平台配置/数据目录 |
| `uuid` | 1 | M2 | 会话 ID |
| `base64` | 0.22 | M1 | 终端数据经 IPC 传输（比 `Vec<u8>` 的 JSON 数组更省） |
| `tracing` + `tracing-subscriber` | 0.1 / 0.3 | M1 | 结构化日志（必须脱敏） |
| `tauri` | 2 | M1 | 桌面壳、IPC、窗口管理 |
| `tauri-plugin-dialog` | 2 | M3 | 选私钥文件、选本地保存路径 |
| `tauri-plugin-opener` | 2 | M3 | 打开下载目录、外链 |
| `tauri-plugin-store` | 2 | M2 | 轻量设置存储（也可自己写 JSON） |
| `tauri-plugin-single-instance` | 2 | M6（已用） | 单实例，再次启动时聚焦已有窗口 |
| `rpassword` | 7 | 可选 | CLI 密码输入不回显 |
| `indicatif` | 0.17 | 可选 | CLI 传输进度条 |
| `ssh2-config` | 0.6 | 可选 | 当自研 config 解析不够用时替换（先别急着引） |
| `openssh` / 直接 `Command::new("ssh")` | — | 可选 | 极端兼容场景（FIDO2、证书、复杂跳板）走系统 ssh 兜底 |
| `alacritty_terminal` / `wezterm-term` | — | 可选 | 若放弃 xterm.js 走原生渲染时才需要 |

### 5.3 前端依赖（`apps/desktop`）

| 包 | 用途 |
|---|---|
| `@tauri-apps/api` ^2 | IPC、事件监听、窗口 |
| `@xterm/xterm` ^5.5 | 终端模拟器核心 |
| `@xterm/addon-fit` | 容器尺寸自适应，配合 `ssh_resize` |
| `@xterm/addon-web-links` | URL 可点击 |
| `@xterm/addon-search` | 终端内搜索（MobaXterm 用户高频功能） |
| `@xterm/addon-webgl` | WebGL 渲染，大输出不卡 |
| `vite` + `typescript` + React/Svelte | 前端工程 |
| `zustand`（或框架自带状态） | 会话 / 标签页状态 |
| `tailwindcss`（可选） | 样式 |

---

## 6. Tauri IPC 接口设计

### 6.1 Commands（前端 → Rust）

| 命令 | 入参 | 返回 | 说明 |
|---|---|---|---|
| `ssh_list_hosts` | — | `HostSummary[]` | 读取 `~/.ssh/config` 的别名与解析结果（含 `proxyJump`） |
| `ssh_connect` | `{ host, port, user, password, identityPath, passphrase, useAgent, agentSock, trustHostKey, savePassword, jump, profileId }` | `{ sessionId, fingerprint }` | 建立会话（`jump` 支持跳板机链，`profileId` 用于更新会话 `lastUsedAt`）；密码只在这一次 IPC 中出现，不落盘；失败 reject `ConnectError` |
| `ssh_write` | `{ session_id, data_base64 }` | `()` | 键盘输入写入远端 |
| `ssh_resize` | `{ session_id, cols, rows }` | `()` | 窗口变化时调用 `window_change` |
| `ssh_disconnect` | `{ session_id }` | `()` | 主动断开并停止该会话的转发 |
| `sftp_list` | `{ session_id, path }` | `FileEntry[]` | 列远端目录 |
| `sftp_download` | `{ session_id, remote, local }` | `u64` | 下载 |
| `sftp_upload` | `{ session_id, local, remote }` | `u64` | 上传 |
| `forward_start` | `{ session_id, kind, bind_host, bind_port, target_host, target_port }` | `ForwardInfo` | 启动 `-L` / `-R` / `-D` 转发，`bind_port=0` 自动分配 |
| `forward_stop` | `{ forward_id }` | `()` | 停止转发并释放端口 |
| `forward_list` | — | `ForwardInfo[]` | 列出运行中的转发 |
| `session_profiles_list` | — | `SessionProfile[]` | 读取 `~/.ferrossh/sessions.json` |
| `session_profile_save` | `{ profile }` | `SessionProfile` | 新增 / 更新会话（空 id 生成 UUID、`createdAt` 自动补齐、钥匙串条目规范化） |
| `session_profile_delete` | `{ id }` | `()` | 删除会话（不删除钥匙串密码） |
| `session_import_mobaxterm` | `{ path }` | `{ source, total, imported, skipped, passwordRequired }` | 解析 `MobaXterm.ini` 并合并到会话文件（去重、不导入 `Pass`） |
| `session_export_profiles` | `{ format, path }` | `usize` | 导出全部保存的会话到 `path`（`ssh-config` 或 `mobaxterm`，不含密码 / 口令），返回导出条数 |
| `sftp_mkdir` | `{ sessionId, path }` | `()` | 在远端新建单层目录 |
| `sftp_delete` | `{ sessionId, path, isDir }` | `()` | 删除远端文件或空目录 |
| `sftp_rename` | `{ sessionId, from, to }` | `()` | 重命名 / 移动远端文件或目录 |
| `sftp_delete_recursive` | `{ sessionId, path }` | `u64` | 递归删除远端文件或目录（拒绝删除 `/`），返回删除条目总数 |
| `local_list_dir` | `{ path }` | `LocalListing` | 列本地目录（`path` 为 null 时返回系统下载目录或用户主目录） |
| `take_launch_target` | — | `OpenTarget \| null` | 取走首次启动命令行携带的连接目标（取一次后清空） |
| `take_launch_workspace` | — | `string \| null` | 取走首次启动命令行 `--workspace <名称>` 指定的工作区名（取一次后清空） |
| `config_load` | `{ legacy: LegacyConfig \| null }` | `ConfigSnapshot` | 确保配置目录与默认文件存在（含迁移旧 localStorage），返回全部配置快照 |
| `config_save_settings` | `{ settings }` | `()` | 合并保留未知字段并原子写入 `settings.json`（排序、注释头、`$schema`） |
| `config_save_state` | `{ state }` | `()` | 原子写入 `state.json` |
| `config_save_snippets` / `config_save_keybindings` / `config_save_tasks` | 对应结构 | `()` | 校验并原子写入对应文件 |
| `config_save_theme` / `config_import_theme_file` / `config_delete_theme` | 主题对象 / 文件路径 / 主题 id | `ThemeFile[]` / `()` | 保存 / 导入 / 删除 `themes/*.json` |
| `config_save_workspace` | `{ name, tabs, file? }` | `WorkspaceSummary` | 保存工作区到 `workspaces/<名称>.json` |
| `config_load_workspace` | `{ file }` | `WorkspaceDoc` | 读取工作区 |
| `config_delete_workspace` | `{ file }` | `()` | 删除工作区文件（拒绝路径穿越） |
| `config_open` | `{ kind }` | `()` | 用系统默认程序 / 文件管理器打开配置项 |

### 6.2 Events（Rust → 前端）

| 事件 | payload | 说明 |
|---|---|---|
| `ssh://data` | `{ session_id, data_base64 }` | 终端输出；按 16–64KB 或 16ms 批量推送，避免逐字节 IPC |
| `ssh://closed` | `{ session_id, reason }` | 连接断开 / 远端退出 |
| `ssh://cwd` | `{ sessionId, path }` | 远端登录 shell 当前目录变化（后端 `/proc/<pid>/cwd` 或 `lsof` 监视器） |
| `cli://open` | `{ user, host, port }` | 单实例第二次启动带命令行参数时转发给主实例 |
| `ssh://hostkey` | `{ session_id, fingerprint }` | 首次连接时让用户确认指纹（也可在 `ssh_connect` 里同步确认） |
| `sftp://progress` | `{ session_id, transfer_id, done, total }` | 传输进度 |
| `config://changed` | `string[]` | 配置目录中变化的文件相对路径（900ms 轮询 mtime / 大小），前端防抖后热加载 |
| `cli://workspace` | `string` | 单实例第二次启动带 `--workspace` 时转发给主实例 |

### 6.3 Rust 侧桥接骨架（示意）

```rust
struct SessionEntry {
    tx: tokio::sync::mpsc::Sender<Vec<u8>>, // 写往远端
    handle: tokio::task::JoinHandle<()>,
}

#[tauri::command]
async fn ssh_connect(
    app: tauri::AppHandle,
    state: tauri::State<'_, Mutex<HashMap<String, SessionEntry>>>,
    req: ConnectRequest,
) -> Result<ConnectResponse, String> {
    let session = SshSession::connect(&req.into()).await.map_err(|e| e.to_string())?;
    let session_id = Uuid::new_v4().to_string();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(256);

    let app_handle = app.clone();
    let id = session_id.clone();
    tokio::spawn(async move {
        // 把远端输出批量转发为 ssh://data 事件
        // 同时把 rx 收到的键盘输入写入 channel
        let _ = app_handle.emit("ssh://data", DataEvent { session_id: id, data_base64: String::new() });
    });

    state.lock().unwrap().insert(session_id.clone(), SessionEntry { tx, handle: tokio::spawn(async {}) });
    Ok(ConnectResponse { session_id, fingerprint: session.host_key_fingerprint().to_string() })
}
```

> 实现提示：M1 已在 `ssh-core` 中补上 `SshSession::open_shell(term, cols, rows) -> (ShellReader, ShellWriter)`，把通道拆成读 / 写两半（底层是 `Channel::split()`）。Tauri 层用 `tokio::select!` 分别驱动 `ShellReader::next_event`（远端输出 → `ssh://data`）和 `mpsc::Receiver<WriterMsg>`（键盘输入 / resize / 关闭 → `ShellWriter`），两半互不借用。实际实现见 `apps/desktop/src-tauri/src/lib.rs` 的 `pump_shell`。

---

## 7. 里程碑与验收

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| **M0 脚手架** | workspace、`ssh-core`、`ssh-cli` demo | `cargo test` 全绿；`list / exec / ls / shell` 能连真实主机 |
| **M1 桌面终端** | Tauri 2 壳 + xterm.js 单标签；`ssh_connect/write/resize` | 能在终端里正常跑 `vim`、`tmux`、`htop`；resize 无花屏 |
| **M2 会话管理** | 读 `~/.ssh/config`、会话侧栏、known_hosts TOFU 弹窗、钥匙串存密码 | 首次连接弹指纹确认；重启应用密码不丢且磁盘无明文 |
| **M3 SFTP 面板** | 列目录、拖拽上传下载、进度条、分块流式传输 | 传 1GB 文件内存占用稳定；中文/空格文件名正常 |
| **M4 效率功能** | 分屏、搜索、多会话同时发送、快捷片段、端口转发 | 同时给 3 台机器发命令；`-L` 转发可用 |
| **M5 发布** | 会话导入（MobaXterm）+ 保存的会话 ✅、安装包（NSIS / MSI）、便携版、代码签名与自动更新待补 | Windows 安装包 / 便携版可启动；导入后会话在侧栏可见，填入密码即可连接 |
| **M6 体验增强** | 单实例 ✅、会话编辑 / 分组 / 最近连接置顶 ✅、导出 ssh config 与 MobaXterm ✅、重启恢复上次标签 ✅、SFTP 新建目录 / 重命名 / 删除 ✅ | 再次启动不产生第二窗口；重启后未关闭的标签以占位形式恢复并可一键重连；SFTP 可建目录、改名、删除空目录 |
| **M7 终端目录跟随 / SFTP 双击交互** | 键入 `cd` 解析 ✅、OSC 7 ✅、SFTP 单击选中 / 双击进入·下载 / `..` 返回 ✅、跟随开关与持久化 ✅ | 终端 `cd` 后 SFTP 自动切换；双击目录进入、双击文件下载 |
| **M8 主题设置 / SFTP P0-P1 / 侧栏增强** | 深色 / 浅色 / 跟随系统 + 6 套终端配色 ✅、SFTP 右键菜单 / 多选批量递归删除 / 权限时间列 / 隐藏文件 / 面包屑 / 收藏 / 直接下载 / 双栏 / 跟随暂停恢复 / cwd 删除回退 / `cd 到这里` ✅、分组树折叠 / 拖拽排序 / 颜色标签 / 双击直连 ✅、单实例命令行参数 ✅ | 设置即时生效并持久化；递归删除确认框显示条目数；`pushd` 等场景目录跟随生效；双击会话免弹窗直连；`ferrossh-desktop.exe user@host` 弹出预填连接框 |

---

## 8. 安全清单（P0，不可妥协）

- [x] 密码只存系统钥匙串（`keyring`：Windows Credential Manager / macOS Keychain / Secret Service），配置文件不存明文密码。私钥口令同样不落盘（仅单次连接使用）。
- [x] 读出的密码用 `zeroize::Zeroizing<String>` 包裹，离开作用域自动清零。
- [x] 日志、崩溃报告、IPC 错误信息里**禁止出现**密码、私钥、完整终端输出。（已审计：无 tracing 日志；CLI 仅输出 `user@host:port`、密钥路径、agent 套接字与错误；`SshError` 各变体不含密码 / 口令；桌面端仅保存会话失败时 `console.warn` 错误文本）
- [x] 主机密钥：握手后、认证前校验；首次连接展示 SHA256 指纹由用户确认；之后写入 `~/.ferrossh/known_hosts`；不一致直接拒绝并给出新旧指纹对比。
- [x] 私钥文件权限检查（Unix 下 0600，过宽时警告）：`ssh_core::private_key_permission_warning(path)` 在 Unix 上检测 `mode & 0o077 != 0`，CLI 连接时打印警告（不阻止连接）；Windows 由 ACL 管理，不做检查。
- [x] `cargo audit` 进 CI（`.github/workflows/ci.yml` 的 `audit` job；本机用 `scripts/audit.sh` 走 advisory-db 镜像）；依赖锁定 `Cargo.lock`。
- [x] `cargo deny` 进 CI（`deny` job + 根目录 `deny.toml` + `scripts/deny.sh`）：许可证白名单、禁止通配版本、未知 registry / git 拒绝、重复版本 warn、安全公告（忽略 3 条 Linux secret-service 传递依赖的 unmaintained 公告）。
- [x] Tauri 开启 CSP，`capabilities` 最小化（仅 `core:default` + `dialog:default`）。
- [ ] 安装包代码签名（Windows Authenticode / macOS notarization）：需要 EV / OV 代码签名证书，`tauri.conf.json` 的 `bundle.windows.certificateThumbprint` + 环境变量 `TAURI_SIGNING_PRIVATE_KEY` 方案见 README「打包与发布」。

---

## 9. 测试矩阵

| 类别 | 用例 | 工具 |
|---|---|---|
| 单测 | config 解析（已有 6 条）、glob 匹配、路径展开 | `cargo test` |
| 集成 | 真实 OpenSSH 8/9（docker `linuxserver/openssh-server`）：密码、ed25519、RSA、错误密码、keyboard-interactive | `cargo test --ignored` + docker compose |
| 终端兼容 | `vim`、`tmux`、`htop`、`less`、`top`；256 色 / 真彩色；中文宽字符；IME 输入；括号粘贴；窗口 resize | 手工 + Playwright（Tauri WebView 可调试） |
| 性能 | `cat` 10MB 日志不卡顿；输入延迟；SFTP 1GB 传输内存曲线 | 手工基准 + `webgl` addon |
| 异常 | 连接中断、网络抖动、远端强制断开、keepalive、错误主机密钥 | 集成测试 + `tc netem` |
| 安全 | 配置解析 fuzz、日志脱敏检查、known_hosts 篡改场景 | `cargo-fuzz` + 人工审计 |
| 平台 | Windows 10/11、macOS（Intel/ARM）、Linux；高 DPI 缩放 | CI + 真机 |

---

## 10. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| `russh` API 迭代快（0.54 → 0.66 有签名变化） | 升级成本 | 锁定精确版本；所有调用收敛在 `ssh-core`；升级前跑集成测试 |
| 终端模拟兼容性（CJK、IME、tmux、全屏） | 体验差、用户流失 | 直接用 xterm.js，不自研 VT 解析；建立终端回归用例 |
| 大输出卡顿 | 卡死 | 输出批量推送（16ms 合并）+ `@xterm/addon-webgl`；SFTP 改分块流式（64KB 块 + 背压） |
| 主机密钥校验做错 | 中间人攻击 | 复用 `russh::keys::known_hosts` 模块或严格 TOFU；写专门测试 |
| 凭据泄漏 | 严重安全事故 | keyring + zeroize + 日志脱敏 + 代码审计 |
| 与系统 `ssh` 行为差异（ProxyJump、FIDO2、证书） | 高级用户不可用 | 预留"使用系统 ssh"兜底通道；优先覆盖 90% 常见场景 |
| Windows 打包 / 签名 | 分发受阻 | M5 提前准备证书；提供便携 zip 作为过渡 |
| 功能蔓延（想对标 MobaXterm 全部功能） | 永远发不出 MVP | 严格按里程碑验收，X11/RDP 明确不做 |

---

## 11. 当前进度与下一步

> 项目已由 `rustssh` 全面更名为 **FerroSSH**（产品名 / 窗口标题 / 安装包 / exe 与 CLI 名 / crate `ferrossh-desktop` / bundle id `com.ferrossh.desktop` / 配置目录 `~/.ferrossh` / 便携目录 `ferrossh-data` / 环境变量 `FERROSSH_HOME` 与 `FERROSSH_NO_SINGLE_INSTANCE` / 钥匙串服务名 `FerroSSH` / 前端事件前缀 `ferrossh-*`）；按用户选择**不迁移旧数据**：旧 `~/.rustssh` 配置与旧钥匙串 `rustssh` 条目不会被读取。

**已完成**：
- **M0**：workspace + `ssh-core`（config / session / sftp / error）+ `ssh-cli`（`list / exec / ls / shell`），含 6 条 config 解析单测
- **M1 主体**：`apps/desktop`（Tauri 2 + React + TypeScript + xterm.js）
  - `src-tauri/src/lib.rs`：6 个 command（`ssh_list_hosts / ssh_connect / ssh_start_shell / ssh_write / ssh_resize / ssh_disconnect`）+ 2 个事件（`ssh://data / ssh://closed`）+ `pump_shell` 后台泵
  - 前端：侧栏读取 `~/.ssh/config`、连接弹窗（密码 / 私钥 / 主机密钥开关）、多标签终端、FitAddon 自适应、WebGL 渲染回退、状态栏展示主机密钥指纹
  - `ssh-core` 新增 `open_shell()` 返回 `ShellReader` / `ShellWriter`
  - 图标已生成（`scripts/gen-icons.mjs`，纯 Node 手写 PNG/ICO）
  - 前端 `tsc` 类型检查与 `vite build` 已通过

- **M2 主体**：主机密钥校验与凭据存储
  - `ssh-core/src/known_hosts.rs`：`KnownHosts`（`~/.ferrossh/known_hosts`，`host:port SHA256:...`）、`HostKeyStatus`（Match / Unknown / Mismatch）、`HostKeyPolicy`（Strict / TrustAndRecord / AcceptAny），带 3 条单测
  - `ssh-core/src/secrets.rs`：基于 `keyring` 3 的 `save_password / load_password / delete_password`，账户键为 `user@host:port`，读出值用 `Zeroizing<String>` 包裹
  - `SshSession::connect` 改为握手后、**发送认证信息前**按策略校验指纹，未知/不一致直接断开并返回 `SshError::HostKeyUnknown` / `HostKeyMismatch`
  - CLI：首次连接交互式确认指纹并写入 known_hosts；支持从钥匙串读取密码、`--save-password`、`--insecure`（测试用）
  - Tauri：`ConnectError` 结构化错误（`hostKeyUnknown` / `hostKeyMismatch` / `other`）；`ssh_connect` 支持 `trustHostKey`、`savePassword`、钥匙串读取；新增 `ssh_forget_password`
  - 前端：新增 `HostKeyDialog` 指纹确认弹窗，`ConnectDialog` 改为「保存密码到钥匙串」选项，`App` 处理 TOFU 重试与指纹不一致报错
  - 前端 `tsc` 与 `vite build` 已通过（51 个模块）

- **M3 主体**：SFTP 文件面板
  - `ssh-core/src/sftp.rs`：`download_with_progress` / `upload_with_progress`（64KB 分块流式 + 进度回调）、`canonicalize`、`file_size`
  - 会话共享改为 `Arc<SshSession>`：Shell 泵任务与 SFTP command 复用同一条已认证连接、各开独立通道；SFTP 客户端懒加载并缓存（`get_sftp`）
  - Tauri：新增 `sftp_list` / `sftp_download` / `sftp_upload` 三个 command 与 `sftp://progress` 事件（每 512KB 或完成时推送）；接入 `tauri-plugin-dialog`（capability 加 `dialog:default`）
  - 前端：新增 `SftpPanel.tsx`（目录导航、`..` 返回上级、文件大小、另存为下载、文件对话框多选上传、窗口拖拽上传、进度条），标签栏加 `SFTP` 开关，`.workspace-body` 改为左右布局
  - 前端 `tsc` 与 `vite build` 已通过（57 个模块）

- **工具链落地与编译验证（本机，全部装在 D 盘）**：
  - Rust `1.100.1`（`x86_64-pc-windows-gnu`）装在 `D:\rust\rustup` + `D:\rust\cargo`，C 编译器用 `D:\tools\mingw64`（MinGW-w64 UCRT 16.2.0）；`CARGO_HOME/config.toml` 配置 `rsproxy.cn` 稀疏索引镜像（直连 `static.rust-lang.org` 只有 ~12KB/s）
  - `russh` 从默认 `aws-lc-rs` 切换为 `ring` 后端，避免 Windows 上额外依赖 cmake / NASM
  - `cargo check -p ssh-core` / `cargo check -p ssh-cli` 一次通过；`cargo test -p ssh-core` 9 条单测全绿
  - 新增 `crates/ssh-core/tests/e2e.rs`：进程内 russh 服务端端到端测试 4 条全绿（TOFU 未知→信任→匹配→篡改拒绝、错误密码拒绝、exec、交互式 Shell 双向收发）
  - `cargo check -p ferrossh-desktop` 通过（修复 `lib.rs` 会话清理处 MutexGuard 借用生命周期 1 处编译错误）
  - `cargo build -p ferrossh-desktop` 通过：`[lib] crate-type` 从 `["staticlib","cdylib","rlib"]` 改为 `["rlib"]`（MinGW ld 对 DLL 自动导出全部符号，依赖一多就报 `export ordinal too large`；桌面端不需要 cdylib），产出 `target/debug/ferrossh-desktop.exe`（链接时有一条非致命的 `.rsrc merge failure` 警告）
  - 新增 `scripts/dev-env.sh`：一键 `source` 设置 `RUSTUP_HOME / CARGO_HOME / PATH`

- **M4 主体**：效率功能
  - `ssh-core/src/forward.rs`：`start_forward` + `ForwardHandle`（`stop()` / drop 即停止并释放端口）；本地转发 `-L`（TcpListener + `direct-tcpip` + `copy_bidirectional`）、远程转发 `-R`（`tcpip_forward` + `ClientHandler::server_channel_open_forwarded_tcpip` 经路由任务连到本机目标）、动态转发 `-D`（最小 SOCKS5：无认证、CONNECT、IPv4 / 域名 / IPv6，域名交给远端解析）
  - `ssh-core/src/jump.rs`：`resolve_jumps` 解析 `ProxyJump` / `--jump`（`[user@]host[:port]`、逗号多跳、ssh config 别名）；`SshSession::connect` 逐跳经 `direct-tcpip` + `client::connect_stream` 建立连接，每跳都做 known_hosts 校验（跳板机指纹未知同样返回 `HostKeyUnknown`，端口为跳板机端口）
  - Tauri：新增 `forward_start` / `forward_stop` / `forward_list`；`ssh_connect` 支持 `jump`；`ssh_list_hosts` 返回 `proxyJump`；会话断开 / 退出时 `stop_session_forwards` 自动停止该会话名下的转发
  - 前端：`TerminalPane` 接入 `Ctrl+Shift+F` 终端内搜索条（SearchAddon，Enter / Shift+Enter / Esc / 区分大小写）与广播输入；`App` 支持分屏（并排两个面板、焦点切换、标签与分屏互换）、广播开关、快捷片段（localStorage 持久化、增删、发送）、`ForwardDialog`（-L / -R / -D 启动、列表、停止）；`ConnectDialog` 增加跳板机字段（从 ssh config 预填）
  - 样式修复：分屏时给 `.terminals` 加 `min-width: 0; overflow: hidden`、分屏面板 `flex: 1 1 0; width: 0; overflow: hidden`，避免 xterm 固定像素宽度把分屏容器撑到上万像素并触发页面横向滚动
  - CLI：新增 `--jump` 与 `forward` 子命令（`-L/-R/-D` 可重复，Ctrl+C 结束）；未传 `--jump` 时自动使用 ssh config 的 `ProxyJump`
  - 验证：`ssh-core` 13 单测 + 7 条 e2e（新增 `-L`、`-D`、跳板机 3 条）全绿；前端 `tsc && vite build` 通过（58 模块）；真实主机验证 `-L` / `-D` / `-R` / `--jump` / ssh config 别名 ProxyJump 全部通过；CDP 驱动桌面端验证搜索、分屏、广播、片段、转发弹窗全通过且零 JS 报错

- **认证增强（M4.5）**：加密私钥口令 / ssh-agent / `cargo audit` CI
  - `ssh-core/src/error.rs`：新增 `PrivateKeyEncrypted { path }`、`PrivateKeyDecrypt { path, reason }`、`Agent(String)`
  - `ssh-core/src/session.rs`：`Auth::Agent { sock: Option<PathBuf> }`；`authenticate_with_agent` 用 `AgentClient::request_identities` + `authenticate_publickey_with` / `authenticate_certificate_with` 逐个身份尝试（服务器拒绝或 agent 拒绝签名继续下一个，全部签名失败返回 `Agent` 错误）；`connect_agent` 自动探测（Unix `SSH_AUTH_SOCK`；Windows `SSH_AUTH_SOCK` 管道 → `\\.\pipe\openssh-ssh-agent` → Pageant，并把 Pageant 惰性连接失败归一为「未找到可用的 ssh-agent」）；`map_key_error` 细分私钥错误；新增 `private_key_needs_passphrase(path)` 与 `unlock_private_key(path, passphrase)` 供上层提前询问 / 本地校验口令
  - `ssh-core/src/jump.rs`：跳板机的 `IdentityFile` 若是加密私钥，自动改用 `Auth::Agent { sock: None }`（跳板机没有口令输入入口），并加单测
  - 测试夹具：`crates/ssh-core/tests/fixtures/user_ed25519`（未加密）与 `user_ed25519_encrypted`（口令 `test-passphrase`）及对应 `.pub`；`TestServer` 增加 `auth_publickey` 校验；e2e 新增 2 条：加密私钥（缺口令 / 错口令 / 正确口令 + 未加密私钥）、进程内 ssh-agent（Windows 命名管道 / Unix socket + `futures::stream::unfold`，含空 agent 与不可达 agent 报错）
  - Tauri：`ConnectRequest` 增加 `passphrase` / `useAgent` / `agentSock`；认证优先级 agent > 私钥 > 密码 > 钥匙串；`map_connect_error` 把私钥口令类错误映射成中文提示
  - 前端：`ConnectDialog` 新增「私钥口令」密码框与「使用 ssh-agent 认证」复选框（勾选后展开 agent 套接字 / 命名管道输入框）；`App` 透传新字段
  - CLI：新增 `--passphrase` / `--agent` / `--agent-sock`；加密私钥未给口令时交互式询问（crossterm raw mode 只回显 `*`，非终端退化为按行读取，本地解锁失败最多重试 3 次）；密码询问同样改为不回显
  - CI：新增 `.github/workflows/ci.yml`（fmt / clippy `-D warnings` / test / CLI 检查 / Windows 桌面端后端检查 / 前端构建 / `cargo audit`）；本机新增 `scripts/audit.sh`（GitHub 不可达时用 gitcode 的 advisory-db 镜像到 `D:/rust/advisory-db`）
  - 验证：`ssh-core` 14 单测 + 9 e2e 全绿；`cargo fmt --check`、`cargo clippy --all-targets -D warnings` 通过；`cargo audit`（0 漏洞，3 条 Linux secret-service 传递依赖 unmaintained 警告）；真实主机验证 `--agent` 无 agent 报错、加密私钥正确口令解锁后进入认证阶段；CDP 驱动桌面端验证新字段、三类错误提示与密码连接回归（终端显示 Ubuntu 欢迎语与提示符）

- **M5（会话管理 / 导入 / 打包）**：保存的会话、MobaXterm 导入、安装包与便携版
  - `ssh-core/src/profiles.rs`：`SessionProfile` / `AuthRef`（`Keychain { entry }` / `PrivateKey { path }` / `Agent`，无明文密码字段）、`SessionStore`（`~/.ferrossh/sessions.json`，`{ version, profiles }`，临时文件 + rename 原子写入，损坏时报错不覆盖）、`upsert`（空 id 生成 UUID、`createdAt` 补齐、空名称回退 `user@host`、空钥匙串条目回退 `user@host:port`、按 id 更新保留 `createdAt` / `lastUsedAt`）、`remove` / `touch`；6 条单测
  - `ssh-core/src/import/mobaxterm.rs`：`parse_mobaxterm_ini`（`[Bookmarks*]` 段：`SessionName` / `Host` / `Port` / `UserName` / `SubRep` / `PrivateKey` / `RemoteCommand` / `ProxyJump` / `GatewayHost` 等；忽略未知键；去引号 + `%XX` 解码；UTF-8（BOM）/ UTF-16 LE/BE / ANSI 宽松解码；缺 `Host` 跳过）、`import_mobaxterm_into`（按 名称+主机+端口+用户 去重，不导入 `Pass`，返回 `ImportSummary`）、`import_mobaxterm_file`；4 条单测
  - `ssh-core/src/session.rs`：新增 `private_key_permission_warning(path)`（Unix 上 `mode & 0o077 != 0` 返回提示，Windows 返回 `None`）
  - CLI：新增 `sessions list` / `sessions import-mobaxterm <path>` / `sessions delete <id>` 与全局 `--sessions-file`；连接私钥时打印权限警告
  - Tauri：新增 `session_profiles_list` / `session_profile_save` / `session_profile_delete` / `session_import_mobaxterm`（共 17 个 command）；`ConnectRequest` 增加 `profileId`，连接成功后更新 `lastUsedAt`，保存密码成功时清除 `passwordRequired`
  - 前端：侧栏改为「我的会话」+「SSH 配置」双分区并共用搜索框；「导入 MobaXterm」走系统文件对话框并在侧栏显示摘要；会话项显示名称 / 分组 / `user@host:port` / 需补录提示 / 删除按钮；点击会话预填连接弹窗并显示提示；`ConnectDialog` 新增「连接成功后保存为会话」；`types.ts` 增加 `AuthRef / SessionProfile / ImportSummary`
  - 依赖策略：根目录 `deny.toml`（许可证白名单、来源限制、通配版本拒绝 + `allow-wildcard-paths`、重复版本 warn、安全公告忽略 3 条 Linux secret-service unmaintained）、`scripts/deny.sh`（离线使用本地 advisory-db 镜像）、CI 新增 `deny` job；三个 workspace crate 加 `publish = false`；本机 cargo-deny 0.22.3 验证 `advisories ok, bans ok, licenses ok, sources ok`
  - 打包：`scripts/package-portable.sh` 生成便携 zip；`npm run tauri build` 产出 NSIS 安装包（6.38 MiB）、MSI（9.66 MiB）与 release exe（33.9 MB）；release exe 通过 CDP 冒烟（内嵌前端加载、会话列表与连接弹窗正常）
  - 验证：`ssh-core` 24 单测 + 9 e2e 全绿；`cargo fmt --check`、`cargo clippy --all-targets -D warnings` 通过；CLI 导入样例（3 条会话、2 条需补录密码、重复导入全部跳过、JSON 无 `Pass`）；桌面端 CDP 20/20 PASS（导入 3 条会话、提示、真实主机 `203.0.113.10` 密码连接成功、保存会话、删除、搜索、零 JS 报错）

- **M6（体验增强 / 单实例 / 导出 / 恢复 / SFTP 文件管理）**：
  - `ssh-core/src/sftp.rs`：新增 `create_dir` / `remove_file` / `remove_dir` / `rename` / `delete(path, is_dir)`，新增 `map_op_error` 把 SFTP 状态码（不存在 / 权限不足 / Failure / 不支持 / 连接断开 / 超时）翻译成中文错误；1 条单测
  - `ssh-core/src/export.rs`：`export_ssh_config`（`Host` 块、别名清洗与去重、含空白值加引号）与 `export_mobaxterm_ini`（`[Bookmarks*]`、`SubRep`、`%XX` 编码、不写 `Pass`）；2 条单测（含用 `SshConfig::parse` 与 `parse_mobaxterm_ini` 回解析校验）
  - CLI：`sessions export --format ssh-config|mobaxterm [--output <path>]`
  - Tauri：新增 `sftp_mkdir` / `sftp_delete` / `sftp_rename` / `session_export_profiles`（共 21 个 command）；接入 `tauri-plugin-single-instance`（重复启动聚焦已有窗口并退出）
  - 前端：`ExportDialog.tsx`（ssh config / MobaXterm 单选 + 另存为 + 导出）；`ConnectDialog` 增加「分组」输入与编辑已有会话时的「保存修改」；`SessionSidebar` 改为「导入 / 导出」按钮、会话项增加 `✎` 编辑、`最近` 标签与 `上次连接` 提示、按 `lastUsedAt` 置顶排序；`SftpPanel` 增加「新建目录」、行内 `✎` 重命名与 `×` 删除（确认弹层、空目录限制、错误提示）；`App` 实现标签持久化（`localStorage` key `ferrossh.tabs.v1`，清空密码 / 口令 / 一次性字段，最多 20 个）与重启恢复占位标签（`.restored-pane` + 「重新连接」替换占位标签，pending 标签禁用分屏 / 广播 / 片段 / 转发 / SFTP）
  - 验证：`ssh-core` 27 单测 + 9 e2e 全绿；`cargo fmt --check`、`cargo clippy --all-targets -D warnings` 通过；前端 `tsc && vite build` 通过（59 模块）；CLI 导出双格式往返验证；桌面端 CDP 52/52 PASS（排序与最近标签、编辑并保存分组、导出弹窗与导出命令、真实主机连接、SFTP 新建目录 / 重命名 / 删除空目录 / 拒绝删除非空目录、`localStorage` 无敏感字段、刷新后占位标签与重新连接替换、关闭标签清空恢复信息、零 JS 报错）；单实例重复启动 0 秒退出

- **M7（终端目录跟随 / SFTP 双击交互）**：
  - 前端 `src/cwd.ts`：`normalizeRemotePath`（折叠 `//` / `.` / `..`）、`resolveCdTarget`（从键入的一行命令解析 `cd` 目标：绝对 / 相对 / `..` / `~` / 无参数回 home / `cd x && ...`；变量、通配、转义、`cd -` 返回 null）、`parseOsc7`（解析 `file://host/path` 并解码）
  - `TerminalPane`：新增 `homeDir` / `cwd` / `onCwd` props；`onData` 里跟踪键入行（处理退格、Ctrl+U/Ctrl+C、ESC 转义序列）识别 `cd` 并上报目录；`term.parser.registerOscHandler(7, ...)` 支持 shell 主动上报；`App` 的 `Tab` 增加 `cwd` / `home`（SFTP 首次解析家目录回填，供 `cd ~` 展开）
  - `SftpPanel`：单击选中（`.selected`）、双击目录进入 / 双击文件下载 / 双击 `..` 返回上级；行内操作按钮 `onDoubleClick` 阻止冒泡，弹层打开后 350ms 内忽略遮罩点击避免「双击按钮打开即关」；顶部新增「跟随」开关（`aria-pressed`，状态存 `localStorage` key `ferrossh.sftp.follow.v1`），开启时终端目录变化自动 `load(followPath)`，重新开启立即对齐，SFTP 手动导航不改终端 cwd；首次挂载若已有终端目录则直接打开该目录并另行探测家目录
  - 验证：前端 `tsc && vite build` 通过（60 模块）；CDP 28/28 PASS（`cd /tmp`、`cd ..`、`cd var`、`cd log`、`cd`、`cd ~`、`cd /usr && ls`、`cd /tmp; pwd`、`cd -` 忽略、OSC 7 → `/var`；单击选中、双击进入/返回、双击行内按钮不误触发；跟随开关关闭/开启与 localStorage 持久化；零 JS 报错）；release 重新打包并冒烟

- **M8（主题设置 / SFTP P0-P1 / 侧栏增强 / 双击直连 / 命令行参数）**：
  - `ssh-core/src/sftp.rs`：`FileEntry` 增加 `mode: Option<u32>`（权限位 `& 0o7777`）与 `modified`；新增 `delete_recursive(path) -> Result<u64>`（先递归删目录内容再删目录，文件直接删，返回条目数；符号链接按文件删除不跟随）
  - `ssh-core/src/session.rs`：新增 `watch_shell_cwd<F: FnMut(&str)>`：先用一次 `exec` 轮询探测（按 `SSH_CONNECTION` 匹配同一连接下、父进程为 `sshd` 的登录 shell 进程，最多约 6 秒等待进程出现），再用独立 exec 通道每 0.4s 读取 `/proc/<pid>/cwd`（Linux）或 `lsof`（macOS），变化时回调；远端不支持时静默返回，由前端 `cd` 解析 / OSC 7 兜底
  - Tauri（`apps/desktop/src-tauri/src/lib.rs`，共 24 个 command + 5 个事件）：新增 `sftp_delete_recursive`（拒绝 `/`）、`local_list_dir`（本地目录 / 系统下载目录 / 主目录）、`take_launch_target`；`SftpEntryDto` 增加 `mode` / `modified`；`ssh_start_shell` 同时 spawn cwd 监视器并推送 `ssh://cwd`；`parse_open_target` 解析命令行 `[user@]host[:port]` 与 `ssh://...`，冷启动写 `pending_open`，单实例二次启动通过 `cli://open` 事件转发（不写 `pending_open`，避免页面重载重复弹窗）
  - 前端新增 `settings.ts`（`Settings` / `loadSettings` / `saveSettings` / `resolveTheme` / 6 套终端配色 + `auto` / `terminalThemeFor`）、`colors.ts`（8 种颜色标签）、`SettingsDialog.tsx`（主题、终端配色、下载方式与目录、隐藏文件、双栏、恢复默认）；`TerminalPane` 接收 `terminalScheme` / `resolvedTheme` 并动态更新 xterm 主题、监听 `ssh://cwd`；`ConnectDialog` 增加颜色标签色块；`App` 接入设置状态与主题（`document.documentElement.dataset.theme` + `matchMedia` 跟随系统）、侧栏回调（双击直连 / 拖拽排序 / 设置入口）、SFTP 回调（`onCdInTerminal`）、启动参数与 `cli://open`
  - `SessionSidebar` 重写：按 `/` 分段的分组树（折叠状态持久化 `ferrossh.groups.collapsed.v1`）、HTML5 拖拽排序与跨组移动（顺序持久化 `ferrossh.profiles.order.v1`）、颜色圆点、`lastUsedAt` 最大者显示「最近」、230ms 单击延迟与双击直连、底部「⚙ 设置」
  - `SftpPanel` 重写：右键菜单（文件 / 目录 / 空白）、Ctrl/Shift 多选与「删除所选 (N)」、递归删除确认前统计条目数、权限 / 修改时间列、隐藏文件开关、可点击面包屑、收藏夹（`ferrossh.sftp.favorites.v1`）、双击直接下载到目录（另存为 / 固定目录）、本地 / 远端双栏（本地列表、进入目录、双击或选中上传）、手动导航自动暂停跟随（「已暂停·恢复跟随」）、cwd 不存在回退上级并提示、「cd 到这里」、复制路径 / 文件名
  - `styles.css`：新增 `:root[data-theme="light"]` 变量与浅色适配、设置弹窗、色块、分组树、拖拽态、侧栏底部、SFTP 双栏 / 面包屑 / 右键菜单 / 权限时间列样式
  - 验证：前端 `tsc && vite build` 通过；`ssh-core` 27 单测 + 9 e2e 全绿；debug CDP 32/32 PASS（主题切换与持久化、设置项、分组折叠与持久化、颜色标签、拖拽排序与持久化、SFTP 右键菜单 / 多选批量递归删除计数 / 权限时间列 / 隐藏文件 / 面包屑 / 收藏 / 直接下载 / 双栏上传 / 跟随暂停恢复 / `pushd` 后端监视器 / cwd 删除回退 / cd 到这里、双击直连、单实例命令行参数、零 JS 报错）；release 重新打包并冒烟 6/6 PASS

- **M9–M11（文件化配置 / 命令面板与快捷键 / 标签页与终端增强 / 主题与工作区 / 登录任务 / 通知中心）**：
  - `ssh-core/src/config.rs`：新增 `portable_data_dir()`（exe 同目录 `ferrossh-data/`）与 `config_dir()`（`FERROSSH_HOME` > 便携模式 > `~/.ferrossh`）；`profiles.rs` / `known_hosts.rs` 的默认路径改用 `config_dir()`
  - `ssh-core/src/appconfig.rs`（新增，含 11 条单测）：JSONC 解析（`strip_jsonc` 去 `//`、`/* */` 注释与尾逗号，空文件视为 `Null`）、原子写（临时文件 + rename）、默认模板（`settings.json` / `settings.schema.json` / `keybindings.json` / `snippets.json` / `tasks.json` / 示例主题 `nord.json`）、`ConfigSnapshot`、`ensure_defaults_in`、`load_snapshot_in`、`load_or_migrate`（旧 localStorage 迁移）、`save_settings_in`（合并保留未知字段、按 key 排序、注释头 + `$schema`）、`save_state_in` / `save_snippets_in` / `save_keybindings_in`（校验 key/command 非空）/ `save_tasks_in`、`list_themes_in` / `import_theme_value_in` / `import_theme_file_in` / `delete_theme_in`（校验 base 与颜色为字符串、同名覆盖、重名追加 `-2`）、`sanitize_workspace_file` / `validate_workspace_file` / `list_workspaces_in` / `save_workspace_in` / `load_workspace_in` / `delete_workspace_in`（防 `/` `\` `..`）、`config_signature`（相对路径 → (mtime ns, len)）
  - Tauri（`lib.rs`，共 38 个 command + 7 个事件）：新增 `config_load` / `config_save_settings` / `config_save_state` / `config_save_snippets` / `config_save_keybindings` / `config_save_tasks` / `config_save_theme` / `config_import_theme_file` / `config_delete_theme` / `config_save_workspace` / `config_load_workspace` / `config_delete_workspace` / `config_open` / `take_launch_workspace`；`start_config_watcher` 线程每 900ms 比较签名推送 `config://changed`；`parse_workspace_arg` 解析 `--workspace <名称>`（`parse_open_target` 跳过其取值），单实例二次启动推送 `cli://workspace`；`FERROSSH_NO_SINGLE_INSTANCE=1` 可跳过单实例插件（调试 / 自动化测试用）
  - 前端配置层：`config.ts`（类型与 `config_*` 封装、旧 localStorage 读取与清理）、`settings.ts` 重写（`normalizeSettings` 归一化、`applyThemeToDocument` 应用基础主题 + 自定义主题 CSS 变量、`terminalThemeFor` 合并终端配色、`findCustomTheme`、`MIN/MAX_FONT_SIZE`）、`App.tsx` 去掉全部 localStorage 持久化改为 5 个防抖写文件 effect（settings 200ms，其余 250ms），用递归按键排序的 `canonicalJson` 比较快照避免自写触发重载；`onConfigChanged` 忽略仅 `state.json` 的变更并防抖 150ms 重新加载，有变化才提示
  - M10 前端：`keybindings.ts`（默认键位、`normalizeKeyCombo`、`comboFromEvent`、`evalWhen`、`getKeyContext`、`matchBinding`、`displayCombo`）、`fuzzy.ts`（子序列打分）、`CommandPalette.tsx`（分类 / 模糊 / 最近使用 / 禁用项）、`QuickOpen.tsx`（会话 / ssh config / `user@host[:port]` 直连，直连项最高分置顶）、`KeybindingsDialog.tsx`（搜索 / 录制 / 冲突检测 / 重置 / 打开 JSON）、`App` 命令注册表 38 条与全局捕获阶段快捷键；标签页增强：双击重命名（同步 `restore.label`）、右键菜单（重命名 / 固定 / 关闭 / 关闭其他，固定排前且关闭其他保留固定）、HTML5 拖拽排序、`Ctrl+Tab` 按最近使用切换、`▾` 溢出下拉、`Ctrl+W` 关闭；`TerminalPane` 终端右键菜单（复制 / 粘贴 / 全选 / 查找 / 清屏 / 字体放大缩小重置）与字体缩放（`fontSize` prop、`Ctrl+=` / `Ctrl+-` / `Ctrl+0`）
  - M11 前端：`SettingsDialog.tsx` 重写（配置目录与便携徽标、搜索过滤、自定义主题下拉 / 导入 / 删除、终端字体滑杆与 A- / A+、配置文件打开按钮、重新加载配置、单项重置）；`WorkspaceDialog.tsx` / `PromptDialog.tsx`；工作区保存 / 打开（替换标签、自动连接无需补录密码的已保存会话、最后聚焦第一个标签）/ 删除；`--workspace` 启动参数与 `cli://workspace`；登录任务（Shell 就绪回调 `onShellReady` → `runTasksForSession`，按 profiles / 名称 / 主机 / `user@host` / 标题匹配，`delayMs` 后逐条写入，每会话一次，可手动重跑）；状态栏改造（连接状态 / 主机 / cwd / 主题与终端配色 / 配置 / 通知）与通知中心（列表 50 条 + toast 4.5s + 清空）
  - 布局：侧栏右侧新增可拖动分隔线 `.sidebar-resizer`（`sidebarWidth` 设置，默认 280 / 范围 180–520，写入 `settings.json`，`settings.json` 模板与 Schema 同步；拖动时 `.app.sidebar-resizing` 禁止选中并屏蔽工作区指针事件，双击 / `Home` 复位、`←` / `→` 每次微调 16px；设置弹窗新增「侧栏宽度」滑杆与搜索关键词「侧栏」；终端靠既有 `ResizeObserver` 自动 fit）
  - 样式：`styles.css` 追加约 800 行（命令面板、快捷键弹窗、工作区弹窗、输入弹窗、设置新布局、状态栏、通知弹层、toast、标签右键菜单 / 溢出列表 / 重命名 / 固定 / 拖拽态、终端右键菜单、浅色适配）；修复 `.statusbar` 的 `overflow: hidden` 导致通知弹层被裁剪的问题
  - 验证：`ssh-core` 39 单测 + 9 e2e 全绿；`cargo fmt --all -- --check`、`cargo clippy -p ssh-core -p ssh-cli --all-targets -- -D warnings` 通过；前端 `tsc && vite build` 通过（72 模块）；debug 版 CDP 自动化：Part1 47/47 PASS（启动默认文件与设置弹窗 17 项、外部修改 settings.json 热加载 7 项含保留注释、主题导入 / 应用 / 删除 5 项、命令面板与快速打开 8 项、快捷键录制 / 冲突 / 重置 / 触发 9 项）、Part2 40/40 PASS（tasks.json 热加载 + 真实主机 `demo@203.0.113.10` 双击直连 + 登录任务输出 `M9TASK-42` / `M9TASK-DONE`、字体缩放与右键菜单 9 项、标签重命名 / 固定 / 拖拽 / Ctrl+Tab / 溢出列表 / 下拉切换 12 项、SFTP 命令切换跟随 3 项、工作区保存 / 打开自动连接并聚焦首个标签 / 删除 5 项、通知中心 2 项、截图与关闭标签 3 项）、Part3 4/4 PASS（`--workspace m9-restart` 启动恢复标签并自动连接 + 通知 + 删除）与未知工作区参数提示；截图确认深 / 浅色设置弹窗、命令面板、快捷键弹窗、工作区弹窗、通知中心、SFTP 并排布局与终端任务输出正常，全程零 JS 报错
  - 自动化过程中发现并修复：① 写文件后 `savedXxxRef` 用普通 `JSON.stringify` 与后端排序输出不一致导致热加载误判 → 改用 `canonicalJson` 并移除自写时间窗；② 命令面板过滤掉禁用命令导致总数只有 19 → 显示全部并置灰；③ 快速打开直连项排序靠后 → 分数提到 `1_000_000`；④ 双击非当前标签重命名时终端 rAF 抢焦点导致输入框立刻失焦提交 → `TerminalPane` 聚焦前检测 `.tab-rename`；⑤ 通知弹层被 `.statusbar { overflow: hidden }` 裁剪 → 改为 `visible`；⑥ 重命名后的标签在工作区恢复 / 重连时丢失自定义标题 → 重命名同步 `restore.label`；⑦ 工作区自动连接后焦点停在最后一个标签 → 记录首个连接成功会话并在渲染后聚焦

**下一步建议顺序**：
1. 发布收尾：安装包代码签名（Authenticode 证书）、自动更新（Tauri updater + 发布服务器 + 签名密钥，步骤见 README「打包与发布」）。
2. 配置与效率：配置文件从 900ms 轮询升级为文件系统事件（notify）、快捷键支持录制更多键型与鼠标手势 / 多键序列（chord）、应用内自定义主题配色编辑器、工作区可选自动重连与 `--workspace` 支持多个工作区 / 最近工作区菜单。
3. 终端与传输：大输出滚动性能进一步优化、SFTP 断点续传 / 目录递归上传、导入 / 导出时可选保留 `RemoteCommand` 与端口转发规则、终端字体 Ctrl+滚轮缩放、Store 集成真实 ssh-agent 管道的活体验证（本机无 agent 服务）、`~/.ssh/config` 通配符与 `Include` 的更多边界用例。
