//! FerroSSH 桌面端 Tauri 后端：把 ssh-core 包装成 IPC command 与事件。
//!
//! 会话生命周期：
//! 1. `ssh_connect`      建立连接、校验主机密钥、完成认证，返回 sessionId + 指纹；
//! 2. `ssh_start_shell`  打开 PTY Shell，启动后台泵任务，开始推送 `ssh://data`；
//! 3. `ssh_write` / `ssh_resize` 转发键盘输入与窗口尺寸；
//! 4. `ssh_disconnect`   关闭通道并断开连接，任务结束时推送 `ssh://closed`。
//!
//! 会话本体用 `Arc<SshSession>` 共享：Shell 泵任务与 SFTP command 各自打开独立通道，
//! 复用同一条已认证的 SSH 连接，互不阻塞。
//!
//! 主机密钥（TOFU）流程：
//! - 默认使用 `HostKeyPolicy::Strict`，未知指纹时返回 `ConnectError::HostKeyUnknown`，
//!   前端弹出确认框展示指纹；
//! - 用户点击「信任并继续」后带 `trustHostKey: true` 重试，后端用 `TrustAndRecord`
//!   写入 `~/.ferrossh/known_hosts` 并继续认证；
//! - 指纹不一致返回 `ConnectError::HostKeyMismatch`，前端直接报错阻断。

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use ssh_core::appconfig;
use ssh_core::config::{config_dir, SshConfig};
use ssh_core::forward::{start_forward, ForwardHandle, ForwardKind, ForwardSpec};
use ssh_core::known_hosts::{HostKeyPolicy, KnownHosts};
use ssh_core::profiles::{SessionProfile, SessionStore};
use ssh_core::session::{Auth, ConnectOptions, SshSession};
use ssh_core::sftp::{SftpClient, TransferControl};
use ssh_core::{ImportSummary, ShellEvent, ShellReader, ShellWriter, SshError};

/// 进度事件的最小间隔（字节），避免小文件刷屏。
const PROGRESS_STEP: u64 = 512 * 1024;

/// 终端输出批量合并：累计到 16ms 或 64KB（先到者）就推送一次 `ssh://data`，
/// 避免 `cat` 大文件 / `yes` 这类高输出场景产生 IPC 风暴。
const OUTPUT_FLUSH_INTERVAL: Duration = Duration::from_millis(16);
const OUTPUT_FLUSH_BYTES: usize = 64 * 1024;

/// 全局会话表。`Mutex` 只做短暂加锁，绝不跨 await 持有。
#[derive(Default)]
pub struct AppState {
    sessions: Mutex<HashMap<String, SessionEntry>>,
    forwards: Mutex<HashMap<String, ForwardEntry>>,
    /// 进行中的 SFTP 传输取消标志（key 为前端传入的传输任务 id）
    transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// 首次启动时命令行里带的 `[user@]host[:port]`，由前端启动后取走
    pending_open: Mutex<Option<OpenTarget>>,
    /// 首次启动时命令行里带的 `--workspace <名称>`，由前端启动后取走
    pending_workspace: Mutex<Option<String>>,
}

/// 一条运行中的端口转发（归属某个会话，会话结束 / 断开时一并停止）。
struct ForwardEntry {
    session_id: String,
    info: ForwardInfoDto,
    handle: Option<ForwardHandle>,
}

struct SessionEntry {
    /// 已认证会话（Arc 共享：Shell 泵与 SFTP 各开各的通道）
    session: Option<Arc<SshSession>>,
    /// Shell 启动后用于向后台任务发送写入指令。
    tx: Option<mpsc::Sender<WriterMsg>>,
    /// 懒加载的 SFTP 会话（首次使用时打开，随会话一起释放）
    sftp: Option<Arc<SftpClient>>,
}

enum WriterMsg {
    Data(Vec<u8>),
    Resize(u32, u32),
    Close,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSummary {
    alias: String,
    hostname: String,
    user: Option<String>,
    port: u16,
    /// `~/.ssh/config` 中该主机的 ProxyJump（用于连接弹窗预填）
    proxy_jump: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    host: String,
    port: u16,
    user: String,
    /// 明文密码；留空时尝试从系统钥匙串读取该主机的已保存密码
    password: Option<String>,
    identity_path: Option<String>,
    /// 加密私钥的口令；私钥未加密时留空即可
    #[serde(default)]
    passphrase: Option<String>,
    /// 使用 ssh-agent 认证（优先于私钥与密码）
    #[serde(default)]
    use_agent: bool,
    /// 指定 ssh-agent 套接字 / 命名管道；留空自动探测
    #[serde(default)]
    agent_sock: Option<String>,
    /// true 表示用户已确认未知的主机密钥，本次连接将其写入 known_hosts
    #[serde(default)]
    trust_host_key: bool,
    /// 认证成功后将密码保存到系统钥匙串
    #[serde(default)]
    save_password: bool,
    /// 跳板机（ProxyJump）：`[user@]host[:port]`，多跳用逗号分隔，可用 ssh config 别名
    #[serde(default)]
    jump: Option<String>,
    /// 来自「我的会话」的会话 id；连接成功后更新 lastUsedAt（若本次保存了密码还会清除「需补录密码」标记）
    #[serde(default)]
    profile_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResponse {
    session_id: String,
    fingerprint: String,
}

/// 建连阶段的结构化错误，前端按 `kind` 分支处理。
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ConnectError {
    HostKeyUnknown {
        host: String,
        port: u16,
        fingerprint: String,
    },
    HostKeyMismatch {
        host: String,
        port: u16,
        expected: String,
        actual: String,
    },
    Other {
        message: String,
    },
}

impl ConnectError {
    fn other(message: impl Into<String>) -> Self {
        Self::Other {
            message: message.into(),
        }
    }
}

fn map_connect_error(err: SshError) -> ConnectError {
    match err {
        SshError::HostKeyUnknown {
            host,
            port,
            fingerprint,
        } => ConnectError::HostKeyUnknown {
            host,
            port,
            fingerprint,
        },
        SshError::HostKeyMismatch {
            host,
            port,
            expected,
            actual,
        } => ConnectError::HostKeyMismatch {
            host,
            port,
            expected,
            actual,
        },
        SshError::PrivateKeyEncrypted { path } => ConnectError::other(format!(
            "私钥 {path} 已加密，请在「私钥口令」中填写口令后重试"
        )),
        SshError::PrivateKeyDecrypt { path, reason } => {
            ConnectError::other(format!("私钥口令错误或无法解密 {path}：{reason}"))
        }
        other => ConnectError::other(other.to_string()),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartShellRequest {
    session_id: String,
    cols: u32,
    rows: u32,
    term: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataEvent {
    session_id: String,
    data_base64: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClosedEvent {
    session_id: String,
    reason: String,
}

/// 远端 shell 当前目录变化事件（`ssh://cwd`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CwdEvent {
    session_id: String,
    path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntryDto {
    name: String,
    is_dir: bool,
    size: u64,
    /// 权限位（Unix mode & 0o7777）
    mode: Option<u32>,
    /// 修改时间（Unix 秒）
    modified: Option<i64>,
}

/// 本地目录项（双栏 SFTP 的本地侧）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntryDto {
    name: String,
    is_dir: bool,
    size: u64,
    modified: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalListingDto {
    path: String,
    parent: Option<String>,
    entries: Vec<LocalEntryDto>,
}

/// 命令行 / URL scheme 传入的连接目标。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTarget {
    user: Option<String>,
    host: String,
    port: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpListingDto {
    /// 规范化后的当前目录（绝对路径）
    path: String,
    entries: Vec<SftpEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SftpProgressEvent {
    session_id: String,
    direction: String,
    name: String,
    done: u64,
    total: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStartRequest {
    session_id: String,
    /// "local" | "remote" | "dynamic"
    kind: String,
    #[serde(default)]
    bind_host: String,
    bind_port: u16,
    #[serde(default)]
    target_host: String,
    #[serde(default)]
    target_port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInfoDto {
    id: String,
    session_id: String,
    kind: String,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
}

/// 读取 `~/.ssh/config`，返回可供侧栏展示的主机别名列表。
#[tauri::command]
fn ssh_list_hosts() -> Result<Vec<HostSummary>, String> {
    let cfg = SshConfig::load_default().map_err(|e| e.to_string())?;
    let hosts = cfg
        .host_aliases()
        .into_iter()
        .map(|alias| {
            let resolved = cfg.resolve(&alias);
            HostSummary {
                alias,
                hostname: resolved.hostname,
                user: resolved.user,
                port: resolved.port,
                proxy_jump: resolved.proxy_jump,
            }
        })
        .collect();
    Ok(hosts)
}

/// 建立 SSH 连接、校验主机密钥并完成认证（此时还没有打开 Shell 通道）。
#[tauri::command]
async fn ssh_connect(
    state: State<'_, AppState>,
    req: ConnectRequest,
) -> Result<ConnectResponse, ConnectError> {
    let host = req.host.trim().to_string();
    let user = req.user.trim().to_string();
    let account = ssh_core::account_key(&user, &host, req.port);

    // 认证方式：ssh-agent > 私钥 > 显式密码 > 钥匙串已保存密码
    let identity_path = req
        .identity_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty());
    let explicit_password = req
        .password
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(str::to_string);
    let passphrase = req
        .passphrase
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(str::to_string);
    let agent_sock = req
        .agent_sock
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(Into::into);

    let auth = if req.use_agent {
        Auth::Agent { sock: agent_sock }
    } else if let Some(path) = identity_path {
        Auth::PrivateKey {
            path: path.into(),
            passphrase,
        }
    } else if let Some(password) = explicit_password {
        Auth::Password(password)
    } else {
        // 钥匙串访问是阻塞调用（Linux 可能弹出解锁框），放到阻塞线程池，避免占住 tokio worker
        let saved_password = {
            let account = account.clone();
            tauri::async_runtime::spawn_blocking(move || ssh_core::load_password(&account))
                .await
                .map_err(|e| ConnectError::other(e.to_string()))?
                .map_err(map_connect_error)?
        };
        match saved_password {
            Some(saved) => Auth::Password(saved.to_string()),
            None => {
                return Err(ConnectError::other(
                    "请填写密码、私钥路径，或勾选使用 ssh-agent 认证（系统钥匙串中没有该主机的已保存密码）",
                ))
            }
        }
    };

    let known_hosts = KnownHosts::load_default();
    let host_key_policy = if req.trust_host_key {
        HostKeyPolicy::TrustAndRecord(known_hosts)
    } else {
        HostKeyPolicy::Strict(known_hosts)
    };

    // 跳板机：解析 [user@]host[:port] / ssh config 别名（凭据取 IdentityFile 或钥匙串密码）
    let jumps = match req
        .jump
        .as_deref()
        .map(str::trim)
        .filter(|spec| !spec.is_empty())
    {
        Some(spec) => {
            let cfg = SshConfig::load_default().map_err(|e| ConnectError::other(e.to_string()))?;
            ssh_core::resolve_jumps(spec, &cfg).map_err(map_connect_error)?
        }
        None => Vec::new(),
    };

    let opts = ConnectOptions {
        host,
        port: req.port,
        user,
        auth,
        host_key_policy,
        jumps,
    };

    let session = SshSession::connect(&opts)
        .await
        .map_err(map_connect_error)?;

    // 认证成功后再落盘密码，避免把错误密码存进钥匙串
    let mut password_saved = false;
    if req.save_password {
        if let Auth::Password(password) = &opts.auth {
            let account = account.clone();
            let password = password.clone();
            password_saved = tauri::async_runtime::spawn_blocking(move || {
                ssh_core::save_password(&account, &password).is_ok()
            })
            .await
            .unwrap_or(false);
        }
    }

    // 会话来自「我的会话」：更新最近使用时间；密码已存入钥匙串时清除补录提示
    if let Some(profile_id) = req
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        // sessions.json 读写放到阻塞线程池
        let profile_id = profile_id.to_string();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            touch_profile(&profile_id, password_saved);
        })
        .await;
    }

    let fingerprint = session.host_key_fingerprint().to_string();
    let session_id = uuid::Uuid::new_v4().to_string();

    {
        let mut map = state
            .sessions
            .lock()
            .map_err(|e| ConnectError::other(e.to_string()))?;
        map.insert(
            session_id.clone(),
            SessionEntry {
                session: Some(Arc::new(session)),
                tx: None,
                sftp: None,
            },
        );
    }

    Ok(ConnectResponse {
        session_id,
        fingerprint,
    })
}

/// 在已认证的会话上打开 PTY Shell，并启动后台泵任务。
#[tauri::command]
async fn ssh_start_shell(
    app: AppHandle,
    state: State<'_, AppState>,
    req: StartShellRequest,
) -> Result<(), String> {
    // 克隆 Arc 共享会话：Shell 通道与 SFTP 通道互不干扰
    let session = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        let entry = map
            .get(&req.session_id)
            .ok_or_else(|| "会话不存在或已断开".to_string())?;
        if entry.tx.is_some() {
            return Err("该会话的 Shell 已经启动过".to_string());
        }
        entry
            .session
            .clone()
            .ok_or_else(|| "会话已断开".to_string())?
    };

    let term = req
        .term
        .clone()
        .unwrap_or_else(|| "xterm-256color".to_string());
    let (reader, writer) = session
        .open_shell(&term, req.cols.max(1), req.rows.max(1))
        .await
        .map_err(|e| e.to_string())?;

    let (tx, rx) = mpsc::channel::<WriterMsg>(512);
    {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(entry) = map.get_mut(&req.session_id) {
            entry.tx = Some(tx);
        }
    }

    let session_id = req.session_id.clone();
    let watcher_app = app.clone();
    let watcher_sid = req.session_id.clone();
    let watcher_session = session.clone();
    tauri::async_runtime::spawn(async move {
        let app_emit = watcher_app.clone();
        let sid = watcher_sid.clone();
        let _ = watcher_session
            .watch_shell_cwd(move |path| {
                let _ = app_emit.emit(
                    "ssh://cwd",
                    CwdEvent {
                        session_id: sid.clone(),
                        path: path.to_string(),
                    },
                );
            })
            .await;
    });

    tauri::async_runtime::spawn(async move {
        pump_shell(app, session_id, session, reader, writer, rx).await;
    });

    Ok(())
}

/// 停止某个会话名下的全部端口转发（会话断开 / 远端退出时调用）。
async fn stop_session_forwards(app: &AppHandle, session_id: &str) {
    let handles: Vec<ForwardHandle> = {
        let state = app.state::<AppState>();
        let Ok(mut map) = state.forwards.lock() else {
            return;
        };
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, entry)| entry.session_id == session_id)
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| map.remove(&id).and_then(|mut entry| entry.handle.take()))
            .collect()
    };
    for handle in handles {
        handle.stop().await;
    }
}

/// 把累积的终端输出合并为一次事件推送（空缓冲直接忽略）。
fn emit_shell_data(app: &AppHandle, session_id: &str, buf: &mut Vec<u8>) {
    if buf.is_empty() {
        return;
    }
    let _ = app.emit(
        "ssh://data",
        DataEvent {
            session_id: session_id.to_string(),
            data_base64: B64.encode(buf.as_slice()),
        },
    );
    buf.clear();
}

/// 等待批量推送的截止时间；未安排刷新时永不就绪（让 `select!` 分支保持禁用）。
async fn wait_flush_deadline(deadline: Option<tokio::time::Instant>) {
    match deadline {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending::<()>().await,
    }
}

/// 后台泵：并发处理"本地 → 远端"的写入指令与"远端 → 本地"的输出事件。
/// 远端输出先在本地缓冲，按 16ms / 64KB 合并后再通过 `ssh://data` 推送给前端。
async fn pump_shell(
    app: AppHandle,
    session_id: String,
    session: Arc<SshSession>,
    mut reader: ShellReader,
    writer: ShellWriter,
    mut rx: mpsc::Receiver<WriterMsg>,
) {
    let mut reason = String::from("连接已关闭");
    let mut pending_out: Vec<u8> = Vec::new();
    let mut flush_at: Option<tokio::time::Instant> = None;

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Some(WriterMsg::Data(bytes)) => {
                        if let Err(err) = writer.write(&bytes).await {
                            reason = err.to_string();
                            break;
                        }
                    }
                    Some(WriterMsg::Resize(cols, rows)) => {
                        let _ = writer.resize(cols, rows).await;
                    }
                    Some(WriterMsg::Close) | None => {
                        let _ = writer.close().await;
                        break;
                    }
                }
            }
            event = reader.next_event() => {
                match event {
                    ShellEvent::Data(bytes) => {
                        pending_out.extend_from_slice(&bytes);
                        if pending_out.len() >= OUTPUT_FLUSH_BYTES {
                            emit_shell_data(&app, &session_id, &mut pending_out);
                            flush_at = None;
                        } else if flush_at.is_none() {
                            flush_at = Some(tokio::time::Instant::now() + OUTPUT_FLUSH_INTERVAL);
                        }
                    }
                    ShellEvent::ExitStatus(code) => {
                        reason = format!("远端进程退出，退出码 {code}");
                    }
                    ShellEvent::Eof => {}
                    ShellEvent::Closed => break,
                }
            }
            _ = wait_flush_deadline(flush_at), if flush_at.is_some() => {
                emit_shell_data(&app, &session_id, &mut pending_out);
                flush_at = None;
            }
        }
    }

    // 退出前把尚未推送的尾部输出刷出去
    emit_shell_data(&app, &session_id, &mut pending_out);

    // 先停掉该会话名下的端口转发，再断开连接
    stop_session_forwards(&app, &session_id).await;
    let _ = session.disconnect().await;

    // 清理会话表，并通知前端
    {
        let state = app.state::<AppState>();
        let removed = state
            .sessions
            .lock()
            .ok()
            .map(|mut map| map.remove(&session_id));
        drop(removed);
    }
    let _ = app.emit("ssh://closed", ClosedEvent { session_id, reason });
}

/// 写入键盘输入（base64 编码，避免 IPC 里出现非 UTF-8 字节）。
#[tauri::command]
async fn ssh_write(
    state: State<'_, AppState>,
    session_id: String,
    data_base64: String,
) -> Result<(), String> {
    let bytes = B64
        .decode(data_base64.as_bytes())
        .map_err(|e| e.to_string())?;

    let tx = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&session_id).and_then(|entry| entry.tx.clone())
    };

    // Shell 尚未就绪或已关闭时静默丢弃，避免前端拿到无意义的错误
    let Some(tx) = tx else {
        return Ok(());
    };

    tx.send(WriterMsg::Data(bytes))
        .await
        .map_err(|_| "会话已关闭".to_string())
}

/// 调整远端 PTY 尺寸。
#[tauri::command]
async fn ssh_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), String> {
    let tx = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        map.get(&session_id).and_then(|entry| entry.tx.clone())
    };

    if let Some(tx) = tx {
        let _ = tx.send(WriterMsg::Resize(cols.max(1), rows.max(1))).await;
    }
    Ok(())
}

/// 主动断开并清理会话。
#[tauri::command]
async fn ssh_disconnect(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    stop_session_forwards(&app, &session_id).await;

    let entry = {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        map.remove(&session_id)
    };

    if let Some(entry) = entry {
        if let Some(tx) = entry.tx {
            let _ = tx.send(WriterMsg::Close).await;
        }
        if let Some(session) = entry.session {
            let _ = session.disconnect().await;
        }
    }
    Ok(())
}

/// 删除系统钥匙串中保存的密码（供前端"忘记密码"使用）。
#[tauri::command]
async fn ssh_forget_password(user: String, host: String, port: u16) -> Result<(), String> {
    let account = ssh_core::account_key(user.trim(), host.trim(), port);
    tauri::async_runtime::spawn_blocking(move || ssh_core::delete_password(&account))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// 获取（或懒加载）某个会话的 SFTP 客户端。
async fn get_sftp(state: &AppState, session_id: &str) -> Result<Arc<SftpClient>, String> {
    let (session, existing) = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        let entry = map
            .get(session_id)
            .ok_or_else(|| "会话不存在或已断开".to_string())?;
        (
            entry
                .session
                .clone()
                .ok_or_else(|| "会话已断开".to_string())?,
            entry.sftp.clone(),
        )
    };

    if let Some(sftp) = existing {
        return Ok(sftp);
    }

    // 打开 SFTP 子系统通道（不持锁跨 await）
    let sftp = Arc::new(session.open_sftp().await.map_err(|e| e.to_string())?);

    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(entry) = map.get_mut(session_id) {
        // 并发首次调用时以先写入的为准
        if let Some(existing) = &entry.sftp {
            return Ok(existing.clone());
        }
        entry.sftp = Some(sftp.clone());
    }
    Ok(sftp)
}

/// 列出远端目录；返回规范化后的绝对路径与条目。
#[tauri::command]
async fn sftp_list(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpListingDto, String> {
    let sftp = get_sftp(&state, &session_id).await?;

    // 规范化失败（例如目录不存在）时退回原始路径，让 list 报出真实错误
    let canonical = sftp
        .canonicalize(&path)
        .await
        .unwrap_or_else(|_| path.clone());

    let entries = sftp.list(&canonical).await.map_err(|e| e.to_string())?;

    Ok(SftpListingDto {
        path: canonical,
        entries: entries
            .into_iter()
            .map(|entry| SftpEntryDto {
                name: entry.name,
                is_dir: entry.is_dir,
                size: entry.size,
                mode: entry.mode,
                modified: entry.modified.and_then(|t| {
                    t.duration_since(std::time::UNIX_EPOCH)
                        .ok()
                        .map(|d| d.as_secs() as i64)
                }),
            })
            .collect(),
    })
}

/// 下载远端文件到本地路径，期间推送 `sftp://progress` 事件。
///
/// `transfer_id` 供 `sftp_cancel` 取消该任务；`rate_limit` 为每秒字节数上限（省略或 0 表示不限速）。
#[tauri::command]
async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote: String,
    local: String,
    transfer_id: Option<String>,
    rate_limit: Option<u64>,
) -> Result<u64, String> {
    let sftp = get_sftp(&state, &session_id).await?;
    let total = sftp.file_size(&remote).await.unwrap_or(0);
    let name = remote
        .rsplit('/')
        .next()
        .unwrap_or(remote.as_str())
        .to_string();

    let flag = Arc::new(AtomicBool::new(false));
    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.insert(id.to_string(), flag.clone());
    }
    let control = TransferControl::new(
        transfer_id.as_ref().map(|_| flag.clone()),
        rate_limit.unwrap_or(0),
    );

    let mut last_emitted = 0u64;
    let result = sftp
        .download_with_control(&remote, Path::new(&local), &control, |done| {
            if done == total || done.saturating_sub(last_emitted) >= PROGRESS_STEP {
                last_emitted = done;
                let _ = app.emit(
                    "sftp://progress",
                    SftpProgressEvent {
                        session_id: session_id.clone(),
                        direction: "download".to_string(),
                        name: name.clone(),
                        done,
                        total,
                    },
                );
            }
        })
        .await;

    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.remove(id);
    }
    let bytes = result.map_err(|e| e.to_string())?;

    let _ = app.emit(
        "sftp://progress",
        SftpProgressEvent {
            session_id,
            direction: "download".to_string(),
            name,
            done: bytes,
            total: bytes.max(total),
        },
    );

    Ok(bytes)
}

/// 上传本地文件到远端路径，期间推送 `sftp://progress` 事件。
///
/// `transfer_id` 供 `sftp_cancel` 取消该任务；`rate_limit` 为每秒字节数上限（省略或 0 表示不限速）。
#[tauri::command]
async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    local: String,
    remote: String,
    transfer_id: Option<String>,
    rate_limit: Option<u64>,
) -> Result<u64, String> {
    let sftp = get_sftp(&state, &session_id).await?;
    let total = tokio::fs::metadata(&local)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    let name = remote
        .rsplit('/')
        .next()
        .unwrap_or(remote.as_str())
        .to_string();

    let flag = Arc::new(AtomicBool::new(false));
    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.insert(id.to_string(), flag.clone());
    }
    let control = TransferControl::new(
        transfer_id.as_ref().map(|_| flag.clone()),
        rate_limit.unwrap_or(0),
    );

    let mut last_emitted = 0u64;
    let result = sftp
        .upload_with_control(Path::new(&local), &remote, &control, |done| {
            if done == total || done.saturating_sub(last_emitted) >= PROGRESS_STEP {
                last_emitted = done;
                let _ = app.emit(
                    "sftp://progress",
                    SftpProgressEvent {
                        session_id: session_id.clone(),
                        direction: "upload".to_string(),
                        name: name.clone(),
                        done,
                        total,
                    },
                );
            }
        })
        .await;

    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.remove(id);
    }
    let bytes = result.map_err(|e| e.to_string())?;

    let _ = app.emit(
        "sftp://progress",
        SftpProgressEvent {
            session_id,
            direction: "upload".to_string(),
            name,
            done: bytes,
            total: bytes.max(total),
        },
    );

    Ok(bytes)
}

/// 取消进行中的 SFTP 传输任务：设置取消标志，传输会在下一个分块边界返回「传输已取消」。
#[tauri::command]
fn sftp_cancel(state: State<'_, AppState>, transfer_id: String) -> Result<bool, String> {
    let map = state.transfers.lock().map_err(|e| e.to_string())?;
    match map.get(&transfer_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// 启动一条端口转发（本地 -L / 远程 -R / 动态 SOCKS5 -D）。
#[tauri::command]
async fn forward_start(
    state: State<'_, AppState>,
    req: ForwardStartRequest,
) -> Result<ForwardInfoDto, String> {
    let kind =
        ForwardKind::parse(&req.kind).ok_or_else(|| format!("不支持的转发类型：{}", req.kind))?;

    let session = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        let entry = map
            .get(&req.session_id)
            .ok_or_else(|| "会话不存在或已断开".to_string())?;
        entry
            .session
            .clone()
            .ok_or_else(|| "会话已断开".to_string())?
    };

    let target_host = req.target_host.trim().to_string();
    if kind != ForwardKind::Dynamic && (target_host.is_empty() || req.target_port == 0) {
        return Err("请填写目标主机与目标端口".to_string());
    }

    let spec = ForwardSpec {
        kind,
        bind_host: req.bind_host.trim().to_string(),
        bind_port: req.bind_port,
        target_host,
        target_port: req.target_port,
    };

    let handle = start_forward(session, spec)
        .await
        .map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let info = ForwardInfoDto {
        id: id.clone(),
        session_id: req.session_id.clone(),
        kind: kind.as_str().to_string(),
        bind_host: handle.bind_host.clone(),
        bind_port: handle.bind_port,
        target_host: handle.target_host.clone(),
        target_port: handle.target_port,
    };

    state.forwards.lock().map_err(|e| e.to_string())?.insert(
        id,
        ForwardEntry {
            session_id: req.session_id,
            info: info.clone(),
            handle: Some(handle),
        },
    );
    Ok(info)
}

/// 停止一条端口转发并释放监听端口。
#[tauri::command]
async fn forward_stop(state: State<'_, AppState>, forward_id: String) -> Result<(), String> {
    let entry = {
        let mut map = state.forwards.lock().map_err(|e| e.to_string())?;
        map.remove(&forward_id)
    };
    if let Some(mut entry) = entry {
        if let Some(handle) = entry.handle.take() {
            handle.stop().await;
        }
    }
    Ok(())
}

/// 列出当前所有运行中的端口转发。
#[tauri::command]
fn forward_list(state: State<'_, AppState>) -> Result<Vec<ForwardInfoDto>, String> {
    let map = state.forwards.lock().map_err(|e| e.to_string())?;
    Ok(map.values().map(|entry| entry.info.clone()).collect())
}

/// 在远端新建目录（单层；父目录需已存在）。
#[tauri::command]
async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("目录路径不能为空".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.create_dir(path).await.map_err(|e| e.to_string())
}

/// 删除远端文件或空目录（非空目录会失败）。
#[tauri::command]
async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("路径不能为空".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.delete(path, is_dir).await.map_err(|e| e.to_string())
}

/// 递归删除远端文件或目录（目录会先删空其中内容），返回删除的条目总数。
#[tauri::command]
async fn sftp_delete_recursive(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<u64, String> {
    let path = path.trim();
    if path.is_empty() || path == "/" {
        return Err("不能删除根目录".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.delete_recursive(path).await.map_err(|e| e.to_string())
}

/// 默认本地目录：系统下载目录（不存在时退回用户主目录）。
fn default_local_dir() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok();
    if let Some(home) = home {
        let downloads = Path::new(&home).join("Downloads");
        if downloads.is_dir() {
            return downloads;
        }
        return std::path::PathBuf::from(home);
    }
    std::path::PathBuf::from(".")
}

/// 列出本地目录（供 SFTP 双栏视图的本地侧使用）；`path` 为空时返回系统下载目录。
#[tauri::command]
fn local_list_dir(path: Option<String>) -> Result<LocalListingDto, String> {
    let dir = match path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        Some(p) => std::path::PathBuf::from(p),
        None => default_local_dir(),
    };
    let read =
        std::fs::read_dir(&dir).map_err(|e| format!("无法读取本地目录 {}：{e}", dir.display()))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        let Ok(meta) = item.metadata() else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);
        entries.push(LocalEntryDto {
            name: item.file_name().to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    let parent = dir
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| !p.is_empty());
    Ok(LocalListingDto {
        path: dir.to_string_lossy().to_string(),
        parent,
        entries,
    })
}

/// 递归统计本地路径包含的条目数（文件 / 目录自身各算 1 项）
fn count_local_items(path: &Path) -> u64 {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(_) => return 0,
    };
    if !meta.is_dir() {
        return 1;
    }
    let mut count = 1u64;
    if let Ok(read) = std::fs::read_dir(path) {
        for item in read.flatten() {
            count += count_local_items(&item.path());
        }
    }
    count
}

/// 删除本地文件或目录（目录递归删除），返回删除的条目总数。
#[tauri::command]
fn local_delete(paths: Vec<String>) -> Result<u64, String> {
    let mut removed = 0u64;
    for raw in paths {
        let path = std::path::PathBuf::from(raw.trim());
        if raw.trim().is_empty() || path.parent().is_none() {
            return Err("不能删除根目录".to_string());
        }
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| format!("无法访问 {}：{e}", path.display()))?;
        removed += count_local_items(&path);
        if meta.is_dir() {
            std::fs::remove_dir_all(&path)
                .map_err(|e| format!("删除目录 {} 失败：{e}", path.display()))?;
        } else {
            std::fs::remove_file(&path)
                .map_err(|e| format!("删除文件 {} 失败：{e}", path.display()))?;
        }
    }
    Ok(removed)
}

/// 在本地目录下新建文件夹，返回新目录路径。
#[tauri::command]
fn local_mkdir(parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err("名称不能为空，且不能包含路径分隔符".to_string());
    }
    let dir = std::path::PathBuf::from(parent.trim()).join(name);
    std::fs::create_dir(&dir).map_err(|e| format!("无法创建目录 {}：{e}", dir.display()))?;
    Ok(dir.to_string_lossy().to_string())
}

/// 在系统文件管理器中显示本地文件或目录（Windows 资源管理器 / macOS Finder / Linux xdg-open）。
#[tauri::command]
fn local_reveal(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(path.trim());
    if !target.exists() {
        return Err(format!("路径不存在：{}", target.display()));
    }
    #[cfg(target_os = "windows")]
    {
        let arg = if target.is_dir() {
            target.to_string_lossy().to_string()
        } else {
            format!("/select,{}", target.to_string_lossy())
        };
        std::process::Command::new("explorer")
            .arg(arg)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开 Finder：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target.clone()
        } else {
            target
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or(target.clone())
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器：{e}"))?;
    }
    Ok(())
}

/// 解析命令行 / URL 参数中的连接目标：`[user@]host[:port]` 或 `ssh://user@host:port`。
fn parse_open_target(args: &[String]) -> Option<OpenTarget> {
    let mut index = 1usize;
    while index < args.len() {
        let arg = args[index].trim();
        index += 1;
        if arg == "--workspace" {
            // 跳过 --workspace 的取值，避免把工作区名当成主机
            index += 1;
            continue;
        }
        if arg.starts_with("--workspace=") {
            continue;
        }
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let candidate = match arg.strip_prefix("ssh://") {
            Some(rest) => rest.trim_end_matches('/'),
            None => {
                // 跳过可执行文件路径等明显不是主机的参数
                if arg.contains('\\') || arg.contains('/') || arg.ends_with(".exe") {
                    continue;
                }
                arg
            }
        };
        if candidate.is_empty() {
            continue;
        }
        let (user_host, port) = split_host_port(candidate);
        let (user, host) = split_user_host(user_host);
        if host.is_empty() || host.contains(char::is_whitespace) {
            continue;
        }
        return Some(OpenTarget { user, host, port });
    }
    None
}

fn split_host_port(value: &str) -> (&str, u16) {
    if let Some((host, port)) = value.rsplit_once(':') {
        if !host.contains(':') {
            if let Ok(port) = port.parse::<u16>() {
                return (host, port);
            }
        }
    }
    (value, 22)
}

fn split_user_host(value: &str) -> (Option<String>, String) {
    match value.rsplit_once('@') {
        Some((user, host)) if !user.is_empty() => (Some(user.to_string()), host.to_string()),
        _ => (None, value.to_string()),
    }
}

/// 取走首次启动命令行里带的连接目标（前端挂载后调用一次）。
#[tauri::command]
fn take_launch_target(state: State<'_, AppState>) -> Option<OpenTarget> {
    state
        .pending_open
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
}

/// 重命名 / 移动远端文件或目录。
#[tauri::command]
async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    let from = from.trim();
    let to = to.trim();
    if from.is_empty() || to.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if from == to {
        return Ok(());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.rename(from, to).await.map_err(|e| e.to_string())
}

/// 导出保存的会话为 ssh-config / mobaxterm 文件（不含密码 / 口令），返回导出的会话数。
#[tauri::command]
fn session_export_profiles(format: String, path: String) -> Result<usize, String> {
    let store = SessionStore::load_default().map_err(|e| e.to_string())?;
    let text = match format.as_str() {
        "ssh-config" => ssh_core::export_ssh_config(&store.profiles),
        "mobaxterm" => ssh_core::export_mobaxterm_ini(&store.profiles),
        other => return Err(format!("不支持的导出格式：{other}")),
    };
    let path = path.trim();
    if path.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(store.profiles.len())
}

/// 更新会话的最近使用时间；`clear_password_required` 为 true 时同时清除「需补录密码」标记。
fn touch_profile(profile_id: &str, clear_password_required: bool) {
    let Ok(mut store) = SessionStore::load_default() else {
        return;
    };
    if !store.touch(profile_id) {
        return;
    }
    if clear_password_required {
        if let Some(profile) = store.profiles.iter_mut().find(|p| p.id == profile_id) {
            profile.password_required = false;
        }
    }
    let _ = store.save();
}

/// 列出 FerroSSH 自己保存的会话（`~/.ferrossh/sessions.json`）。
#[tauri::command]
async fn session_profiles_list() -> Result<Vec<SessionProfile>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        SessionStore::load_default()
            .map(|store| store.profiles)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 新增或更新一条会话：空 id 由后端生成，createdAt 自动补齐，钥匙串条目名自动规范化。
#[tauri::command]
async fn session_profile_save(profile: SessionProfile) -> Result<SessionProfile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        let saved = store.upsert(profile).map_err(|e| e.to_string())?;
        store.save().map_err(|e| e.to_string())?;
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 删除一条保存的会话（不会删除系统钥匙串里的密码）。
#[tauri::command]
async fn session_profile_delete(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        if store.remove(&id) {
            store.save().map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 从 `MobaXterm.ini` 导入会话（不导入密码 / 口令，按名称+主机+端口+用户去重）。
#[tauri::command]
async fn session_import_mobaxterm(path: String) -> Result<ImportSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        let summary = ssh_core::import_mobaxterm_file(&mut store, Path::new(&path))
            .map_err(|e| e.to_string())?;
        if summary.imported > 0 {
            store.save().map_err(|e| e.to_string())?;
        }
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- M9：文件化配置（settings / keybindings / snippets / tasks / themes / workspaces） ----------

/// 启动加载配置快照；首次运行（settings.json 不存在）且带旧版 localStorage 数据时自动迁移。
#[tauri::command]
async fn config_load(legacy: Option<Value>) -> Result<appconfig::ConfigSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || appconfig::load_or_migrate(legacy.as_ref()))
        .await
        .map_err(|e| e.to_string())?
}

/// 保存用户设置到 `settings.json`（与已有文件合并，保留未知字段）。
#[tauri::command]
fn config_save_settings(settings: Value) -> Result<(), String> {
    appconfig::save_settings_in(&config_dir(), &settings)
}

/// 保存界面状态到 `state.json`（折叠分组、排序、收藏、恢复标签等）。
#[tauri::command]
fn config_save_state(state: Value) -> Result<(), String> {
    appconfig::save_state_in(&config_dir(), &state)
}

/// 保存快捷片段到 `snippets.json`。
#[tauri::command]
fn config_save_snippets(snippets: Value) -> Result<(), String> {
    appconfig::save_snippets_in(&config_dir(), &snippets)
}

/// 保存自定义快捷键到 `keybindings.json`。
#[tauri::command]
fn config_save_keybindings(bindings: Value) -> Result<(), String> {
    appconfig::save_keybindings_in(&config_dir(), &bindings)
}

/// 保存登录后任务到 `tasks.json`。
#[tauri::command]
fn config_save_tasks(tasks: Value) -> Result<(), String> {
    appconfig::save_tasks_in(&config_dir(), &tasks)
}

/// 从 JSON 值导入主题到 `themes/<id>.json`，返回带 id 的主题。
#[tauri::command]
fn config_save_theme(theme: Value) -> Result<Value, String> {
    appconfig::import_theme_value_in(&config_dir(), &theme)
}

/// 从主题文件导入（读取 JSON/JSONC 并复制到 themes 目录）。
#[tauri::command]
fn config_import_theme_file(path: String) -> Result<Value, String> {
    appconfig::import_theme_file_in(&config_dir(), Path::new(&path))
}

/// 删除自定义主题。
#[tauri::command]
fn config_delete_theme(id: String) -> Result<(), String> {
    appconfig::delete_theme_in(&config_dir(), &id)
}

/// 保存工作区（tabs 为已脱敏的标签数组），返回摘要 `{ file, name, tabCount, updatedAt }`。
#[tauri::command]
fn config_save_workspace(name: String, tabs: Value, file: Option<String>) -> Result<Value, String> {
    appconfig::save_workspace_in(&config_dir(), &name, &tabs, file.as_deref())
}

/// 读取工作区文件内容。
#[tauri::command]
fn config_load_workspace(file: String) -> Result<Value, String> {
    appconfig::load_workspace_in(&config_dir(), &file)
}

/// 删除工作区文件。
#[tauri::command]
fn config_delete_workspace(file: String) -> Result<(), String> {
    appconfig::delete_workspace_in(&config_dir(), &file)
}

/// 用系统默认程序打开配置目录中的文件 / 文件夹（settings.json、keybindings.json 等）。
#[tauri::command]
fn config_open(kind: String) -> Result<(), String> {
    let dir = config_dir();
    appconfig::ensure_defaults_in(&dir)?;
    let path = match kind.as_str() {
        "settings" => dir.join(appconfig::SETTINGS_FILE),
        "keybindings" => dir.join(appconfig::KEYBINDINGS_FILE),
        "snippets" => dir.join(appconfig::SNIPPETS_FILE),
        "tasks" => dir.join(appconfig::TASKS_FILE),
        "schema" => dir.join(appconfig::SCHEMA_FILE),
        "themes" => {
            let p = dir.join(appconfig::THEMES_DIR);
            std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            p
        }
        "workspaces" => {
            let p = dir.join(appconfig::WORKSPACES_DIR);
            std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            p
        }
        "dir" => dir.clone(),
        other => return Err(format!("未知的配置项：{other}")),
    };
    open_in_os(&path)
}

/// 用系统默认程序打开文件或文件夹。
fn open_in_os(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("路径不存在：{}", path.display()));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
}

/// 解析 `--workspace <名称>` / `--workspace=<名称>` 启动参数。
fn parse_workspace_arg(args: &[String]) -> Option<String> {
    let mut iter = args.iter().skip(1);
    while let Some(raw) = iter.next() {
        let arg = raw.trim();
        if arg == "--workspace" {
            return iter
                .next()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty());
        }
        if let Some(rest) = arg.strip_prefix("--workspace=") {
            let rest = rest.trim();
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }
    }
    None
}

/// 取走首次启动命令行里带的工作区名称（前端挂载后调用一次）。
#[tauri::command]
fn take_launch_workspace(state: State<'_, AppState>) -> Option<String> {
    state
        .pending_workspace
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
}

/// 轮询配置目录变化（约 0.9s 一次），外部修改文件后 emit `config://changed`（附变更文件名列表）。
fn start_config_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let dir = config_dir();
        let mut last = appconfig::config_signature(&dir);
        loop {
            std::thread::sleep(Duration::from_millis(900));
            let now = appconfig::config_signature(&dir);
            if now != last {
                let mut changed: Vec<String> = Vec::new();
                for (key, sig) in &now {
                    if last.get(key) != Some(sig) {
                        changed.push(key.clone());
                    }
                }
                for key in last.keys() {
                    if !now.contains_key(key) {
                        changed.push(key.clone());
                    }
                }
                last = now;
                if !changed.is_empty() {
                    changed.sort();
                    let _ = app.emit("config://changed", changed);
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // 开发 / 自动化测试时可用 FERROSSH_NO_SINGLE_INSTANCE=1 跳过单实例锁（避免与已安装实例互相干扰）
    let builder = if std::env::var_os("FERROSSH_NO_SINGLE_INSTANCE").is_some() {
        builder
    } else {
        // 单实例：第二次启动时聚焦已有窗口并退出新进程（需注册在其他插件之前）；
        // 若命令行带了 `[user@]host[:port]` / `ssh://...` 或 `--workspace <名称>`，通知前端
        builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(target) = parse_open_target(&args) {
                // 主实例窗口已在运行：直接通知前端；不写入 pending_open，避免页面重载时重复弹出
                let _ = app.emit("cli://open", target);
            }
            if let Some(workspace) = parse_workspace_arg(&args) {
                let _ = app.emit("cli://workspace", workspace);
            }
        }))
    };
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            if let Some(target) = parse_open_target(&args) {
                if let Ok(mut slot) = app.state::<AppState>().pending_open.lock() {
                    *slot = Some(target);
                }
            }
            if let Some(workspace) = parse_workspace_arg(&args) {
                if let Ok(mut slot) = app.state::<AppState>().pending_workspace.lock() {
                    *slot = Some(workspace);
                }
            }
            start_config_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ssh_list_hosts,
            ssh_connect,
            ssh_start_shell,
            ssh_write,
            ssh_resize,
            ssh_disconnect,
            ssh_forget_password,
            sftp_list,
            sftp_download,
            sftp_upload,
            sftp_cancel,
            forward_start,
            forward_stop,
            forward_list,
            sftp_mkdir,
            sftp_delete,
            sftp_delete_recursive,
            sftp_rename,
            local_list_dir,
            local_delete,
            local_mkdir,
            local_reveal,
            take_launch_target,
            take_launch_workspace,
            session_profiles_list,
            session_profile_save,
            session_profile_delete,
            session_import_mobaxterm,
            session_export_profiles,
            config_load,
            config_save_settings,
            config_save_state,
            config_save_snippets,
            config_save_keybindings,
            config_save_tasks,
            config_save_theme,
            config_import_theme_file,
            config_delete_theme,
            config_save_workspace,
            config_load_workspace,
            config_delete_workspace,
            config_open
        ])
        .run(tauri::generate_context!())
        .expect("error while running FerroSSH desktop");
}
