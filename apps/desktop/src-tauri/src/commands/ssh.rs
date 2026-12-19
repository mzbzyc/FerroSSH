//! SSH 会话相关 command：主机列表、连接、Shell 泵、写入 / 调整尺寸 / 断开、忘记密码。

use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use ssh_core::config::SshConfig;
use ssh_core::known_hosts::{HostKeyPolicy, KnownHosts};
use ssh_core::session::{Auth, ConnectOptions, SshSession};
use ssh_core::{ShellEvent, ShellReader, ShellWriter, SshError};

use crate::state::{AppState, SessionEntry, WriterMsg};

use super::forward::stop_session_forwards;
use super::profile::{profile_account_key, touch_profile};

/// 终端输出批量合并：累计到 16ms 或 64KB（先到者）就推送一次 `ssh://data`，
/// 避免 `cat` 大文件 / `yes` 这类高输出场景产生 IPC 风暴。
const OUTPUT_FLUSH_INTERVAL: Duration = Duration::from_millis(16);
const OUTPUT_FLUSH_BYTES: usize = 64 * 1024;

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

/// 读取 `~/.ssh/config`，返回可供侧栏展示的主机别名列表。
#[tauri::command]
pub fn ssh_list_hosts() -> Result<Vec<HostSummary>, String> {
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
pub async fn ssh_connect(
    state: State<'_, AppState>,
    req: ConnectRequest,
) -> Result<ConnectResponse, ConnectError> {
    let host = req.host.trim().to_string();
    let user = req.user.trim().to_string();
    // 来自「我的会话」时优先使用该会话自己的钥匙串条目（兼容旧版 `user@host:port` 条目）
    let account = match req
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(profile_id) => {
            let profile_id = profile_id.to_string();
            let (u, h, port) = (user.clone(), host.clone(), req.port);
            tauri::async_runtime::spawn_blocking(move || {
                profile_account_key(&profile_id, &u, &h, port)
            })
            .await
            .unwrap_or_else(|_| ssh_core::account_key(&user, &host, req.port))
        }
        None => ssh_core::account_key(&user, &host, req.port),
    };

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
pub async fn ssh_start_shell(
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
pub async fn ssh_write(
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
pub async fn ssh_resize(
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
pub async fn ssh_disconnect(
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

/// 删除系统钥匙串中保存的密码（供前端"忘记密码"使用）；传入 `profile_id` 时删除该会话的条目。
#[tauri::command]
pub async fn ssh_forget_password(
    user: String,
    host: String,
    port: u16,
    profile_id: Option<String>,
) -> Result<(), String> {
    let user = user.trim().to_string();
    let host = host.trim().to_string();
    let profile_id = profile_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    tauri::async_runtime::spawn_blocking(move || {
        let account = match profile_id.as_deref() {
            Some(id) => profile_account_key(id, &user, &host, port),
            None => ssh_core::account_key(&user, &host, port),
        };
        ssh_core::delete_password(&account)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}
