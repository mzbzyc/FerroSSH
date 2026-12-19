//! TOFU（Trust On First Use）主机密钥校验。
//!
//! 存储位置：`~/.ferrossh/known_hosts`，每行一条记录：
//!
//! ```text
//! <host>:<port> SHA256:<base64>
//! ```
//!
//! 同时以**只读**方式兼容 OpenSSH 的 `~/.ssh/known_hosts`：
//! - 支持 `<host>`、`[host]:port` 与逗号分隔的多主机字段；
//! - 支持 `|1|<salt>|<hmac>` 哈希主机名；
//! - 支持 `*` / `?` 通配符；
//! - 支持 `@revoked`（命中即拒绝）与 `@cert-authority`（忽略）；
//! - 写入始终只写 FerroSSH 自己的文件，不修改系统 `known_hosts`。
//!
//! 校验结果分三种：
//! - `Match`：与记录一致，放行；
//! - `Unknown`：首次连接，需要用户确认指纹后再写入（`TrustAndRecord`）；
//! - `Mismatch`：与记录不一致，**必须拒绝**（可能是中间人攻击）。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use hmac::{Hmac, Mac};
use russh::keys::{HashAlg, PublicKey};
use sha1::Sha1;

type HmacSha1 = Hmac<Sha1>;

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
    /// 只读参考的 OpenSSH known_hosts 路径（通常为 `~/.ssh/known_hosts`）
    system: Option<PathBuf>,
}

/// 解析后的 OpenSSH known_hosts 记录。
struct OpenSshRecord {
    hosts: String,
    fingerprint: String,
    revoked: bool,
}

impl KnownHosts {
    /// 默认路径：`<config_dir>/known_hosts`（通常为 `~/.ferrossh/known_hosts`），
    /// 并以只读方式参考 `~/.ssh/known_hosts`。
    pub fn default_path() -> PathBuf {
        crate::config::config_dir().join("known_hosts")
    }

    /// 系统 OpenSSH known_hosts 路径（`~/.ssh/known_hosts`）。
    pub fn system_path() -> Option<PathBuf> {
        crate::config::home_dir().map(|home| home.join(".ssh").join("known_hosts"))
    }

    pub fn load_default() -> Self {
        Self {
            path: Self::default_path(),
            system: Self::system_path(),
        }
    }

    /// 加载 FerroSSH 自己的 known_hosts（不读取系统文件，便于测试隔离）。
    pub fn load(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            system: None,
        }
    }

    /// 加载 FerroSSH 自己的 known_hosts，并只读参考指定的 OpenSSH known_hosts 文件。
    pub fn load_with_system(path: impl Into<PathBuf>, system: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            system: Some(system.into()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 检查 `host:port` 的指纹。
    pub fn check(&self, host: &str, port: u16, fingerprint: &str) -> HostKeyStatus {
        let key = host_key(host, port);
        let mut mismatch: Option<String> = None;

        for (recorded_host, recorded_fp) in self.own_entries() {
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

        for record in self.system_entries() {
            if !openssh_host_matches(&record.hosts, host, port) {
                continue;
            }
            if record.revoked {
                if record.fingerprint == fingerprint {
                    return HostKeyStatus::Mismatch {
                        expected: format!("{}（@revoked）", record.fingerprint),
                        actual: fingerprint.to_string(),
                    };
                }
                continue;
            }
            if record.fingerprint == fingerprint {
                return HostKeyStatus::Match;
            }
            if mismatch.is_none() {
                mismatch = Some(record.fingerprint);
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
    /// - 已记录相同指纹（含系统 known_hosts）：直接返回 `Ok(())`，不重复追加；
    /// - 已记录**不同**指纹（含系统 known_hosts）：返回 `AlreadyExists` 错误，绝不覆盖既有信任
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
                crate::config::ensure_private_dir(parent)?;
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(file, "{} {}", host_key(host, port), fingerprint)?;
        drop(file);
        crate::config::restrict_private_file(&self.path);
        Ok(())
    }

    fn own_entries(&self) -> Vec<(String, String)> {
        let Ok(text) = fs::read_to_string(&self.path) else {
            return Vec::new();
        };
        text.lines().filter_map(parse_own_entry).collect()
    }

    fn system_entries(&self) -> Vec<OpenSshRecord> {
        let Some(system) = &self.system else {
            return Vec::new();
        };
        let Ok(text) = fs::read_to_string(system) else {
            return Vec::new();
        };
        text.lines().filter_map(parse_openssh_record).collect()
    }
}

fn host_key(host: &str, port: u16) -> String {
    format!("{host}:{port}")
}

/// 解析 FerroSSH 自有格式：`<host>:<port> SHA256:<base64>`。
fn parse_own_entry(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let mut parts = line.split_whitespace();
    let host = parts.next()?;
    let fp = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    if !(fp.starts_with("SHA256:") || fp.starts_with("SHA512:")) {
        return None;
    }
    Some((host.to_string(), fp.to_string()))
}

/// 解析 OpenSSH known_hosts 行：`[marker] <hosts> <keytype> <base64key> [comment]`。
fn parse_openssh_record(line: &str) -> Option<OpenSshRecord> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let mut parts = line.split_whitespace();
    let first = parts.next()?;
    let (marker, hosts) = if first.starts_with('@') {
        (Some(first), parts.next()?)
    } else {
        (None, first)
    };
    let key_type = parts.next()?;
    let key_data = parts.next()?;
    let revoked = match marker {
        None => false,
        Some("@revoked") => true,
        // @cert-authority 及其他未知标记忽略
        Some(_) => return None,
    };
    let key = PublicKey::from_openssh(&format!("{key_type} {key_data}")).ok()?;
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
    Some(OpenSshRecord {
        hosts: hosts.to_string(),
        fingerprint,
        revoked,
    })
}

/// 判断 OpenSSH 的主机字段是否匹配 `host:port`。
fn openssh_host_matches(hosts_field: &str, host: &str, port: u16) -> bool {
    let host = host.to_ascii_lowercase();
    let mut candidates = Vec::with_capacity(2);
    if port == 22 {
        candidates.push(host.clone());
        candidates.push(format!("[{host}]:22"));
    } else {
        candidates.push(format!("[{host}]:{port}"));
    }

    for raw in hosts_field.split(',') {
        let pattern = raw.trim();
        if pattern.is_empty() {
            continue;
        }
        if let Some(payload) = pattern.strip_prefix("|1|") {
            if hashed_host_matches(payload, &candidates) {
                return true;
            }
        } else {
            let pattern = pattern.to_ascii_lowercase();
            if candidates
                .iter()
                .any(|candidate| wildcard_match(&pattern, candidate))
            {
                return true;
            }
        }
    }
    false
}

/// 校验 `|1|<salt>|<hmac-sha1>` 哈希主机名。
fn hashed_host_matches(payload: &str, candidates: &[String]) -> bool {
    let Some((salt_b64, hash_b64)) = payload.split_once('|') else {
        return false;
    };
    let Some(salt) = decode_b64(salt_b64) else {
        return false;
    };
    let Some(expected) = decode_b64(hash_b64) else {
        return false;
    };
    candidates.iter().any(|candidate| {
        let Ok(mut mac) = HmacSha1::new_from_slice(&salt) else {
            return false;
        };
        mac.update(candidate.as_bytes());
        mac.verify_slice(&expected).is_ok()
    })
}

fn decode_b64(value: &str) -> Option<Vec<u8>> {
    STANDARD
        .decode(value)
        .or_else(|_| STANDARD_NO_PAD.decode(value))
        .ok()
}

/// 支持 `*` 和 `?` 的简单 glob 匹配（与 OpenSSH known_hosts 主机模式一致）。
fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            pi += 1;
            mark = ti;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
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

    /// 标准测试公钥（ed25519）及其 SHA256 指纹。
    const TEST_KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
    const TEST_FP: &str = "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU";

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

    #[test]
    fn reads_openssh_known_hosts_read_only() {
        let own = temp_path("own");
        let system = temp_path("system");
        std::fs::write(
            &system,
            format!(
                "# comment\nweb.example.com {TEST_KEY} comment\n[db.example.com]:2222 {TEST_KEY}\n"
            ),
        )
        .unwrap();
        let kh = KnownHosts::load_with_system(&own, &system);

        // 标准端口：host 形式命中
        assert_eq!(
            kh.check("web.example.com", 22, TEST_FP),
            HostKeyStatus::Match
        );
        // 非标准端口：只匹配 [host]:port 形式
        assert_eq!(
            kh.check("db.example.com", 2222, TEST_FP),
            HostKeyStatus::Match
        );
        assert!(matches!(
            kh.check("db.example.com", 22, TEST_FP),
            HostKeyStatus::Unknown { .. }
        ));
        // 指纹不一致时返回 Mismatch
        assert!(matches!(
            kh.check("web.example.com", 22, "SHA256:WRONG"),
            HostKeyStatus::Mismatch { .. }
        ));
        // 命中系统记录时不向自有文件追加
        kh.record("web.example.com", 22, TEST_FP).unwrap();
        assert!(!own.exists());
        // 与系统记录冲突时拒绝写入
        let err = kh
            .record("web.example.com", 22, "SHA256:WRONG")
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert!(!own.exists());

        let _ = std::fs::remove_file(&system);
    }

    #[test]
    fn matches_hashed_hostnames() {
        let own = temp_path("hashed-own");
        let system = temp_path("hashed-system");
        // |1|MDEy...|iqB4... 对应 [web.example.com]:2222（salt = 0123456789abcdefghij）
        std::fs::write(
            &system,
            format!("|1|MDEyMzQ1Njc4OWFiY2RlZmdoaWo|iqB4HpOF8dm8IMv26W78Bp4Llkw {TEST_KEY}\n"),
        )
        .unwrap();
        let kh = KnownHosts::load_with_system(&own, &system);

        assert_eq!(
            kh.check("web.example.com", 2222, TEST_FP),
            HostKeyStatus::Match
        );
        assert!(matches!(
            kh.check("web.example.com", 22, TEST_FP),
            HostKeyStatus::Unknown { .. }
        ));
        let _ = std::fs::remove_file(&system);
    }

    #[test]
    fn revoked_openssh_key_is_rejected() {
        let own = temp_path("revoked-own");
        let system = temp_path("revoked-system");
        std::fs::write(&system, format!("@revoked web.example.com {TEST_KEY}\n")).unwrap();
        let kh = KnownHosts::load_with_system(&own, &system);

        assert!(matches!(
            kh.check("web.example.com", 22, TEST_FP),
            HostKeyStatus::Mismatch { .. }
        ));
        let _ = std::fs::remove_file(&system);
    }
}
