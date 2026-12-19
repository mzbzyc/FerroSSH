//! ssh-core：可被 CLI 与桌面 GUI 共用的 SSH 能力层。
//!
//! 分层约定：
//! - 本 crate 不依赖任何 UI 框架，也不直接读写终端；
//! - 所有网络与认证逻辑都封装在 `SshSession` / `SftpClient` 里；
//! - 上层（Tauri command 或 CLI）只做参数拼装、事件转发和展示。

pub mod appconfig;
pub mod config;
pub mod error;
pub mod export;
pub mod forward;
pub mod import;
pub mod jump;
pub mod known_hosts;
pub mod profiles;
pub mod secrets;
pub mod session;
pub mod sftp;

pub use config::{default_config_path, HostBlock, ResolvedHost, SshConfig};
pub use error::{Result, SshError};
pub use export::{export_mobaxterm_ini, export_ssh_config};
pub use forward::{start_forward, ForwardHandle, ForwardKind, ForwardSpec};
pub use import::{
    import_mobaxterm_file, import_mobaxterm_into, parse_mobaxterm_ini, ImportSummary, MobaBookmark,
};
pub use jump::resolve_jumps;
pub use known_hosts::{HostKeyPolicy, HostKeyStatus, KnownHosts};
pub use profiles::{AuthRef, SessionProfile, SessionStore};
pub use secrets::{account_key, account_key_for, delete_password, load_password, save_password};
pub use session::{
    private_key_needs_passphrase, private_key_permission_warning, unlock_private_key, Auth,
    ConnectOptions, ExecOutput, JumpHop, ShellEvent, ShellReader, ShellWriter, SshSession,
};
pub use sftp::{FileEntry, SftpClient};
