//! 端到端集成测试：在进程内启动一个最小的 russh SSH 服务端，
//! 用 ssh-core 的客户端真实走一遍 TCP 握手 → 主机密钥 TOFU → 密码认证 → exec / 交互式 Shell。
//!
//! 不依赖外部网络或本机 sshd，任何平台 `cargo test` 都能跑。

use std::collections::HashSet;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::keys::agent::client::AgentClient;
use russh::server::{self, Msg, Server as _, Session};
use russh::{Channel, ChannelId};
use ssh_core::forward::{start_forward, ForwardKind, ForwardSpec};
use ssh_core::{
    private_key_needs_passphrase, Auth, ConnectOptions, HostKeyPolicy, HostKeyStatus, JumpHop,
    KnownHosts, ShellEvent, SshError, SshSession,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// 测试服务端接受公钥认证的用户公钥（对应 tests/fixtures/user_ed25519 与 user_ed25519_encrypted）。
fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn accepted_public_keys() -> Vec<russh::keys::PublicKey> {
    ["user_ed25519.pub", "user_ed25519_encrypted.pub"]
        .iter()
        .map(|name| {
            let raw = std::fs::read_to_string(fixture_path(name)).expect("读取测试公钥失败");
            russh::keys::PublicKey::from_openssh(&raw).expect("解析测试公钥失败")
        })
        .collect()
}

/// 测试用 SSH 服务端：接受 deploy/secret 密码或 deploy + 测试公钥，exec 回显 "ran: <cmd>"，
/// 交互式 Shell 先发欢迎语再回显所有输入；
/// direct-tcpip 请求目标为 `echo.test` 时进入回显模式（用于测试 -L / -D），
/// 其他目标则真实建立 TCP 代理（用于测试 ProxyJump）。
#[derive(Clone, Default)]
struct TestServer {
    /// 处于回显模式的 direct-tcpip 通道
    forward_channels: Arc<Mutex<HashSet<ChannelId>>>,
    /// 处于代理模式（ChannelStream 自行读写）的 direct-tcpip 通道，handler 不参与
    proxy_channels: Arc<Mutex<HashSet<ChannelId>>>,
}

impl server::Server for TestServer {
    type Handler = TestServer;

    fn new_client(&mut self, _peer: Option<SocketAddr>) -> Self::Handler {
        TestServer::default()
    }
}

impl server::Handler for TestServer {
    type Error = russh::Error;

    async fn auth_password(
        &mut self,
        user: &str,
        password: &str,
    ) -> Result<server::Auth, Self::Error> {
        if user == "deploy" && password == "secret" {
            Ok(server::Auth::Accept)
        } else {
            Ok(server::Auth::reject())
        }
    }

    async fn auth_publickey(
        &mut self,
        user: &str,
        key: server::VerifiedPublicKey<'_>,
    ) -> Result<server::Auth, Self::Error> {
        let known = accepted_public_keys();
        // 只比较密钥本身，注释不参与比较
        if user == "deploy"
            && known
                .iter()
                .any(|k| k.key_data() == key.public_key.key_data())
        {
            Ok(server::Auth::Accept)
        } else {
            Ok(server::Auth::reject())
        }
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn pty_request(
        &mut self,
        channel: ChannelId,
        _term: &str,
        _col_width: u32,
        _row_height: u32,
        _pix_width: u32,
        _pix_height: u32,
        _modes: &[(russh::Pty, u32)],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        session.data(channel, "welcome\r\n")?;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let cmd = String::from_utf8_lossy(data).to_string();
        session.channel_success(channel)?;
        session.data(channel, format!("ran: {cmd}\n"))?;
        session.exit_status_request(channel, 0)?;
        session.eof(channel)?;
        session.close(channel)?;
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let echo_mode = self
            .forward_channels
            .lock()
            .map(|set| set.contains(&channel))
            .unwrap_or(false);
        let proxy_mode = self
            .proxy_channels
            .lock()
            .map(|set| set.contains(&channel))
            .unwrap_or(false);
        if proxy_mode {
            // 代理通道由 ChannelStream 读写，handler 不重复处理
            return Ok(());
        }
        if echo_mode {
            // 转发通道：原样回显
            session.data(channel, data.to_vec())?;
        } else {
            session.data(channel, format!("echo: {}", String::from_utf8_lossy(data)))?;
        }
        Ok(())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: server::ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        if host_to_connect == "echo.test" {
            if let Ok(mut set) = self.forward_channels.lock() {
                set.insert(channel.id());
            }
            return Ok(());
        }

        // 代理模式：真实连接目标 TCP 并双向转发
        if let Ok(mut set) = self.proxy_channels.lock() {
            set.insert(channel.id());
        }
        let host = host_to_connect.to_string();
        let port = port_to_connect as u16;
        tokio::spawn(async move {
            if let Ok(mut tcp) = TcpStream::connect((host.as_str(), port)).await {
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
            }
        });
        Ok(())
    }
}

/// 在 127.0.0.1 的随机端口启动测试服务端，返回端口。
async fn start_server() -> u16 {
    let key = russh::keys::load_secret_key(
        concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/host_ed25519"),
        None,
    )
    .expect("加载测试主机密钥失败");

    let config = Arc::new(server::Config {
        keys: vec![key],
        // 测试里不需要等 1 秒的认证拒绝延迟
        auth_rejection_time: Duration::from_millis(10),
        auth_rejection_time_initial: Some(Duration::ZERO),
        inactivity_timeout: Some(Duration::from_secs(30)),
        ..Default::default()
    });

    let socket = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = socket.local_addr().unwrap().port();

    tokio::spawn(async move {
        let mut sh = TestServer::default();
        let _ = sh.run_on_socket(config, &socket).await;
    });

    port
}

fn temp_path(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("FerroSSH-e2e-{tag}-{nanos}"))
}

fn opts(port: u16, password: &str, policy: HostKeyPolicy) -> ConnectOptions {
    ConnectOptions {
        host: "127.0.0.1".into(),
        port,
        user: "deploy".into(),
        auth: Auth::Password(password.into()),
        host_key_policy: policy,
        jumps: Vec::new(),
    }
}

#[tokio::test]
async fn tofu_flow_accepts_known_host_and_rejects_mismatch() {
    let port = start_server().await;
    let path = temp_path("tofu");
    let kh = KnownHosts::load(&path);

    // 1. 首次连接：未知主机密钥被拒绝，且此时尚未发送任何认证信息
    let err = SshSession::connect(&opts(port, "secret", HostKeyPolicy::Strict(kh.clone())))
        .await
        .err()
        .expect("首次连接应返回 HostKeyUnknown");
    let SshError::HostKeyUnknown { fingerprint, .. } = err else {
        panic!("期望 HostKeyUnknown，实际为 {err:?}");
    };
    assert!(
        fingerprint.starts_with("SHA256:"),
        "指纹格式异常: {fingerprint}"
    );

    // 2. 用户确认后以 TrustAndRecord 重试：认证成功并写入 known_hosts
    let session = SshSession::connect(&opts(
        port,
        "secret",
        HostKeyPolicy::TrustAndRecord(kh.clone()),
    ))
    .await
    .expect("信任并记录后应连接成功");
    assert_eq!(session.host_key_fingerprint(), fingerprint);
    assert_eq!(
        kh.check("127.0.0.1", port, &fingerprint),
        HostKeyStatus::Match
    );
    let _ = session.disconnect().await;

    // 3. 再次连接：严格模式直接通过
    let session = SshSession::connect(&opts(port, "secret", HostKeyPolicy::Strict(kh.clone())))
        .await
        .expect("已记录的主机应通过严格校验");
    let _ = session.disconnect().await;

    // 4. 指纹被篡改：必须拒绝（防中间人）
    let bad = KnownHosts::load(temp_path("tofu-bad"));
    bad.record("127.0.0.1", port, "SHA256:WRONG").unwrap();
    let err = SshSession::connect(&opts(port, "secret", HostKeyPolicy::Strict(bad.clone())))
        .await
        .err()
        .expect("指纹不一致应返回 HostKeyMismatch");
    assert!(
        matches!(err, SshError::HostKeyMismatch { ref expected, .. } if expected == "SHA256:WRONG"),
        "期望 HostKeyMismatch，实际为 {err:?}"
    );

    // 5. 即使调用方在指纹不一致时误传 TrustAndRecord，也必须拒绝且不覆盖已有记录
    let err = SshSession::connect(&opts(
        port,
        "secret",
        HostKeyPolicy::TrustAndRecord(bad.clone()),
    ))
    .await
    .err()
    .expect("指纹不一致时 TrustAndRecord 也必须返回 HostKeyMismatch");
    assert!(
        matches!(err, SshError::HostKeyMismatch { ref expected, .. } if expected == "SHA256:WRONG"),
        "期望 HostKeyMismatch，实际为 {err:?}"
    );
    assert_eq!(
        bad.check("127.0.0.1", port, &fingerprint),
        HostKeyStatus::Mismatch {
            expected: "SHA256:WRONG".to_string(),
            actual: fingerprint.clone(),
        },
        "已有记录不得被覆盖"
    );

    let _ = std::fs::remove_file(&path);
}

#[tokio::test]
async fn wrong_password_is_rejected() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("auth"));

    let err = SshSession::connect(&opts(port, "wrong", HostKeyPolicy::TrustAndRecord(kh)))
        .await
        .err()
        .expect("错误密码应返回 Auth 错误");
    assert!(matches!(err, SshError::Auth { .. }), "实际为 {err:?}");
}

#[tokio::test]
async fn exec_returns_stdout_and_exit_status() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("exec"));
    let session = SshSession::connect(&opts(port, "secret", HostKeyPolicy::TrustAndRecord(kh)))
        .await
        .unwrap();

    let out = session.exec("uname -a").await.unwrap();
    assert_eq!(out.exit_status, Some(0));
    assert_eq!(String::from_utf8_lossy(&out.stdout), "ran: uname -a\n");
    assert!(out.stderr.is_empty());

    let _ = session.disconnect().await;
}

#[tokio::test]
async fn interactive_shell_streams_both_ways() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("shell"));
    let session = SshSession::connect(&opts(port, "secret", HostKeyPolicy::TrustAndRecord(kh)))
        .await
        .unwrap();

    let (mut reader, writer) = session
        .open_shell("xterm-256color", 80, 24)
        .await
        .expect("打开交互式 Shell 失败");

    // 等待服务端欢迎语
    let mut seen = Vec::new();
    while !String::from_utf8_lossy(&seen).contains("welcome") {
        match tokio::time::timeout(Duration::from_secs(5), reader.next_event())
            .await
            .expect("等待欢迎语超时")
        {
            ShellEvent::Data(data) => seen.extend_from_slice(&data),
            other => panic!("未预期的事件: {other:?}"),
        }
    }

    // 发送输入并调整窗口大小，服务端应回显
    writer.write(b"ping").await.unwrap();
    writer.resize(100, 40).await.unwrap();

    let mut echo = Vec::new();
    while !String::from_utf8_lossy(&echo).contains("echo: ping") {
        match tokio::time::timeout(Duration::from_secs(5), reader.next_event())
            .await
            .expect("等待回显超时")
        {
            ShellEvent::Data(data) => echo.extend_from_slice(&data),
            other => panic!("未预期的事件: {other:?}"),
        }
    }

    writer.close().await.unwrap();
    let _ = session.disconnect().await;
}

#[tokio::test]
async fn local_forward_tunnels_tcp_through_direct_tcpip() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("forward-l"));
    let session = Arc::new(
        SshSession::connect(&opts(port, "secret", HostKeyPolicy::TrustAndRecord(kh)))
            .await
            .unwrap(),
    );

    let handle = start_forward(
        session.clone(),
        ForwardSpec {
            kind: ForwardKind::Local,
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: "echo.test".into(),
            target_port: 80,
        },
    )
    .await
    .expect("启动本地转发失败");
    assert_ne!(handle.bind_port, 0);
    assert!(handle.describe().starts_with("-L 127.0.0.1:"));

    let mut tcp = TcpStream::connect(("127.0.0.1", handle.bind_port))
        .await
        .unwrap();
    tcp.write_all(b"hello-tunnel").await.unwrap();
    let mut buf = [0u8; 12];
    tokio::time::timeout(Duration::from_secs(5), tcp.read_exact(&mut buf))
        .await
        .expect("等待隧道回显超时")
        .unwrap();
    assert_eq!(&buf, b"hello-tunnel");

    let bound_port = handle.bind_port;
    handle.stop().await;
    // 停止后监听端口应已释放
    assert!(
        TcpListener::bind(("127.0.0.1", bound_port)).await.is_ok(),
        "停止转发后端口应被释放"
    );

    let _ = session.disconnect().await;
}

#[tokio::test]
async fn dynamic_forward_speaks_socks5() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("forward-d"));
    let session = Arc::new(
        SshSession::connect(&opts(port, "secret", HostKeyPolicy::TrustAndRecord(kh)))
            .await
            .unwrap(),
    );

    let handle = start_forward(
        session.clone(),
        ForwardSpec {
            kind: ForwardKind::Dynamic,
            bind_host: "127.0.0.1".into(),
            bind_port: 0,
            target_host: String::new(),
            target_port: 0,
        },
    )
    .await
    .expect("启动动态转发失败");

    let mut tcp = TcpStream::connect(("127.0.0.1", handle.bind_port))
        .await
        .unwrap();

    // SOCKS5 握手：版本 5，1 种方法，无认证
    tcp.write_all(&[5, 1, 0]).await.unwrap();
    let mut reply = [0u8; 2];
    tcp.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply, [5, 0]);

    // CONNECT 到域名 echo.test:80
    let host = b"echo.test";
    let mut req = vec![5, 1, 0, 3, host.len() as u8];
    req.extend_from_slice(host);
    req.extend_from_slice(&80u16.to_be_bytes());
    tcp.write_all(&req).await.unwrap();
    let mut resp = [0u8; 10];
    tcp.read_exact(&mut resp).await.unwrap();
    assert_eq!(&resp[..2], &[5, 0]);

    tcp.write_all(b"socks-hello").await.unwrap();
    let mut buf = [0u8; 11];
    tokio::time::timeout(Duration::from_secs(5), tcp.read_exact(&mut buf))
        .await
        .expect("等待 SOCKS5 回显超时")
        .unwrap();
    assert_eq!(&buf, b"socks-hello");

    handle.stop().await;
    let _ = session.disconnect().await;
}

#[tokio::test]
async fn connects_through_jump_host_and_records_both_keys() {
    let target_port = start_server().await;
    let jump_port = start_server().await;
    let kh = KnownHosts::load(temp_path("jump"));
    let opts = ConnectOptions {
        host: "127.0.0.1".into(),
        port: target_port,
        user: "deploy".into(),
        auth: Auth::Password("secret".into()),
        host_key_policy: HostKeyPolicy::TrustAndRecord(kh.clone()),
        jumps: vec![JumpHop {
            alias: "jump".into(),
            host: "127.0.0.1".into(),
            port: jump_port,
            user: "deploy".into(),
            auth: Auth::Password("secret".into()),
        }],
    };

    let session = SshSession::connect(&opts)
        .await
        .expect("经跳板机连接应成功");
    let out = session.exec("uname -a").await.unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout), "ran: uname -a\n");

    // 跳板机与目标主机的指纹都应已写入 known_hosts（测试服务端共用同一主机密钥）
    let fingerprint = session.host_key_fingerprint().to_string();
    assert_eq!(
        kh.check("127.0.0.1", jump_port, &fingerprint),
        HostKeyStatus::Match
    );
    assert_eq!(
        kh.check("127.0.0.1", target_port, &fingerprint),
        HostKeyStatus::Match
    );
    let _ = session.disconnect().await;

    // 严格模式下未知的跳板机指纹必须先经过用户确认（返回 HostKeyUnknown 且端口为跳板机端口）
    let strict_opts = ConnectOptions {
        host_key_policy: HostKeyPolicy::Strict(KnownHosts::load(temp_path("jump-strict"))),
        ..opts
    };
    let err = SshSession::connect(&strict_opts)
        .await
        .err()
        .expect("未知跳板机指纹应返回 HostKeyUnknown");
    match err {
        SshError::HostKeyUnknown { port, .. } => assert_eq!(port, jump_port),
        other => panic!("期望 HostKeyUnknown，实际为 {other:?}"),
    }
}

/// 启动一个进程内 ssh-agent（Windows 命名管道 / Unix socket），
/// 可选地把一把私钥加入其中（等价于 `ssh-add`）。返回 agent 地址。
async fn start_test_agent(key: Option<&russh::keys::PrivateKey>) -> PathBuf {
    let addr = spawn_agent_server();
    // 服务端监听是异步建立的，轮询直到能连上
    for _ in 0..100 {
        if let Some(mut client) = connect_test_agent(&addr).await {
            if let Some(key) = key {
                client
                    .add_identity(key, &[])
                    .await
                    .expect("向测试 agent 添加身份失败");
            }
            return addr;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("测试 agent 未就绪: {}", addr.display());
}

#[cfg(windows)]
fn spawn_agent_server() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!(r"\\.\pipe\FerroSSH-test-agent-{nanos}");
    let pipe_name = name.clone();
    // 每次有客户端连入并结束后，再创建一个新的管道实例等待下一个连接
    let listener = futures::stream::unfold((), move |_| {
        let pipe_name = pipe_name.clone();
        async move {
            let server = tokio::net::windows::named_pipe::ServerOptions::new()
                .create(&pipe_name)
                .ok()?;
            if server.connect().await.is_err() {
                return None;
            }
            Some((Ok::<_, std::io::Error>(server), ()))
        }
    });
    tokio::spawn(async move {
        let _ = russh::keys::agent::server::serve(Box::pin(listener), ()).await;
    });
    PathBuf::from(name)
}

#[cfg(unix)]
fn spawn_agent_server() -> PathBuf {
    let path = temp_path("agent.sock");
    let listener = tokio::net::UnixListener::bind(&path).expect("绑定测试 agent socket 失败");
    let listener = Arc::new(listener);
    let stream = futures::stream::unfold(listener, |listener| async move {
        let item = listener.accept().await.map(|(stream, _)| stream);
        Some((item, listener))
    });
    tokio::spawn(async move {
        let _ = russh::keys::agent::server::serve(Box::pin(stream), ()).await;
    });
    path
}

#[cfg(windows)]
async fn connect_test_agent(
    addr: &Path,
) -> Option<AgentClient<tokio::net::windows::named_pipe::NamedPipeClient>> {
    AgentClient::connect_named_pipe(addr).await.ok()
}

#[cfg(unix)]
async fn connect_test_agent(addr: &Path) -> Option<AgentClient<tokio::net::UnixStream>> {
    AgentClient::connect_uds(addr).await.ok()
}

#[tokio::test]
async fn private_key_auth_supports_encrypted_keys() {
    let port = start_server().await;
    let kh = KnownHosts::load(temp_path("key-auth"));

    let plain = fixture_path("user_ed25519");
    let encrypted = fixture_path("user_ed25519_encrypted");

    // 口令需求判断：未加密 / 已加密
    assert!(!private_key_needs_passphrase(&plain).unwrap());
    assert!(private_key_needs_passphrase(&encrypted).unwrap());

    let mut o = opts(port, "", HostKeyPolicy::TrustAndRecord(kh));
    o.user = "deploy".into();

    // 1. 未加密私钥：直接认证成功
    o.auth = Auth::PrivateKey {
        path: plain,
        passphrase: None,
    };
    let session = SshSession::connect(&o).await.expect("未加密私钥应认证成功");
    let _ = session.disconnect().await;

    // 2. 加密私钥但未提供口令：明确返回 PrivateKeyEncrypted（上层据此询问口令）
    o.auth = Auth::PrivateKey {
        path: encrypted.clone(),
        passphrase: None,
    };
    let err = SshSession::connect(&o).await.err().expect("缺少口令应失败");
    assert!(
        matches!(err, SshError::PrivateKeyEncrypted { .. }),
        "期望 PrivateKeyEncrypted，实际为 {err:?}"
    );

    // 3. 口令错误：返回 PrivateKeyDecrypt
    o.auth = Auth::PrivateKey {
        path: encrypted.clone(),
        passphrase: Some("wrong-passphrase".into()),
    };
    let err = SshSession::connect(&o).await.err().expect("错误口令应失败");
    assert!(
        matches!(err, SshError::PrivateKeyDecrypt { .. }),
        "期望 PrivateKeyDecrypt，实际为 {err:?}"
    );

    // 4. 正确口令：认证成功
    o.auth = Auth::PrivateKey {
        path: encrypted,
        passphrase: Some("test-passphrase".into()),
    };
    let session = SshSession::connect(&o).await.expect("正确口令应认证成功");
    let out = session.exec("id").await.unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout), "ran: id\n");
    let _ = session.disconnect().await;
}

#[tokio::test]
async fn agent_auth_signs_with_identity_from_agent() {
    let port = start_server().await;

    // 1. agent 中持有测试私钥：认证成功，私钥全程不经过客户端
    let key =
        russh::keys::load_secret_key(fixture_path("user_ed25519"), None).expect("加载测试私钥失败");
    let agent_addr = start_test_agent(Some(&key)).await;

    let mut o = opts(
        port,
        "",
        HostKeyPolicy::TrustAndRecord(KnownHosts::load(temp_path("agent-auth"))),
    );
    o.auth = Auth::Agent {
        sock: Some(agent_addr),
    };
    let session = SshSession::connect(&o).await.expect("ssh-agent 认证应成功");
    let out = session.exec("whoami").await.unwrap();
    assert_eq!(String::from_utf8_lossy(&out.stdout), "ran: whoami\n");
    let _ = session.disconnect().await;

    // 2. agent 中没有任何身份：返回明确的 Agent 错误
    let empty_addr = start_test_agent(None).await;
    o.host_key_policy = HostKeyPolicy::TrustAndRecord(KnownHosts::load(temp_path("agent-empty")));
    o.auth = Auth::Agent {
        sock: Some(empty_addr),
    };
    let err = SshSession::connect(&o)
        .await
        .err()
        .expect("空 agent 应失败");
    match err {
        SshError::Agent(msg) => assert!(msg.contains("没有任何身份"), "错误信息不明确: {msg}"),
        other => panic!("期望 Agent 错误，实际为 {other:?}"),
    }

    // 3. agent 地址不可达：返回 Agent 错误而不是 panic
    o.auth = Auth::Agent {
        sock: Some(temp_path("missing-agent")),
    };
    let err = SshSession::connect(&o)
        .await
        .err()
        .expect("不可达 agent 应失败");
    assert!(matches!(err, SshError::Agent(_)), "实际为 {err:?}");
}
