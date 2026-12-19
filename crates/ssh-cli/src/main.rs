//! ferrossh-cli：验证 ssh-core 的最小可运行客户端。
//!
//! 用法示例：
//!   cargo run -p ssh-cli -- list
//!   cargo run -p ssh-cli -- exec web-prod -- "uname -a"
//!   cargo run -p ssh-cli -- ls web-prod /var/log
//!   cargo run -p ssh-cli -- get web-prod /var/log/syslog ./syslog
//!   cargo run -p ssh-cli -- put web-prod ./app.tar.gz /tmp/app.tar.gz
//!   cargo run -p ssh-cli -- shell web-prod
//!   cargo run -p ssh-cli -- --save-password shell web-prod   # 密码存入系统钥匙串
//!   cargo run -p ssh-cli -- --jump bastion exec web-prod -- "uname -a"
//!   cargo run -p ssh-cli -- forward web-prod -L 8080:127.0.0.1:80 -D 1080
//!   cargo run -p ssh-cli -- --agent exec web-prod -- "uname -a"
//!   FERROSSH_PASSPHRASE='***' cargo run -p ssh-cli -- -i ~/.ssh/id_ed25519 shell web-prod
//!   FERROSSH_PASSWORD='***' cargo run -p ssh-cli -- exec web-prod -- "uname -a"
//!   cargo run -p ssh-cli -- sessions list
//!   cargo run -p ssh-cli -- sessions import-mobaxterm /path/to/MobaXterm.ini
//!   cargo run -p ssh-cli -- sessions export --format ssh-config --output ./ssh_config

use std::io::Write;
use std::path::{Path, PathBuf};

use clap::{Parser, Subcommand};
use crossterm::event::{Event, KeyCode, KeyEventKind};
use ssh_core::{
    Auth, AuthRef, ConnectOptions, ForwardKind, ForwardSpec, HostKeyPolicy, KnownHosts,
    SessionStore, SshConfig, SshError, SshSession,
};

#[derive(Parser)]
#[command(
    name = "ferrossh-cli",
    version,
    about = "最小可运行的 Rust SSH 客户端（russh 0.66）"
)]
struct Cli {
    /// 覆盖 ssh config 中的 User
    #[arg(long, global = true)]
    user: Option<String>,

    /// 覆盖 ssh config 中的 Port
    #[arg(long, short, global = true)]
    port: Option<u16>,

    /// 指定私钥文件（覆盖 ssh config 中的 IdentityFile）
    #[arg(long, short = 'i', global = true)]
    identity: Option<PathBuf>,

    /// 密码认证（默认禁用命令行明文，改用 FERROSSH_PASSWORD 环境变量或交互输入；
    /// 确需在命令行传参必须同时加 --insecure）
    #[arg(long, global = true)]
    password: Option<String>,

    /// 私钥口令（默认禁用命令行明文，改用 FERROSSH_PASSPHRASE 环境变量或交互输入；
    /// 确需在命令行传参必须同时加 --insecure）
    #[arg(long, global = true)]
    passphrase: Option<String>,

    /// 使用 ssh-agent 认证（优先于私钥与密码；自动探测 SSH_AUTH_SOCK / 平台默认 agent）
    #[arg(long, global = true)]
    agent: bool,

    /// 指定 ssh-agent 套接字或命名管道路径（隐含 --agent）
    #[arg(long, global = true, value_name = "PATH")]
    agent_sock: Option<PathBuf>,

    /// 密码认证成功后将密码保存到系统钥匙串
    #[arg(long, global = true)]
    save_password: bool,

    /// 跳过 known_hosts 校验，接受任意主机密钥（仅测试用，危险）
    #[arg(long, global = true)]
    insecure: bool,

    /// 指定 ssh config 路径（默认 ~/.ssh/config）
    #[arg(long, global = true)]
    config: Option<PathBuf>,

    /// 跳板机（ProxyJump）：[user@]host[:port]，多跳用逗号分隔，可用 ssh config 别名
    #[arg(long, global = true)]
    jump: Option<String>,

    /// 指定会话配置文件路径（默认 ~/.ferrossh/sessions.json，仅 sessions 子命令使用）
    #[arg(long, global = true, value_name = "PATH")]
    sessions_file: Option<PathBuf>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum SessionsAction {
    /// 列出已保存的会话
    List,
    /// 从 MobaXterm.ini 导入会话（不导入密码 / 口令，首次连接时补录）
    ImportMobaxterm {
        /// MobaXterm.ini 路径
        path: PathBuf,
    },
    /// 删除指定 id 的会话
    Delete {
        /// 会话 id（可用 sessions list 查看）
        id: String,
    },
    /// 导出保存的会话为 ssh config 或 MobaXterm 格式（不含密码 / 口令）
    Export {
        /// 输出格式：ssh-config | mobaxterm
        #[arg(long, value_parser = ["ssh-config", "mobaxterm"], default_value = "ssh-config")]
        format: String,
        /// 输出文件路径；不传则打印到标准输出
        #[arg(long, short)]
        output: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum Command {
    /// 列出 ~/.ssh/config 中定义的主机别名
    List,
    /// 在远端执行一条命令
    Exec {
        /// ssh config 中的别名，或直接写 host / IP
        host: String,
        #[arg(trailing_var_arg = true, required = true)]
        command: Vec<String>,
    },
    /// 通过 SFTP 列出远端目录
    Ls {
        host: String,
        #[arg(default_value = ".")]
        path: String,
    },
    /// 通过 SFTP 下载远端文件到本地
    Get {
        host: String,
        remote: String,
        local: PathBuf,
    },
    /// 通过 SFTP 上传本地文件到远端
    Put {
        host: String,
        local: PathBuf,
        remote: String,
    },
    /// 打开交互式 Shell（需要真实终端）
    Shell { host: String },
    /// 管理 FerroSSH 保存的会话（~/.ferrossh/sessions.json）
    Sessions {
        #[command(subcommand)]
        action: SessionsAction,
    },
    /// 建立端口转发（-L 本地 / -R 远程 / -D 动态 SOCKS5），按 Ctrl+C 结束
    Forward {
        host: String,
        /// 本地转发，格式 [bind_host:]bind_port:target_host:target_port，可重复
        #[arg(short = 'L', long = "local", value_name = "SPEC")]
        locals: Vec<String>,
        /// 远程转发，格式 [bind_host:]bind_port:target_host:target_port，可重复
        #[arg(short = 'R', long = "remote", value_name = "SPEC")]
        remotes: Vec<String>,
        /// 动态 SOCKS5 代理，格式 [bind_host:]bind_port，可重复
        #[arg(short = 'D', long = "dynamic", value_name = "SPEC")]
        dynamics: Vec<String>,
    },
}

#[tokio::main]
async fn main() {
    if let Err(err) = run().await {
        eprintln!("error: {err}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();

    // 命令行明文密码会出现在进程列表与 shell 历史中：默认禁用，--insecure 时才允许
    if !cli.insecure && (cli.password.is_some() || cli.passphrase.is_some()) {
        return Err(
            "为避免明文凭据出现在进程列表与 shell 历史中，--password / --passphrase 默认禁用；\
             请改用环境变量 FERROSSH_PASSWORD / FERROSSH_PASSPHRASE、交互式输入或管道输入，\
             确需在命令行传参请同时加 --insecure"
                .into(),
        );
    }

    match &cli.command {
        Command::List => {
            let cfg = load_config(&cli)?;
            let aliases = cfg.host_aliases();
            if aliases.is_empty() {
                println!("(no hosts found in ssh config)");
            }
            for alias in aliases {
                let resolved = cfg.resolve(&alias);
                println!(
                    "{:<20} -> {}@{}:{}",
                    alias,
                    resolved.user.as_deref().unwrap_or("-"),
                    resolved.hostname,
                    resolved.port
                );
            }
        }

        Command::Exec { host, command } => {
            let session = connect(&cli, host).await?;
            let joined = command.join(" ");
            let output = session.exec(&joined).await?;

            std::io::stdout().write_all(&output.stdout)?;
            std::io::stdout().flush()?;
            std::io::stderr().write_all(&output.stderr)?;

            let _ = session.disconnect().await;

            let code = output.exit_status.unwrap_or(0) as i32;
            if code != 0 {
                std::process::exit(code);
            }
        }

        Command::Ls { host, path } => {
            let session = connect(&cli, host).await?;
            let sftp = session.open_sftp().await?;
            let entries = sftp.list(path).await?;

            for entry in &entries {
                println!(
                    "{} {:>10}  {}",
                    if entry.is_dir { "d" } else { "-" },
                    human_size(entry.size),
                    entry.name
                );
            }

            let _ = session.disconnect().await;
        }

        Command::Get {
            host,
            remote,
            local,
        } => {
            let session = connect(&cli, host).await?;
            let sftp = session.open_sftp().await?;
            let mut last_mb = 0u64;
            let bytes = sftp
                .download_with_progress(remote, local, |done| {
                    let mb = done / (1024 * 1024);
                    if mb > last_mb {
                        last_mb = mb;
                        eprint!("\r  {mb} MB");
                    }
                })
                .await?;
            eprintln!("\n[ok] downloaded {bytes} bytes -> {}", local.display());
            let _ = session.disconnect().await;
        }

        Command::Put {
            host,
            local,
            remote,
        } => {
            let session = connect(&cli, host).await?;
            let sftp = session.open_sftp().await?;
            let mut last_mb = 0u64;
            let bytes = sftp
                .upload_with_progress(local, remote, |done| {
                    let mb = done / (1024 * 1024);
                    if mb > last_mb {
                        last_mb = mb;
                        eprint!("\r  {mb} MB");
                    }
                })
                .await?;
            eprintln!("\n[ok] uploaded {bytes} bytes -> {remote}");
            let _ = session.disconnect().await;
        }

        Command::Shell { host } => {
            let session = connect(&cli, host).await?;
            let (cols, rows) = crossterm::terminal::size().unwrap_or((120, 30));

            let guard = RawModeGuard::enable()?;
            let result = session
                .shell_interactive("xterm-256color", cols as u32, rows as u32)
                .await;
            drop(guard);

            let _ = session.disconnect().await;
            result?;
            println!();
        }

        Command::Sessions { action } => {
            let mut store = load_sessions(&cli)?;
            match action {
                SessionsAction::List => {
                    if store.profiles.is_empty() {
                        println!("(no saved sessions in {})", store.path().display());
                    }
                    for profile in &store.profiles {
                        let auth = match &profile.auth {
                            AuthRef::Keychain { .. } => "keychain",
                            AuthRef::PrivateKey { .. } => "private-key",
                            AuthRef::Agent => "agent",
                        };
                        let group = profile
                            .group
                            .as_deref()
                            .map(|g| format!(" [{g}]"))
                            .unwrap_or_default();
                        let hint = if profile.password_required {
                            "  (needs password)"
                        } else {
                            ""
                        };
                        println!(
                            "{:<38} {:<22} {}@{}:{}{}  ({}){}",
                            profile.id,
                            profile.name,
                            profile.user,
                            profile.host,
                            profile.port,
                            group,
                            auth,
                            hint
                        );
                    }
                }
                SessionsAction::ImportMobaxterm { path } => {
                    let summary = ssh_core::import_mobaxterm_file(&mut store, path)?;
                    store.save()?;
                    println!(
                        "[import] {} bookmarks: imported {}, skipped {}, need password {} -> {}",
                        summary.total,
                        summary.imported,
                        summary.skipped,
                        summary.password_required,
                        store.path().display()
                    );
                }
                SessionsAction::Delete { id } => {
                    if store.remove(id) {
                        store.save()?;
                        println!("[delete] {id}");
                    } else {
                        return Err(format!("会话不存在: {id}").into());
                    }
                }
                SessionsAction::Export { format, output } => {
                    let text = match format.as_str() {
                        "mobaxterm" => ssh_core::export_mobaxterm_ini(&store.profiles),
                        _ => ssh_core::export_ssh_config(&store.profiles),
                    };
                    match output {
                        Some(path) => {
                            std::fs::write(path, text)?;
                            println!(
                                "[export] {} sessions ({format}) -> {}",
                                store.profiles.len(),
                                path.display()
                            );
                        }
                        None => print!("{text}"),
                    }
                }
            }
        }

        Command::Forward {
            host,
            locals,
            remotes,
            dynamics,
        } => {
            if locals.is_empty() && remotes.is_empty() && dynamics.is_empty() {
                return Err("请至少指定一个 -L / -R / -D 转发规则".into());
            }
            let session = std::sync::Arc::new(connect(&cli, host).await?);
            let mut handles = Vec::new();

            let mut specs = Vec::new();
            for raw in locals {
                specs.push(parse_forward_spec(ForwardKind::Local, raw)?);
            }
            for raw in remotes {
                specs.push(parse_forward_spec(ForwardKind::Remote, raw)?);
            }
            for raw in dynamics {
                specs.push(parse_forward_spec(ForwardKind::Dynamic, raw)?);
            }

            for spec in specs {
                let handle = ssh_core::start_forward(session.clone(), spec).await?;
                println!("[forward] {}", handle.describe());
                handles.push(handle);
            }

            println!("[forward] 转发已启动，按 Ctrl+C 结束");
            tokio::signal::ctrl_c().await?;

            for handle in handles {
                handle.stop().await;
            }
            let _ = session.disconnect().await;
            println!("[forward] 已全部停止");
        }
    }

    Ok(())
}

fn load_sessions(cli: &Cli) -> Result<SessionStore, Box<dyn std::error::Error>> {
    let store = match &cli.sessions_file {
        Some(path) => SessionStore::load(path)?,
        None => SessionStore::load_default()?,
    };
    Ok(store)
}

fn load_config(cli: &Cli) -> Result<SshConfig, Box<dyn std::error::Error>> {
    let cfg = match &cli.config {
        Some(path) => SshConfig::load(path)?,
        None => SshConfig::load_default()?,
    };
    Ok(cfg)
}

async fn connect(cli: &Cli, host: &str) -> Result<SshSession, Box<dyn std::error::Error>> {
    let cfg = load_config(cli)?;
    let mut target = cfg.resolve(host);

    if let Some(user) = &cli.user {
        target.user = Some(user.clone());
    }
    if let Some(port) = cli.port {
        target.port = port;
    }
    if let Some(identity) = &cli.identity {
        target.identity_files = vec![identity.clone()];
    }

    let user = target
        .user
        .clone()
        .or_else(|| std::env::var("USER").ok())
        .or_else(|| std::env::var("USERNAME").ok())
        .unwrap_or_else(|| "root".to_string());

    let account = ssh_core::account_key(&user, &target.hostname, target.port);

    // 凭据来源：环境变量优先于交互输入；命令行明文仅在 --insecure 时允许（run() 已校验）
    let env_password = std::env::var("FERROSSH_PASSWORD")
        .ok()
        .filter(|p| !p.is_empty());
    let env_passphrase = std::env::var("FERROSSH_PASSPHRASE")
        .ok()
        .filter(|p| !p.is_empty());

    // 认证方式优先级：--agent > 私钥 > --password / FERROSSH_PASSWORD > 钥匙串已保存密码 > 交互式询问
    let mut password_for_save: Option<String> = None;
    let auth = if cli.agent || cli.agent_sock.is_some() {
        match &cli.agent_sock {
            Some(sock) => eprintln!("[auth] using ssh-agent at {}", sock.display()),
            None => eprintln!("[auth] using ssh-agent (auto-detect)"),
        }
        Auth::Agent {
            sock: cli.agent_sock.clone(),
        }
    } else if let Some(path) = target.identity_files.iter().find(|p| p.exists()).cloned() {
        eprintln!("[auth] using private key: {}", path.display());
        if let Some(warning) = ssh_core::private_key_permission_warning(&path) {
            eprintln!("[warn] {warning}");
        }
        let passphrase = match cli.passphrase.clone().or(env_passphrase) {
            Some(passphrase) => Some(passphrase),
            None => {
                if ssh_core::private_key_needs_passphrase(&path)? {
                    Some(prompt_key_passphrase(&path)?)
                } else {
                    None
                }
            }
        };
        Auth::PrivateKey { path, passphrase }
    } else if let Some(password) = cli.password.clone().or(env_password) {
        password_for_save = Some(password.clone());
        Auth::Password(password)
    } else if let Some(saved) = ssh_core::load_password(&account)? {
        eprintln!("[auth] using saved password from system keyring");
        Auth::Password(saved.to_string())
    } else {
        let password = prompt_secret("Password: ")?;
        password_for_save = Some(password.clone());
        Auth::Password(password)
    };

    let known_hosts = KnownHosts::load_default();
    let policy = if cli.insecure {
        eprintln!("[warn] --insecure：跳过 known_hosts 校验，仅用于测试");
        HostKeyPolicy::AcceptAny
    } else {
        HostKeyPolicy::Strict(known_hosts.clone())
    };

    // 跳板机优先级：--jump 覆盖 ssh config 里的 ProxyJump
    let jump_spec = cli.jump.clone().or_else(|| target.proxy_jump.clone());
    let jumps = match &jump_spec {
        Some(spec) => ssh_core::resolve_jumps(spec, &cfg)?,
        None => Vec::new(),
    };
    if !jumps.is_empty() {
        let chain = jumps
            .iter()
            .map(|hop| format!("{}@{}:{}", hop.user, hop.host, hop.port))
            .collect::<Vec<_>>()
            .join(" -> ");
        eprintln!(
            "[jump] {chain} -> {}@{}:{}",
            user, target.hostname, target.port
        );
    }

    eprintln!("[connect] {}@{}:{} ...", user, target.hostname, target.port);
    let mut opts = ConnectOptions {
        host: target.hostname.clone(),
        port: target.port,
        user: user.clone(),
        auth,
        host_key_policy: policy,
        jumps,
    };

    let session = match SshSession::connect(&opts).await {
        Ok(session) => session,
        Err(SshError::HostKeyUnknown { fingerprint, .. }) => {
            eprint!(
                "[host key] 首次连接 {}:{}，指纹 {}\n信任并保存到 {}? [y/N] ",
                target.hostname,
                target.port,
                fingerprint,
                known_hosts.path().display()
            );
            std::io::stderr().flush()?;
            let mut answer = String::new();
            std::io::stdin().read_line(&mut answer)?;
            if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
                return Err("已取消：主机密钥未被信任".into());
            }
            opts.host_key_policy = HostKeyPolicy::TrustAndRecord(known_hosts.clone());
            SshSession::connect(&opts).await?
        }
        Err(err) => return Err(err.into()),
    };

    if cli.save_password {
        if let Some(password) = &password_for_save {
            ssh_core::save_password(&account, password)?;
            eprintln!("[auth] password saved to system keyring as '{account}'");
        }
    }

    eprintln!(
        "[ok] connected, host key fingerprint = {}",
        session.host_key_fingerprint()
    );
    Ok(session)
}

/// 询问加密私钥的口令：在本地用口令试解锁，错误则重试，最多 3 次。
fn prompt_key_passphrase(path: &Path) -> Result<String, Box<dyn std::error::Error>> {
    const MAX_ATTEMPTS: usize = 3;
    for attempt in 1..=MAX_ATTEMPTS {
        let prompt = format!(
            "Enter passphrase for key '{}' ({attempt}/{MAX_ATTEMPTS}): ",
            path.display()
        );
        let passphrase = prompt_secret(&prompt)?;
        match ssh_core::unlock_private_key(path, &passphrase) {
            Ok(()) => return Ok(passphrase),
            Err(err) if attempt < MAX_ATTEMPTS => eprintln!("{err}"),
            Err(err) => return Err(err.into()),
        }
    }
    unreachable!("循环内必定 return")
}

/// 读取一行不回显的敏感输入（密码 / 私钥口令）。
///
/// - 标准输入不是终端（管道 / 重定向）时退化为普通按行读取；
/// - 终端上进入 raw mode 逐字符读取，只回显 `*`；
/// - 若当前终端不支持 raw mode（例如部分 Windows 终端模拟器），回退为明文按行读取。
fn prompt_secret(prompt: &str) -> std::io::Result<String> {
    use std::io::IsTerminal;
    if !std::io::stdin().is_terminal() {
        return prompt_line(prompt);
    }

    eprint!("{prompt}");
    std::io::stderr().flush()?;
    if crossterm::terminal::enable_raw_mode().is_err() {
        return prompt_line("");
    }

    let result = read_masked_line();
    let _ = crossterm::terminal::disable_raw_mode();
    result
}

fn read_masked_line() -> std::io::Result<String> {
    let mut buf = String::new();
    loop {
        let Event::Key(key) = crossterm::event::read()? else {
            continue;
        };
        if key.kind != KeyEventKind::Press {
            continue;
        }
        match key.code {
            KeyCode::Enter | KeyCode::Char('\r') | KeyCode::Char('\n') => {
                eprintln!();
                return Ok(buf);
            }
            KeyCode::Backspace => {
                if buf.pop().is_some() {
                    eprint!("\u{8} \u{8}");
                    std::io::stderr().flush()?;
                }
            }
            KeyCode::Esc => {
                // 放弃输入
                eprintln!();
                return Ok(String::new());
            }
            KeyCode::Char('c')
                if key
                    .modifiers
                    .contains(crossterm::event::KeyModifiers::CONTROL) =>
            {
                eprintln!();
                return Ok(String::new());
            }
            KeyCode::Char(c) => {
                buf.push(c);
                eprint!("*");
                std::io::stderr().flush()?;
            }
            _ => {}
        }
    }
}

fn prompt_line(prompt: &str) -> std::io::Result<String> {
    eprint!("{prompt}");
    std::io::stderr().flush()?;
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

/// 解析 `-L` / `-R` / `-D` 的转发规则。
///
/// - 本地 / 远程：`[bind_host:]bind_port:target_host:target_port`（省略 bind_host 时为 127.0.0.1）
/// - 动态：`[bind_host:]bind_port`
fn parse_forward_spec(
    kind: ForwardKind,
    raw: &str,
) -> Result<ForwardSpec, Box<dyn std::error::Error>> {
    let parts: Vec<&str> = raw.split(':').collect();
    let spec = match kind {
        ForwardKind::Dynamic => match parts.as_slice() {
            [port] => ForwardSpec {
                kind,
                bind_host: "127.0.0.1".to_string(),
                bind_port: port.parse()?,
                target_host: String::new(),
                target_port: 0,
            },
            [host, port] => ForwardSpec {
                kind,
                bind_host: host.to_string(),
                bind_port: port.parse()?,
                target_host: String::new(),
                target_port: 0,
            },
            _ => {
                return Err(
                    format!("无法解析动态转发 '{raw}'，格式应为 [bind_host:]bind_port").into(),
                )
            }
        },
        ForwardKind::Local | ForwardKind::Remote => match parts.as_slice() {
            [bind_port, target_host, target_port] => ForwardSpec {
                kind,
                bind_host: "127.0.0.1".to_string(),
                bind_port: bind_port.parse()?,
                target_host: target_host.to_string(),
                target_port: target_port.parse()?,
            },
            [bind_host, bind_port, target_host, target_port] => ForwardSpec {
                kind,
                bind_host: bind_host.to_string(),
                bind_port: bind_port.parse()?,
                target_host: target_host.to_string(),
                target_port: target_port.parse()?,
            },
            _ => {
                return Err(format!(
                    "无法解析转发 '{raw}'，格式应为 [bind_host:]bind_port:target_host:target_port"
                )
                .into())
            }
        },
    };
    Ok(spec)
}

fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut idx = 0usize;
    while value >= 1024.0 && idx < UNITS.len() - 1 {
        value /= 1024.0;
        idx += 1;
    }
    if idx == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", UNITS[idx])
    }
}

/// 退出时自动恢复终端模式，避免 Shell 异常退出后本地终端乱掉。
struct RawModeGuard;

impl RawModeGuard {
    fn enable() -> std::io::Result<Self> {
        crossterm::terminal::enable_raw_mode()?;
        Ok(Self)
    }
}

impl Drop for RawModeGuard {
    fn drop(&mut self) {
        let _ = crossterm::terminal::disable_raw_mode();
    }
}
