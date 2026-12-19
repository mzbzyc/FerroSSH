//! TOFU（Trust On First Use）主机密钥校验。
//!
//! 存储位置：`~/.ferrossh/known_hosts`，每行一条记录：
//!
//! ```text
//! <host>:<port> SHA256:<base64>
//! ```
//!
//! 校验结果分三种：
//! - `Match`：与记录一致，放行；
//! - `Unknown`：首次连接，需要用户确认指纹后再写入（`TrustAndRecord`）；
//! - `Mismatch`：与记录不一致，**必须拒绝**（可能是中间人攻击）。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// 对某台主机的校验结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKeyStatus {
    /// 指纹与已记录的一致
    Match,
    /// 没有该主机的记录（首次连接）
    Unknown { fingerprint: String },
    /// 与已记录的指纹不一致
    Mismatch { expected: String, actual: String },
}

/// 建立连接时采用的主机密钥策略。
#[derive(Debug, Clone)]
pub enum HostKeyPolicy {
    /// 接受任意主机密钥（仅用于测试 / 演示）
    AcceptAny,
    /// 严格校验：未知返回 `SshError::HostKeyUnknown`，不一致返回 `SshError::HostKeyMismatch`
    Strict(KnownHosts),
    /// 接受当前指纹并写入 known_hosts（用户确认未知指纹后使用）
    TrustAndRecord(KnownHosts),
}

/// 本地 known_hosts 文件。
#[derive(Debug, Clone)]
pub struct KnownHosts {
    path: PathBuf,
}

impl KnownHosts {
    /// 默认路径：`<config_dir>/known_hosts`（通常为 `~/.ferrossh/known_hosts`）。
    pub fn default_path() -> PathBuf {
        crate::config::config_dir().join("known_hosts")
    }

    pub fn load_default() -> Self {
        Self::load(Self::default_path())
    }

    pub fn load(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 检查 `host:port` 的指纹。
    pub fn check(&self, host: &str, port: u16, fingerprint: &str) -> HostKeyStatus {
        let key = host_key(host, port);
        let mut mismatch: Option<String> = None;

        for (recorded_host, recorded_fp) in self.entries() {
            if recorded_host != key {
                continue;
            }
            if recorded_fp == fingerprint {
                return HostKeyStatus::Match;
            }
            if mismatch.is_none() {
                mismatch = Some(recorded_fp);
            }
        }

        match mismatch {
            Some(expected) => HostKeyStatus::Mismatch {
                expected,
                actual: fingerprint.to_string(),
            },
            None => HostKeyStatus::Unknown {
                fingerprint: fingerprint.to_string(),
            },
        }
    }

    /// 追加记录一条指纹（目录不存在时自动创建）。
    ///
    /// - 已记录相同指纹：直接返回 `Ok(())`，不重复追加；
    /// - 已记录**不同**指纹：返回 `AlreadyExists` 错误，绝不覆盖既有信任
    ///   （防止 `TrustAndRecord` 在主机密钥变更后被误用而绕过 mismatch 保护）。
    pub fn record(&self, host: &str, port: u16, fingerprint: &str) -> std::io::Result<()> {
        match self.check(host, port, fingerprint) {
            HostKeyStatus::Match => return Ok(()),
            HostKeyStatus::Mismatch { expected, .. } => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::AlreadyExists,
                    format!(
                        "known_hosts 中 {} 已记录不同指纹（{expected}），拒绝写入 {fingerprint}",
                        host_key(host, port)
                    ),
                ));
            }
            HostKeyStatus::Unknown { .. } => {}
        }
        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(file, "{} {}", host_key(host, port), fingerprint)?;
        Ok(())
    }

    fn entries(&self) -> Vec<(String, String)> {
        let Ok(text) = fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        text.lines()
            .filter_map(|line| {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    return None;
                }
                let mut parts = line.split_whitespace();
                let host = parts.next()?.to_string();
                let fp = parts.next()?.to_string();
                Some((host, fp))
            })
            .collect()
    }
}

fn host_key(host: &str, port: u16) -> String {
    format!("{host}:{port}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("FerroSSH-known-hosts-{tag}-{nanos}"))
    }

    #[test]
    fn unknown_then_record_then_match() {
        let path = temp_path("basic");
        let kh = KnownHosts::load(&path);

        let fp = "SHA256:AAAA";
        assert_eq!(
            kh.check("10.0.0.10", 22, fp),
            HostKeyStatus::Unknown {
                fingerprint: fp.to_string()
            }
        );

        kh.record("10.0.0.10", 22, fp).unwrap();
        assert_eq!(kh.check("10.0.0.10", 22, fp), HostKeyStatus::Match);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn mismatch_is_reported() {
        let path = temp_path("mismatch");
        let kh = KnownHosts::load(&path);
        kh.record("web", 2222, "SHA256:OLD").unwrap();

        assert_eq!(
            kh.check("web", 2222, "SHA256:NEW"),
            HostKeyStatus::Mismatch {
                expected: "SHA256:OLD".to_string(),
                actual: "SHA256:NEW".to_string()
            }
        );
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn conflicting_fingerprint_is_rejected() {
        let path = temp_path("conflict");
        let kh = KnownHosts::load(&path);
        kh.record("web", 22, "SHA256:OLD").unwrap();

        // 不同指纹必须拒绝写入，原有记录保持不变
        let err = kh.record("web", 22, "SHA256:NEW").unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(
            kh.check("web", 22, "SHA256:NEW"),
            HostKeyStatus::Mismatch {
                expected: "SHA256:OLD".to_string(),
                actual: "SHA256:NEW".to_string()
            }
        );
        // 相同指纹重复记录是幂等的，不追加重复行
        kh.record("web", 22, "SHA256:OLD").unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 1);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn port_is_part_of_identity() {
        let path = temp_path("port");
        let kh = KnownHosts::load(&path);
        kh.record("web", 22, "SHA256:A").unwrap();

        assert!(matches!(
            kh.check("web", 2222, "SHA256:A"),
            HostKeyStatus::Unknown { .. }
        ));
        let _ = std::fs::remove_file(&path);
    }
}
