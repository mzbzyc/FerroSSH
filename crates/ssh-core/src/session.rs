//! 基于 russh 0.66 的会话封装：连接、认证、命令执行、交互式 Shell、跳板机与端口转发底层能力。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::agent::AgentIdentity;
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::{Channel, ChannelMsg, ChannelStream, Disconnect};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::timeout;

use crate::error::{Result, SshError};
use crate::known_hosts::{HostKeyPolicy, HostKeyStatus};

/// TCP 建连与 SSH 握手（每一跳 / 目标主机）的超时。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// 保活间隔：超过该时间未收到服务端任何数据，就发送一条 keepalive 消息。
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
/// 连续这么多次 keepalive 无响应即判定连接失效并关闭（约 30 秒发现半开连接）。
const KEEPALIVE_MAX: usize = 3;

/// 统一的客户端配置：开启保活，及时发现拔网线 / NAT 超时 / 休眠唤醒后的半开连接。
fn client_config() -> client::Config {
    client::Config {
        keepalive_interval: Some(KEEPALIVE_INTERVAL),
        keepalive_max: KEEPALIVE_MAX,
        nodelay: true,
        ..client::Config::default()
    }
}

/// 带超时的 TCP 建连（避免不可达主机长时间卡在「连接中」）。
async fn connect_tcp(host: &str, port: u16) -> Result<TcpStream> {
    let stream = timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| {
            SshError::Io(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("连接 {host}:{port} 超时（{}s）", CONNECT_TIMEOUT.as_secs()),
            ))
        })??;
    let _ = stream.set_nodelay(true);
    Ok(stream)
}

/// 认证方式。
#[derive(Debug, Clone)]
pub enum Auth {
    Password(String),
    PrivateKey {
        path: PathBuf,
        /// 私钥口令；为 None 时假定私钥未加密（若实际加密会返回 `PrivateKeyEncrypted`）
        passphrase: Option<String>,
    },
    /// 通过 ssh-agent 认证：遍历 agent 中的身份逐个尝试，私钥不经过本进程。
    Agent {
        /// 指定 agent 套接字 / 命名管道；None 时自动探测（`SSH_AUTH_SOCK` → 平台默认）。
        sock: Option<PathBuf>,
    },
}

/// 跳板机（ProxyJump）的一跳。
#[derive(Debug, Clone)]
pub struct JumpHop {
    /// 用于展示 / 日志的名称（通常是 ssh config 别名或 `user@host:port`）
    pub alias: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
}

/// 建立连接所需的全部参数。
#[derive(Debug, Clone)]
pub struct ConnectOptions {
    /// 真实主机名或 IP（已经过 ssh config 解析）
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
    /// 主机密钥校验策略。
    /// 生产默认用 `HostKeyPolicy::Strict(KnownHosts::load_default())`；
    /// 首次连接收到 `HostKeyUnknown` 后由用户确认，再改用 `TrustAndRecord` 重试。
    /// 同一策略也用于跳板机的每一跳。
    pub host_key_policy: HostKeyPolicy,
    /// 跳板机链（按顺序经过），为空表示直连。
    pub jumps: Vec<JumpHop>,
}

/// 一次命令执行的输出。
#[derive(Debug, Clone, Default)]
pub struct ExecOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_status: Option<u32>,
}

/// 服务端通过远程转发（-R）送进来的一个连接，由 `forward` 模块路由到本机目标。
pub struct ForwardedChannel {
    pub channel: Channel<client::Msg>,
    pub connected_address: String,
    pub connected_port: u32,
    pub originator_address: String,
    pub originator_port: u32,
}

/// 远程转发的路由表：远端监听端口 -> 本机目标 `(host, port)`。
pub type RemoteRoutes = Arc<Mutex<HashMap<u16, (String, u16)>>>;

type ForwardedSink = Arc<Mutex<Option<mpsc::UnboundedSender<ForwardedChannel>>>>;

/// russh 的客户端事件处理器。
///
/// `check_server_key` 是握手阶段的回调，russh 默认拒绝所有密钥，必须显式重写。
/// 这里在握手时接受密钥并记录指纹，真正的信任判断放在 `finish_handshake` 中、
/// **发送任何认证信息之前**完成：对比 known_hosts 后决定放行、拒绝或要求用户确认。
/// 这样握手期间不需要阻塞等待 UI，认证凭据也不会发给未被信任的服务器。
///
/// `server_channel_open_forwarded_tcpip` 用于远程端口转发（-R）：远端有连接进来时，
/// 把通道交给 `forward` 模块的路由任务处理。
pub struct ClientHandler {
    fingerprint: Arc<Mutex<Option<String>>>,
    forwarded: ForwardedSink,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let fingerprint = server_public_key
            .public_key()
            .fingerprint(HashAlg::Sha256)
            .to_string();
        if let Ok(mut slot) = self.fingerprint.lock() {
            *slot = Some(fingerprint);
        }
        Ok(true)
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        originator_address: &str,
        originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> std::result::Result<(), Self::Error> {
        reply.accept().await;
        let sender = self.forwarded.lock().ok().and_then(|slot| slot.clone());
        if let Some(tx) = sender {
            let _ = tx.send(ForwardedChannel {
                channel,
                connected_address: connected_address.to_string(),
                connected_port,
                originator_address: originator_address.to_string(),
                originator_port,
            });
        }
        Ok(())
    }
}

/// 客户端到 SSH 服务端的传输层：直连用 TCP，经跳板机时用上一条 SSH 连接里的 direct-tcpip 通道。
enum Transport {
    Tcp(TcpStream),
    Ssh(ChannelStream<client::Msg>),
}

impl AsyncRead for Transport {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Transport::Tcp(stream) => Pin::new(stream).poll_read(cx, buf),
            Transport::Ssh(stream) => Pin::new(stream).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for Transport {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match &mut *self {
            Transport::Tcp(stream) => Pin::new(stream).poll_write(cx, buf),
            Transport::Ssh(stream) => Pin::new(stream).poll_write(cx, buf),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Transport::Tcp(stream) => Pin::new(stream).poll_flush(cx),
            Transport::Ssh(stream) => Pin::new(stream).poll_flush(cx),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Transport::Tcp(stream) => Pin::new(stream).poll_shutdown(cx),
            Transport::Ssh(stream) => Pin::new(stream).poll_shutdown(cx),
        }
    }
}

/// 在给定传输层上完成 SSH 握手，并在发送任何认证信息之前按策略校验主机密钥。
async fn finish_handshake<R>(
    config: Arc<client::Config>,
    stream: R,
    policy: &HostKeyPolicy,
    host: &str,
    port: u16,
) -> Result<(Handle<ClientHandler>, String, ForwardedSink)>
where
    R: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let fingerprint_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let forwarded_slot: ForwardedSink = Arc::new(Mutex::new(None));
    let handler = ClientHandler {
        fingerprint: fingerprint_slot.clone(),
        forwarded: forwarded_slot.clone(),
    };

    let handle = timeout(
        CONNECT_TIMEOUT,
        client::connect_stream(config, stream, handler),
    )
    .await
    .map_err(|_| {
        SshError::Io(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            format!(
                "与 {host}:{port} 的 SSH 握手超时（{}s）",
                CONNECT_TIMEOUT.as_secs()
            ),
        ))
    })??;

    let fingerprint = fingerprint_slot
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .unwrap_or_default();

    // 握手完成、尚未发送任何认证信息：先按策略校验主机密钥
    match policy {
        HostKeyPolicy::AcceptAny => {}
        HostKeyPolicy::Strict(known_hosts) => match known_hosts.check(host, port, &fingerprint) {
            HostKeyStatus::Match => {}
            HostKeyStatus::Unknown { fingerprint } => {
                let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
                return Err(SshError::HostKeyUnknown {
                    host: host.to_string(),
                    port,
                    fingerprint,
                });
            }
            HostKeyStatus::Mismatch { expected, actual } => {
                let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
                return Err(SshError::HostKeyMismatch {
                    host: host.to_string(),
                    port,
                    expected,
                    actual,
                });
            }
        },
        HostKeyPolicy::TrustAndRecord(known_hosts) => {
            // 只信任「未知」主机：已记录相同指纹直接放行（不重复追加），
            // 已记录不同指纹仍然拒绝，避免调用方误传 TrustAndRecord 绕过 mismatch 保护
            match known_hosts.check(host, port, &fingerprint) {
                HostKeyStatus::Match => {}
                HostKeyStatus::Unknown { .. } => known_hosts.record(host, port, &fingerprint)?,
                HostKeyStatus::Mismatch { expected, actual } => {
                    let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
                    return Err(SshError::HostKeyMismatch {
                        host: host.to_string(),
                        port,
                        expected,
                        actual,
                    });
                }
            }
        }
    }

    Ok((handle, fingerprint, forwarded_slot))
}

/// 在已握手（且已校验主机密钥）的连接上完成认证。
async fn authenticate(
    handle: &mut Handle<ClientHandler>,
    user: &str,
    auth: &Auth,
    host: &str,
    port: u16,
) -> Result<()> {
    let auth_result = match auth {
        Auth::Agent { sock } => {
            return authenticate_with_agent(handle, user, sock.as_deref(), host, port).await;
        }
        Auth::Password(password) => {
            handle
                .authenticate_password(user, password.as_str())
                .await?
        }
        Auth::PrivateKey { path, passphrase } => {
            let key = load_secret_key(path, passphrase.as_deref())
                .map_err(|e| map_key_error(path, passphrase.is_some(), e))?;
            let hash_alg = handle.best_supported_rsa_hash().await?.flatten();
            handle
                .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash_alg))
                .await?
        }
    };

    if !auth_result.success() {
        return Err(SshError::Auth {
            user: user.to_string(),
            host: host.to_string(),
            port,
        });
    }
    Ok(())
}

/// 把 `russh::keys::Error` 细分成「需要口令」/「口令错误」/「其他」三类，
/// 让上层（CLI、弹窗）能给出明确提示并重新询问口令。
fn map_key_error(path: &Path, had_passphrase: bool, err: russh::keys::Error) -> SshError {
    use russh::keys::Error as KeyError;
    let display = path.display().to_string();
    match err {
        KeyError::KeyIsEncrypted => SshError::PrivateKeyEncrypted { path: display },
        other if had_passphrase => SshError::PrivateKeyDecrypt {
            path: display,
            reason: other.to_string(),
        },
        other => SshError::Key(format!("{display}: {other}")),
    }
}

/// 判断私钥文件是否需要口令：不提供口令试读一次。
///
/// 未加密返回 `Ok(false)`；已加密返回 `Ok(true)`；文件不存在 / 格式不支持等返回错误。
/// CLI 与桌面端在发起连接前用它决定是否先询问口令。
pub fn private_key_needs_passphrase(path: &Path) -> Result<bool> {
    match load_secret_key(path, None) {
        Ok(_) => Ok(false),
        Err(russh::keys::Error::KeyIsEncrypted) => Ok(true),
        Err(err) => Err(map_key_error(path, false, err)),
    }
}

/// 用给定口令解锁私钥，仅校验口令是否正确（不建立任何网络连接）。
///
/// 口令错误返回 `PrivateKeyDecrypt`，上层可在真正连接前反复询问。
pub fn unlock_private_key(path: &Path, passphrase: &str) -> Result<()> {
    load_secret_key(path, Some(passphrase))
        .map(|_| ())
        .map_err(|e| map_key_error(path, true, e))
}

/// 检查私钥文件权限是否过宽：Unix 上同组 / 其他用户可访问（`mode & 0o077 != 0`）时返回提示。
///
/// Windows 不在此检查（文件 ACL 由系统管理）；权限正常或文件不可读时返回 `None`。
/// 仅作提示，不阻止连接（OpenSSH 会直接拒绝，这里选择不破坏已有工作流）。
pub fn private_key_permission_warning(path: &Path) -> Option<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = std::fs::metadata(path).ok()?;
        let mode = meta.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Some(format!(
                "私钥 {} 的权限过宽（{:o}），建议执行 chmod 600 {}",
                path.display(),
                mode,
                path.display()
            ));
        }
        None
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
    }
}

/// 不同平台的 agent 底层流类型不同（Unix socket / 命名管道 / Pageant），
/// 统一装箱成同一种类型，便于在循环里复用同一个 `AgentClient` 签名。
type AnyAgentClient = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

/// 自动探测失败时的统一提示。
fn no_agent_error() -> SshError {
    SshError::Agent(
        "未找到可用的 ssh-agent：请确认 agent 已启动（Windows 为 OpenSSH Authentication Agent 服务，PuTTY 用户需运行 Pageant），并用 ssh-add 添加私钥；也可以在连接选项中手动填写 agent 套接字 / 命名管道".into(),
    )
}

#[cfg(windows)]
const PAGEANT_ENDPOINT: &str = "PuTTY Pageant";

/// Pageant 的流是惰性建立的，只有第一次请求失败时才能确认它没在运行。
#[cfg(windows)]
fn is_lazy_pageant(endpoint: &str) -> bool {
    endpoint == PAGEANT_ENDPOINT
}

#[cfg(not(windows))]
fn is_lazy_pageant(_endpoint: &str) -> bool {
    false
}

/// 连接 ssh-agent；`sock` 为 `None` 时自动探测。
/// 返回客户端与用于报错 / 诊断的端点描述。
async fn connect_agent(sock: Option<&Path>) -> Result<(AnyAgentClient, String)> {
    if let Some(path) = sock {
        return connect_agent_at(path).await;
    }

    #[cfg(unix)]
    {
        if let Some(var) = std::env::var_os("SSH_AUTH_SOCK") {
            if let Ok(client) = AgentClient::connect_env().await {
                return Ok((
                    client.dynamic(),
                    format!("SSH_AUTH_SOCK={}", var.to_string_lossy()),
                ));
            }
        }
    }

    #[cfg(windows)]
    {
        // 1. 显式环境变量（可能是命名管道路径）
        if let Some(var) = std::env::var_os("SSH_AUTH_SOCK") {
            if let Ok(client) = AgentClient::connect_named_pipe(&var).await {
                return Ok((
                    client.dynamic(),
                    format!("SSH_AUTH_SOCK={}", var.to_string_lossy()),
                ));
            }
        }
        // 2. Windows 自带 OpenSSH 认证代理服务的默认管道
        if let Ok(client) = AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            return Ok((client.dynamic(), r"\\.\pipe\openssh-ssh-agent".to_string()));
        }
        // 3. PuTTY Pageant
        if let Ok(client) = AgentClient::connect_pageant().await {
            return Ok((client.dynamic(), PAGEANT_ENDPOINT.to_string()));
        }
    }

    Err(no_agent_error())
}

#[cfg(unix)]
async fn connect_agent_at(path: &Path) -> Result<(AnyAgentClient, String)> {
    let client = AgentClient::connect_uds(path)
        .await
        .map_err(|e| SshError::Agent(format!("无法连接 ssh-agent {}: {e}", path.display())))?;
    Ok((client.dynamic(), path.display().to_string()))
}

#[cfg(windows)]
async fn connect_agent_at(path: &Path) -> Result<(AnyAgentClient, String)> {
    let client = AgentClient::connect_named_pipe(path)
        .await
        .map_err(|e| SshError::Agent(format!("无法连接 ssh-agent {}: {e}", path.display())))?;
    Ok((client.dynamic(), path.display().to_string()))
}

/// 使用 ssh-agent 认证：先列出 agent 持有的全部身份，再逐个向服务器尝试，
/// 私钥本身始终留在 agent 进程里，本进程只拿到签名结果。
async fn authenticate_with_agent(
    handle: &mut Handle<ClientHandler>,
    user: &str,
    sock: Option<&Path>,
    host: &str,
    port: u16,
) -> Result<()> {
    let (mut agent, endpoint) = connect_agent(sock).await?;
    let identities = match agent.request_identities().await {
        Ok(list) => list,
        Err(_) if is_lazy_pageant(&endpoint) => {
            // pageant 的连接是惰性的：Pageant 未运行时也会「连接成功」，
            // 直到第一次请求才以 EOF 失败，这里统一按「未找到 agent」处理
            return Err(no_agent_error());
        }
        Err(err) => {
            return Err(SshError::Agent(format!(
                "无法从 {endpoint} 列出身份: {err}"
            )));
        }
    };
    if identities.is_empty() {
        return Err(SshError::Agent(format!(
            "{endpoint} 中没有任何身份，请先用 ssh-add 添加私钥"
        )));
    }

    let hash_alg = handle.best_supported_rsa_hash().await?.flatten();
    let mut sign_failures = 0usize;
    let mut last_sign_error: Option<String> = None;

    for identity in &identities {
        let attempt = match identity {
            AgentIdentity::PublicKey { key, .. } => {
                handle
                    .authenticate_publickey_with(user, key.clone(), hash_alg, &mut agent)
                    .await
            }
            AgentIdentity::Certificate { certificate, .. } => {
                handle
                    .authenticate_certificate_with(user, certificate.clone(), hash_alg, &mut agent)
                    .await
            }
        };
        match attempt {
            Ok(result) if result.success() => return Ok(()),
            // 服务器拒绝了该公钥：继续尝试 agent 中的下一个身份
            Ok(_) => {}
            Err(err) => {
                // agent 拒绝签名（未持有该私钥 / 用户拒绝确认）：同样继续尝试下一个身份，
                // 此时连接句柄仍然可用
                sign_failures += 1;
                last_sign_error = Some(err.to_string());
            }
        }
    }

    if sign_failures == identities.len() {
        return Err(SshError::Agent(format!(
            "ssh-agent 拒绝为所有身份签名：{}",
            last_sign_error.unwrap_or_else(|| "未知原因".into())
        )));
    }

    Err(SshError::Auth {
        user: user.to_string(),
        host: host.to_string(),
        port,
    })
}

/// 已认证的 SSH 会话。
pub struct SshSession {
    pub(crate) handle: Handle<ClientHandler>,
    host_key_fingerprint: String,
    /// 跳板机的连接句柄：必须随会话一起保活，否则跳板通道会被关闭
    jumps: Vec<Handle<ClientHandler>>,
    /// 远程转发路由表（`forward` 模块注册，路由任务读取）
    remote_routes: RemoteRoutes,
}

impl SshSession {
    pub async fn connect(opts: &ConnectOptions) -> Result<Self> {
        let config = Arc::new(client_config());
        let mut jump_handles: Vec<Handle<ClientHandler>> = Vec::new();

        // 逐跳建立跳板机连接：每一跳都走上一跳的 direct-tcpip 通道
        for hop in &opts.jumps {
            let transport = match jump_handles.last() {
                Some(prev) => {
                    let channel = prev
                        .channel_open_direct_tcpip(
                            hop.host.clone(),
                            hop.port as u32,
                            "127.0.0.1".to_string(),
                            0,
                        )
                        .await?;
                    Transport::Ssh(channel.into_stream())
                }
                None => Transport::Tcp(connect_tcp(&hop.host, hop.port).await?),
            };

            let (mut handle, _fingerprint, _slot) = finish_handshake(
                config.clone(),
                transport,
                &opts.host_key_policy,
                &hop.host,
                hop.port,
            )
            .await?;
            authenticate(&mut handle, &hop.user, &hop.auth, &hop.host, hop.port).await?;
            jump_handles.push(handle);
        }

        // 目标主机的传输层：有跳板机时经由最后一跳的 direct-tcpip 通道
        let transport = match jump_handles.last() {
            Some(prev) => {
                let channel = prev
                    .channel_open_direct_tcpip(
                        opts.host.clone(),
                        opts.port as u32,
                        "127.0.0.1".to_string(),
                        0,
                    )
                    .await?;
                Transport::Ssh(channel.into_stream())
            }
            None => Transport::Tcp(connect_tcp(&opts.host, opts.port).await?),
        };

        let (mut handle, fingerprint, forwarded_slot) = finish_handshake(
            config,
            transport,
            &opts.host_key_policy,
            &opts.host,
            opts.port,
        )
        .await?;

        authenticate(&mut handle, &opts.user, &opts.auth, &opts.host, opts.port).await?;

        // 安装远程转发通道：服务端送来 forwarded-tcpip 时由路由任务分派到本机目标
        let (fw_tx, fw_rx) = mpsc::unbounded_channel();
        if let Ok(mut slot) = forwarded_slot.lock() {
            *slot = Some(fw_tx);
        }
        let remote_routes: RemoteRoutes = Arc::new(Mutex::new(HashMap::new()));
        crate::forward::spawn_remote_router(fw_rx, remote_routes.clone());

        Ok(Self {
            handle,
            host_key_fingerprint: fingerprint,
            jumps: jump_handles,
            remote_routes,
        })
    }

    /// 服务端主机密钥的 SHA256 指纹，格式如 `SHA256:xxxx`。
    pub fn host_key_fingerprint(&self) -> &str {
        &self.host_key_fingerprint
    }

    /// 当前会话的远程转发路由表（供 `forward` 模块注册 / 注销）。
    pub(crate) fn remote_routes(&self) -> &RemoteRoutes {
        &self.remote_routes
    }

    /// 在远端执行单条命令并收集 stdout / stderr / 退出码。
    ///
    /// 注意：`exec` 走的是非交互通道，不分配 PTY，适合 `ls`、`uptime`、脚本这类命令；
    /// 需要交互的程序（vim、top）请用 `shell_interactive`。
    pub async fn exec(&self, command: &str) -> Result<ExecOutput> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, command).await?;

        let mut output = ExecOutput::default();
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => output.stdout.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, ext } => {
                    // ext == 1 是 stderr，其余扩展数据忽略
                    if ext == 1 {
                        output.stderr.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    output.exit_status = Some(exit_status);
                }
                _ => {}
            }
        }
        Ok(output)
    }

    /// 打开一个带 PTY 的交互式 Shell，把本机 stdin/stdout 与远端对接。
    ///
    /// 调用方（CLI 或 GUI）负责在调用前把本地终端切到 raw mode。
    /// 任一方向结束（远端退出或本地 stdin 关闭）即返回。
    pub async fn shell_interactive(&self, term: &str, cols: u32, rows: u32) -> Result<()> {
        let channel = self.handle.channel_open_session().await?;
        channel
            .request_pty(true, term, cols, rows, 0, 0, &[])
            .await?;
        channel.request_shell(true).await?;

        let stream = channel.into_stream();
        let (mut reader, mut writer) = tokio::io::split(stream);
        let mut stdin = tokio::io::stdin();
        let mut stdout = tokio::io::stdout();

        let to_remote = async {
            tokio::io::copy(&mut stdin, &mut writer)
                .await
                .map(|_| ())
                .map_err(SshError::from)
        };
        let from_remote = async {
            tokio::io::copy(&mut reader, &mut stdout)
                .await
                .map(|_| ())
                .map_err(SshError::from)
        };

        tokio::select! {
            result = to_remote => result,
            result = from_remote => result,
        }
    }

    /// 打开带 PTY 的交互式 Shell，并把通道拆成读 / 写两半。
    ///
    /// 这是给 GUI（Tauri / egui）用的低层接口：
    /// - `ShellReader::next_event` 读取远端输出；
    /// - `ShellWriter` 发送键盘输入、调整窗口大小、关闭通道；
    ///
    /// 两半互不借用，可以放进不同的 `tokio::select!` 分支并发使用。
    pub async fn open_shell(
        &self,
        term: &str,
        cols: u32,
        rows: u32,
    ) -> Result<(ShellReader, ShellWriter)> {
        let channel = self.handle.channel_open_session().await?;
        channel
            .request_pty(true, term, cols, rows, 0, 0, &[])
            .await?;
        channel.request_shell(true).await?;
        let (read_half, write_half) = channel.split();
        Ok((
            ShellReader { inner: read_half },
            ShellWriter { inner: write_half },
        ))
    }

    /// 在当前连接上打开一个 SFTP 子系统会话。
    pub async fn open_sftp(&self) -> Result<crate::sftp::SftpClient> {
        crate::sftp::SftpClient::open(&self.handle).await
    }

    /// 跟踪交互式 Shell 进程的当前工作目录，变化时回调（用于让 SFTP 面板跟随终端）。
    ///
    /// 实现方式：先通过一次非交互 `exec` 找到与本连接同属一个 sshd 会话的登录 shell 进程
    /// （`ps` 中与探测进程同父的 `$SHELL` 兄弟进程），再启动一个只读轮询任务，每 0.4s 读取
    /// `/proc/<pid>/cwd`（Linux）或 `lsof`（macOS），路径变化时回调并换行输出。
    /// 远端不支持（非 POSIX / 受限环境）时静默返回 `Ok(())`，由前端解析 `cd` 兜底。
    pub async fn watch_shell_cwd<F>(&self, mut on_cwd: F) -> Result<()>
    where
        F: FnMut(&str) + Send,
    {
        // 探测与本次连接同属一个 sshd 连接的交互 shell 进程：
        // 通过 SSH_CONNECTION 环境变量匹配同一条 TCP 连接，并要求其父进程是 sshd
        // （即 sshd 为该会话 fork 的登录 shell，而不是 exec 通道临时启动的 shell）。
        // 刚 open_shell 时登录 shell 可能尚未出现在进程表里，因此最多轮询约 6 秒。
        const PROBE: &str = r#"sh -c '
i=0
while [ "$i" -lt 30 ]; do
  conn="$SSH_CONNECTION"
  if [ -n "$conn" ]; then
    pid=$(ps -ax -o pid=,ppid=,comm= 2>/dev/null | while read p pp n; do
      [ "$p" = "$$" ] && continue
      [ "$p" = "$PPID" ] && continue
      case "${n##*/}" in bash|sh|zsh|dash|fish|ksh|tcsh) ;; *) continue ;; esac
      [ "$(cat /proc/$pp/comm 2>/dev/null)" = "sshd" ] || continue
      tr "\0" "\n" < "/proc/$p/environ" 2>/dev/null | grep -Fxq "SSH_CONNECTION=$conn" || continue
      printf "%s\n" "$p"
      break
    done)
    if [ -n "$pid" ]; then printf "%s\n" "$pid"; exit 0; fi
  fi
  i=$((i+1))
  sleep 0.2
done'"#;
        let probe = self.exec(PROBE).await?;
        let pid = String::from_utf8_lossy(&probe.stdout).trim().to_string();
        if pid.is_empty() || !pid.chars().all(|c| c.is_ascii_digit()) {
            return Ok(());
        }

        let script = format!(
            r#"sh -c 'p={pid}; last=; while kill -0 "$p" 2>/dev/null; do if [ -r "/proc/$p/cwd" ]; then c=$(readlink "/proc/$p/cwd" 2>/dev/null); else c=$(lsof -a -p "$p" -d cwd -Fn 2>/dev/null | sed -n "s/^n//p" | head -n 1); fi; if [ -n "$c" ] && [ "$c" != "$last" ]; then printf "%s\n" "$c"; last="$c"; fi; sleep 0.4; done'"#
        );
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, script).await?;

        let mut buf: Vec<u8> = Vec::new();
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    buf.extend_from_slice(&data);
                    while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
                        let line: Vec<u8> = buf.drain(..=pos).collect();
                        let text = String::from_utf8_lossy(&line[..line.len() - 1]);
                        let text = text.trim();
                        if !text.is_empty() {
                            on_cwd(text);
                        }
                    }
                }
                ChannelMsg::Eof | ChannelMsg::Close => break,
                _ => {}
            }
        }
        Ok(())
    }

    /// 打开一条 `direct-tcpip` 转发通道（等价于 SSH 协议里的本地转发连接）。
    pub async fn open_direct_tcpip(
        &self,
        host: &str,
        port: u16,
        originator_address: &str,
        originator_port: u32,
    ) -> Result<ChannelStream<client::Msg>> {
        let channel = self
            .handle
            .channel_open_direct_tcpip(
                host.to_string(),
                port as u32,
                originator_address.to_string(),
                originator_port,
            )
            .await?;
        Ok(channel.into_stream())
    }

    /// 请求服务端监听 `address:port`，把进来的连接通过转发送回本客户端（-R）。
    /// `port == 0` 时由服务端分配端口，返回实际端口；否则返回 0（与 OpenSSH 行为一致）。
    pub async fn tcpip_forward(&self, address: &str, port: u16) -> Result<u32> {
        Ok(self
            .handle
            .tcpip_forward(address.to_string(), port as u32)
            .await?)
    }

    /// 取消此前通过 `tcpip_forward` 建立的远程监听。
    pub async fn cancel_tcpip_forward(&self, address: &str, port: u16) -> Result<()> {
        self.handle
            .cancel_tcpip_forward(address.to_string(), port as u32)
            .await?;
        Ok(())
    }

    /// 主动断开连接（同时断开跳板机链路）。
    pub async fn disconnect(&self) -> Result<()> {
        let _ = self
            .handle
            .disconnect(Disconnect::ByApplication, "", "en")
            .await;
        for hop in &self.jumps {
            let _ = hop.disconnect(Disconnect::ByApplication, "", "en").await;
        }
        Ok(())
    }
}

/// 交互式 Shell 从远端读到的语义化事件。
#[derive(Debug, Clone)]
pub enum ShellEvent {
    /// 终端输出（stdout + stderr 合并；PTY 下远端会把 stderr 并入 stdout）
    Data(Vec<u8>),
    /// 远端命令退出码
    ExitStatus(u32),
    /// 远端关闭了写方向
    Eof,
    /// 通道彻底关闭
    Closed,
}

/// Shell 通道的读取半边。
pub struct ShellReader {
    inner: russh::ChannelReadHalf,
}

impl ShellReader {
    /// 等待下一个事件；通道关闭后返回 `ShellEvent::Closed`，之后可继续调用但会立即返回 `Closed`。
    pub async fn next_event(&mut self) -> ShellEvent {
        loop {
            match self.inner.wait().await {
                Some(ChannelMsg::Data { data }) => return ShellEvent::Data(data.to_vec()),
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    return ShellEvent::Data(data.to_vec())
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    return ShellEvent::ExitStatus(exit_status)
                }
                Some(ChannelMsg::Eof) => return ShellEvent::Eof,
                Some(ChannelMsg::Close) | None => return ShellEvent::Closed,
                Some(_) => continue,
            }
        }
    }
}

/// Shell 通道的写入半边。
pub struct ShellWriter {
    inner: russh::ChannelWriteHalf<russh::client::Msg>,
}

impl ShellWriter {
    /// 发送键盘输入 / 粘贴内容。
    pub async fn write(&self, data: &[u8]) -> Result<()> {
        self.inner.data(data).await?;
        Ok(())
    }

    /// 本地终端尺寸变化时通知远端（等价于 SIGWINCH）。
    pub async fn resize(&self, cols: u32, rows: u32) -> Result<()> {
        self.inner.window_change(cols, rows, 0, 0).await?;
        Ok(())
    }

    /// 优雅关闭：先发 EOF 再关闭通道。
    pub async fn close(&self) -> Result<()> {
        let _ = self.inner.eof().await;
        let _ = self.inner.close().await;
        Ok(())
    }
}
