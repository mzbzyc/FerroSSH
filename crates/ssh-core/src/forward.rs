//! 端口转发：本地转发（-L）、远程转发（-R）、动态 SOCKS5 代理（-D）。
//!
//! 三种转发都复用同一条已认证的 `SshSession`：
//! - 本地转发：在本机监听 TCP 端口，每个连接通过 `direct-tcpip` 通道转到远端可达的目标；
//! - 动态转发：在本机监听 SOCKS5（无认证、仅 CONNECT），按请求的目标建立 `direct-tcpip` 通道；
//! - 远程转发：请求服务端监听端口（`tcpip_forward`），服务端有连接进来时由
//!   `ClientHandler::server_channel_open_forwarded_tcpip` 交给路由任务，再连到本机目标。
//!
//! 每个转发由 `ForwardHandle` 表示，调用 `stop()`（或直接 drop）即关闭监听并释放端口。

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

use crate::error::{Result, SshError};
use crate::session::{ForwardedChannel, RemoteRoutes, SshSession};

/// 转发类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForwardKind {
    /// 本地转发：本机监听 -> 经 SSH 到远端可达目标（`ssh -L`）
    Local,
    /// 远程转发：远端监听 -> 经 SSH 到本机可达目标（`ssh -R`）
    Remote,
    /// 动态转发：本机 SOCKS5 代理（`ssh -D`）
    Dynamic,
}

impl ForwardKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ForwardKind::Local => "local",
            ForwardKind::Remote => "remote",
            ForwardKind::Dynamic => "dynamic",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "local" | "l" | "-l" => Some(ForwardKind::Local),
            "remote" | "r" | "-r" => Some(ForwardKind::Remote),
            "dynamic" | "d" | "-d" | "socks5" => Some(ForwardKind::Dynamic),
            _ => None,
        }
    }
}

/// 一条转发的配置。
#[derive(Debug, Clone)]
pub struct ForwardSpec {
    pub kind: ForwardKind,
    /// Local / Dynamic：本机监听地址；Remote：远端监听地址
    pub bind_host: String,
    /// 监听端口；为 0 时由系统（Local/Dynamic）或服务端（Remote）分配
    pub bind_port: u16,
    /// Local / Remote 的目标主机（Dynamic 忽略）
    pub target_host: String,
    /// Local / Remote 的目标端口（Dynamic 忽略）
    pub target_port: u16,
}

/// 正在运行的转发。drop 即停止。
pub struct ForwardHandle {
    pub kind: ForwardKind,
    /// 实际生效的监听地址
    pub bind_host: String,
    /// 实际生效的监听端口（请求端口为 0 时是系统/服务端分配的端口）
    pub bind_port: u16,
    pub target_host: String,
    pub target_port: u16,
    cancel: Option<watch::Sender<bool>>,
    task: JoinHandle<()>,
}

impl ForwardHandle {
    /// 供 UI / 日志展示的一行描述。
    pub fn describe(&self) -> String {
        match self.kind {
            ForwardKind::Local => format!(
                "-L {}:{} -> {}:{}",
                self.bind_host, self.bind_port, self.target_host, self.target_port
            ),
            ForwardKind::Remote => format!(
                "-R {}:{} -> {}:{}",
                self.bind_host, self.bind_port, self.target_host, self.target_port
            ),
            ForwardKind::Dynamic => format!("-D socks5://{}:{}", self.bind_host, self.bind_port),
        }
    }

    /// 停止转发并等待监听任务退出（端口已释放）。
    pub async fn stop(mut self) {
        if let Some(tx) = self.cancel.take() {
            let _ = tx.send(true);
        }
        let _ = (&mut self.task).await;
    }
}

impl Drop for ForwardHandle {
    fn drop(&mut self) {
        if let Some(tx) = self.cancel.take() {
            let _ = tx.send(true);
        }
    }
}

/// 等待取消信号（true 或发送端被丢弃都视为停止）。
/// 单独包一层是为了让 `watch::Ref` 不跨 await 出现在 select 分支里（保持 future 为 Send）。
async fn wait_stopped(cancel: &mut watch::Receiver<bool>) {
    let _ = cancel.wait_for(|stopped| *stopped).await;
}

/// 启动一条转发。
pub async fn start_forward(session: Arc<SshSession>, spec: ForwardSpec) -> Result<ForwardHandle> {
    let bind_host = if spec.bind_host.trim().is_empty() {
        "127.0.0.1".to_string()
    } else {
        spec.bind_host.trim().to_string()
    };

    match spec.kind {
        ForwardKind::Local => {
            let listener = TcpListener::bind((bind_host.as_str(), spec.bind_port))
                .await
                .map_err(|e| {
                    SshError::Forward(format!("无法监听本地 {bind_host}:{}：{e}", spec.bind_port))
                })?;
            let addr = listener.local_addr()?;
            let (cancel_tx, cancel_rx) = watch::channel(false);
            let target_host = spec.target_host.clone();
            let target_port = spec.target_port;
            let task = tokio::spawn(local_accept_loop(
                session,
                listener,
                target_host,
                target_port,
                cancel_rx,
            ));
            Ok(ForwardHandle {
                kind: spec.kind,
                bind_host: addr.ip().to_string(),
                bind_port: addr.port(),
                target_host: spec.target_host,
                target_port: spec.target_port,
                cancel: Some(cancel_tx),
                task,
            })
        }

        ForwardKind::Dynamic => {
            let listener = TcpListener::bind((bind_host.as_str(), spec.bind_port))
                .await
                .map_err(|e| {
                    SshError::Forward(format!("无法监听本地 {bind_host}:{}：{e}", spec.bind_port))
                })?;
            let addr = listener.local_addr()?;
            let (cancel_tx, cancel_rx) = watch::channel(false);
            let task = tokio::spawn(dynamic_accept_loop(session, listener, cancel_rx));
            Ok(ForwardHandle {
                kind: spec.kind,
                bind_host: addr.ip().to_string(),
                bind_port: addr.port(),
                target_host: String::new(),
                target_port: 0,
                cancel: Some(cancel_tx),
                task,
            })
        }

        ForwardKind::Remote => {
            let returned = session
                .tcpip_forward(&bind_host, spec.bind_port)
                .await
                .map_err(|e| {
                    SshError::Forward(format!(
                        "服务端拒绝远程转发 {bind_host}:{}：{e}",
                        spec.bind_port
                    ))
                })?;
            // 服务端只在请求端口为 0 时返回分配的端口，否则返回 0
            let actual_port = if spec.bind_port == 0 {
                returned as u16
            } else {
                spec.bind_port
            };
            if actual_port == 0 {
                return Err(SshError::Forward(
                    "服务端未返回分配到的远程端口".to_string(),
                ));
            }

            {
                let mut routes = session
                    .remote_routes()
                    .lock()
                    .map_err(|_| SshError::Forward("远程转发路由表锁异常".to_string()))?;
                routes.insert(actual_port, (spec.target_host.clone(), spec.target_port));
            }

            let (cancel_tx, mut cancel_rx) = watch::channel(false);
            let task_session = session.clone();
            let task_bind_host = bind_host.clone();
            let task = tokio::spawn(async move {
                wait_stopped(&mut cancel_rx).await;
                let _ = task_session
                    .cancel_tcpip_forward(&task_bind_host, actual_port)
                    .await;
                if let Ok(mut routes) = task_session.remote_routes().lock() {
                    routes.remove(&actual_port);
                }
            });

            Ok(ForwardHandle {
                kind: spec.kind,
                bind_host,
                bind_port: actual_port,
                target_host: spec.target_host,
                target_port: spec.target_port,
                cancel: Some(cancel_tx),
                task,
            })
        }
    }
}

/// 本地转发的 accept 循环：每个进来的 TCP 连接开一条 `direct-tcpip` 通道并双向拷贝。
async fn local_accept_loop(
    session: Arc<SshSession>,
    listener: TcpListener,
    target_host: String,
    target_port: u16,
    cancel: watch::Receiver<bool>,
) {
    loop {
        let mut stop = cancel.clone();
        tokio::select! {
            _ = wait_stopped(&mut stop) => break,
            accepted = listener.accept() => {
                match accepted {
                    Ok((tcp, peer)) => {
                        let session = session.clone();
                        let target_host = target_host.clone();
                        let cancel = cancel.clone();
                        tokio::spawn(async move {
                            bridge_local(session, tcp, peer, target_host, target_port, cancel).await;
                        });
                    }
                    Err(_) => {
                        // 例如文件描述符耗尽：稍等后重试，避免空转
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }
    }
}

async fn bridge_local(
    session: Arc<SshSession>,
    mut tcp: TcpStream,
    peer: SocketAddr,
    target_host: String,
    target_port: u16,
    mut cancel: watch::Receiver<bool>,
) {
    let mut stream = match session
        .open_direct_tcpip(
            &target_host,
            target_port,
            &peer.ip().to_string(),
            peer.port() as u32,
        )
        .await
    {
        Ok(stream) => stream,
        Err(_) => return,
    };
    let _ = tcp.set_nodelay(true);

    tokio::select! {
        _ = wait_stopped(&mut cancel) => {}
        _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream) => {}
    }
}

/// 动态转发的 accept 循环：每个进来的 TCP 连接按 SOCKS5 协议处理。
async fn dynamic_accept_loop(
    session: Arc<SshSession>,
    listener: TcpListener,
    cancel: watch::Receiver<bool>,
) {
    loop {
        let mut stop = cancel.clone();
        tokio::select! {
            _ = wait_stopped(&mut stop) => break,
            accepted = listener.accept() => {
                match accepted {
                    Ok((tcp, peer)) => {
                        let session = session.clone();
                        let cancel = cancel.clone();
                        tokio::spawn(async move {
                            handle_socks5(session, tcp, peer, cancel).await;
                        });
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }
    }
}

/// 最小 SOCKS5 服务端：无认证，只支持 CONNECT（TCP），域名交给远端解析。
async fn handle_socks5(
    session: Arc<SshSession>,
    mut tcp: TcpStream,
    peer: SocketAddr,
    mut cancel: watch::Receiver<bool>,
) {
    let _ = tcp.set_nodelay(true);

    // 1. 握手：VER=5, NMETHODS, METHODS...
    let mut head = [0u8; 2];
    if tcp.read_exact(&mut head).await.is_err() || head[0] != 5 {
        return;
    }
    let mut methods = vec![0u8; head[1] as usize];
    if tcp.read_exact(&mut methods).await.is_err() {
        return;
    }
    // 只支持无认证（0x00）
    if tcp.write_all(&[5, 0]).await.is_err() {
        return;
    }

    // 2. 请求：VER CMD RSV ATYP DST.ADDR DST.PORT
    let mut req = [0u8; 4];
    if tcp.read_exact(&mut req).await.is_err() {
        return;
    }
    if req[0] != 5 || req[1] != 1 {
        // 命令不支持（只支持 CONNECT）
        let _ = tcp.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await;
        return;
    }

    let host = match req[3] {
        1 => {
            let mut ip = [0u8; 4];
            if tcp.read_exact(&mut ip).await.is_err() {
                return;
            }
            std::net::Ipv4Addr::from(ip).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            if tcp.read_exact(&mut len).await.is_err() {
                return;
            }
            let mut name = vec![0u8; len[0] as usize];
            if tcp.read_exact(&mut name).await.is_err() {
                return;
            }
            String::from_utf8_lossy(&name).to_string()
        }
        4 => {
            let mut ip = [0u8; 16];
            if tcp.read_exact(&mut ip).await.is_err() {
                return;
            }
            std::net::Ipv6Addr::from(ip).to_string()
        }
        _ => {
            // 地址类型不支持
            let _ = tcp.write_all(&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0]).await;
            return;
        }
    };
    let mut port_buf = [0u8; 2];
    if tcp.read_exact(&mut port_buf).await.is_err() {
        return;
    }
    let port = u16::from_be_bytes(port_buf);

    // 3. 建立 direct-tcpip 通道；失败时回 SOCKS5 通用失败
    let mut stream = match session
        .open_direct_tcpip(&host, port, &peer.ip().to_string(), peer.port() as u32)
        .await
    {
        Ok(stream) => stream,
        Err(_) => {
            let _ = tcp.write_all(&[5, 1, 0, 1, 0, 0, 0, 0, 0, 0]).await;
            return;
        }
    };

    // 成功应答：BND.ADDR / BND.PORT 用 0.0.0.0:0 占位
    if tcp
        .write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
        .await
        .is_err()
    {
        return;
    }

    tokio::select! {
        _ = wait_stopped(&mut cancel) => {}
        _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream) => {}
    }
}

/// 远程转发路由任务：由 `SshSession::connect` 启动，随会话生命周期结束。
///
/// 服务端每送来一个 forwarded-tcpip 通道，就按远端监听端口查路由表，
/// 连接本机目标并双向拷贝；查不到路由则直接丢弃（关闭通道）。
pub(crate) fn spawn_remote_router(
    mut rx: mpsc::UnboundedReceiver<ForwardedChannel>,
    routes: RemoteRoutes,
) {
    tokio::spawn(async move {
        while let Some(fw) = rx.recv().await {
            let target = routes
                .lock()
                .ok()
                .and_then(|map| map.get(&(fw.connected_port as u16)).cloned());
            let Some((host, port)) = target else {
                drop(fw.channel);
                continue;
            };

            tokio::spawn(async move {
                let Ok(mut tcp) = TcpStream::connect((host.as_str(), port)).await else {
                    return;
                };
                let _ = tcp.set_nodelay(true);
                let mut stream = fw.channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
            });
        }
    });
}
