use thiserror::Error;

/// ssh-core 的统一错误类型。
///
/// 设计原则：
/// - 底层错误用 `#[from]` 直接透传，便于调用方 `?`；
/// - 需要携带上下文的错误（认证失败、主机密钥未知/不匹配）单独建变体，
///   上层（CLI / Tauri）可以据此分支处理（例如弹出 TOFU 确认框）；
/// - SFTP / 密钥库 / 凭据存储错误统一转成字符串，避免把第三方错误类型泄漏到公共 API。
#[derive(Debug, Error)]
pub enum SshError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("ssh protocol error: {0}")]
    Russh(#[from] russh::Error),

    #[error("ssh key error: {0}")]
    Key(String),

    /// 私钥已加密但未提供口令：上层可据此弹出 / 询问口令后重试。
    #[error("private key '{path}' is encrypted; a passphrase is required")]
    PrivateKeyEncrypted { path: String },

    /// 提供了口令但解密失败（通常是口令错误）。
    #[error("failed to decrypt private key '{path}': {reason}")]
    PrivateKeyDecrypt { path: String, reason: String },

    /// ssh-agent 不可用 / 没有可用身份 / 所有身份均被拒绝。
    #[error("ssh agent error: {0}")]
    Agent(String),

    #[error("sftp error: {0}")]
    Sftp(String),

    #[error("secret storage error: {0}")]
    Secret(String),

    #[error("forward error: {0}")]
    Forward(String),

    #[error("authentication failed for user '{user}' on {host}:{port}")]
    Auth {
        user: String,
        host: String,
        port: u16,
    },

    /// 首次连接：known_hosts 中没有该主机，需要用户确认指纹后再信任。
    #[error("unknown host key for {host}:{port} (fingerprint: {fingerprint})")]
    HostKeyUnknown {
        host: String,
        port: u16,
        fingerprint: String,
    },

    /// 主机密钥与 known_hosts 中记录的不一致：可能是中间人攻击，必须拒绝。
    #[error("host key mismatch for {host}:{port}: expected {expected}, got {actual}")]
    HostKeyMismatch {
        host: String,
        port: u16,
        expected: String,
        actual: String,
    },

    #[error("invalid ssh config: {0}")]
    Config(String),

    /// 会话配置存储 / 导入导出错误。
    #[error("session store error: {0}")]
    Session(String),
}

pub type Result<T> = std::result::Result<T, SshError>;
