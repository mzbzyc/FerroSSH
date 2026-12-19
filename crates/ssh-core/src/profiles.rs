//! 持久化会话配置：与 `~/.ssh/config` 解耦，由 FerroSSH 自己管理。
//!
//! 存储位置：`~/.ferrossh/sessions.json`，结构为 `{ "version": 1, "profiles": [...] }`。
//!
//! 安全约束：
//! - `SessionProfile` 里**没有任何明文密码字段**，`AuthRef` 只保存引用
//!   （钥匙串条目名 / 私钥路径 / agent），从类型层面杜绝密码落盘；
//! - 写入采用「临时文件 + rename」的原子替换，避免中途崩溃写坏配置；
//! - 文件损坏时返回错误而不是静默覆盖，防止用户数据丢失。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{Result, SshError};
use crate::secrets::account_key_for;

const SCHEMA_VERSION: u32 = 1;
const SESSIONS_FILE: &str = "sessions.json";

/// 会话的认证方式引用（不包含任何明文凭据）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AuthRef {
    /// 密码存放在系统钥匙串，`entry` 为账户名（默认 `user@host:port#<profileId>`；
    /// 旧版配置中保存的 `user@host:port` 条目继续沿用）。
    Keychain {
        #[serde(default)]
        entry: String,
    },
    /// 使用指定私钥；加密私钥的口令不落盘，连接时询问。
    PrivateKey { path: String },
    /// 使用 ssh-agent 认证。
    Agent,
}

impl Default for AuthRef {
    fn default() -> Self {
        AuthRef::Keychain {
            entry: String::new(),
        }
    }
}

/// 一条保存的会话。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionProfile {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub auth: AuthRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_tag: Option<String>,
    /// 跳板机（ProxyJump），多跳用逗号分隔。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jump: Option<String>,
    /// 会话来源（如 `mobaxterm`），仅用于展示与排错。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// 需要用户补录密码 / 私钥口令（导入时无法迁移的加密凭据）。
    #[serde(default)]
    pub password_required: bool,
    /// 创建时间（Unix 秒）。
    #[serde(default)]
    pub created_at: i64,
    /// 最近一次成功连接时间（Unix 秒）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<i64>,
}

fn default_port() -> u16 {
    22
}

/// 当前 Unix 时间戳（秒）。
pub fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl SessionProfile {
    /// 该会话实际使用的钥匙串条目名；`AuthRef::Keychain` 的 `entry` 为空时按
    /// `user@host:port#<profileId>` 生成（不同会话可使用不同密码）。
    pub fn keychain_entry(&self) -> String {
        match &self.auth {
            AuthRef::Keychain { entry } if !entry.trim().is_empty() => entry.trim().to_string(),
            _ => account_key_for(
                self.user.trim(),
                self.host.trim(),
                self.port,
                Some(&self.id),
            ),
        }
    }

    /// 规整字段并补齐 id / 创建时间 / 钥匙串条目名。
    ///
    /// - 空 `id` 生成新的 UUID；
    /// - 空名称回退为 `user@host`；
    /// - 端口为 0 时回退 22；
    /// - 去掉首尾空白与空的可选字段。
    pub fn normalize(&mut self) {
        self.host = self.host.trim().to_string();
        self.user = self.user.trim().to_string();
        self.name = self.name.trim().to_string();
        if self.port == 0 {
            self.port = 22;
        }
        if self.name.is_empty() {
            self.name = if self.user.is_empty() {
                self.host.clone()
            } else {
                format!("{}@{}", self.user, self.host)
            };
        }
        if self.id.trim().is_empty() {
            self.id = uuid::Uuid::new_v4().to_string();
        }
        if self.created_at <= 0 {
            self.created_at = now_unix();
        }
        self.group = clean_opt(self.group.take());
        self.color_tag = clean_opt(self.color_tag.take());
        self.jump = clean_opt(self.jump.take());
        self.source = clean_opt(self.source.take());
        if let AuthRef::Keychain { entry } = &mut self.auth {
            let trimmed = entry.trim();
            *entry = if trimmed.is_empty() {
                account_key_for(&self.user, &self.host, self.port, Some(&self.id))
            } else {
                trimmed.to_string()
            };
        }
        if let AuthRef::PrivateKey { path } = &mut self.auth {
            *path = path.trim().to_string();
        }
    }

    /// 基本校验：主机不能为空；私钥认证必须给出路径。
    pub fn validate(&self) -> Result<()> {
        if self.host.trim().is_empty() {
            return Err(SshError::Session("会话缺少主机地址".to_string()));
        }
        if let AuthRef::PrivateKey { path } = &self.auth {
            if path.trim().is_empty() {
                return Err(SshError::Session("私钥认证必须填写私钥路径".to_string()));
            }
        }
        Ok(())
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// 落盘的 JSON 结构（带版本号，方便后续迁移）。
#[derive(Debug, Serialize, Deserialize)]
struct SessionsFile {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    profiles: Vec<SessionProfile>,
}

fn default_version() -> u32 {
    SCHEMA_VERSION
}

/// 会话配置文件及其中的会话列表。
#[derive(Debug, Clone)]
pub struct SessionStore {
    path: PathBuf,
    pub profiles: Vec<SessionProfile>,
}

impl SessionStore {
    /// 默认路径：`<config_dir>/sessions.json`（通常为 `~/.ferrossh/sessions.json`）。
    pub fn default_path() -> PathBuf {
        crate::config::config_dir().join(SESSIONS_FILE)
    }

    /// 读取默认位置的会话配置；文件不存在时返回空列表。
    pub fn load_default() -> Result<Self> {
        Self::load(&Self::default_path())
    }

    /// 读取指定路径的会话配置；文件不存在时返回空列表。
    pub fn load(path: &Path) -> Result<Self> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self {
                    path: path.to_path_buf(),
                    profiles: Vec::new(),
                })
            }
            Err(e) => return Err(SshError::Io(e)),
        };
        // 允许空文件
        if text.trim().is_empty() {
            return Ok(Self {
                path: path.to_path_buf(),
                profiles: Vec::new(),
            });
        }
        let file: SessionsFile = serde_json::from_str(&text)
            .map_err(|e| SshError::Session(format!("解析 {} 失败: {e}", path.display())))?;
        Ok(Self {
            path: path.to_path_buf(),
            profiles: file.profiles,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 原子写入：先写同目录临时文件再 rename 替换。
    pub fn save(&self) -> Result<()> {
        let file = SessionsFile {
            version: SCHEMA_VERSION,
            profiles: self.profiles.clone(),
        };
        let json = serde_json::to_string_pretty(&file)
            .map_err(|e| SshError::Session(format!("序列化会话配置失败: {e}")))?;

        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                crate::config::ensure_private_dir(parent)?;
            }
        }
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json.as_bytes())?;
        crate::config::restrict_private_file(&tmp);
        // Windows 上 rename 同样会替换已存在的目标文件
        if let Err(e) = std::fs::rename(&tmp, &self.path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(SshError::Io(e));
        }
        crate::config::restrict_private_file(&self.path);
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<&SessionProfile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    /// 新增或按 id 覆盖一条会话；返回规整后的会话。
    ///
    /// 覆盖时保留原有的 `created_at` 与 `last_used_at`（避免编辑会话导致排序信息丢失）。
    pub fn upsert(&mut self, mut profile: SessionProfile) -> Result<SessionProfile> {
        profile.normalize();
        profile.validate()?;

        if let Some(existing) = self.profiles.iter_mut().find(|p| p.id == profile.id) {
            profile.created_at = existing.created_at;
            profile.last_used_at = existing.last_used_at.or(profile.last_used_at);
            *existing = profile.clone();
        } else {
            self.profiles.push(profile.clone());
        }
        Ok(profile)
    }

    /// 按 id 删除；返回是否删除了记录。
    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.profiles.len();
        self.profiles.retain(|p| p.id != id);
        self.profiles.len() != before
    }

    /// 更新最近使用时间；返回是否命中。
    pub fn touch(&mut self, id: &str) -> bool {
        if let Some(profile) = self.profiles.iter_mut().find(|p| p.id == id) {
            profile.last_used_at = Some(now_unix());
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(name: &str) -> SessionStore {
        let dir =
            std::env::temp_dir().join(format!("FerroSSH-profiles-{name}-{}", uuid::Uuid::new_v4()));
        SessionStore::load(&dir.join("sessions.json")).expect("empty store")
    }

    fn sample(host: &str) -> SessionProfile {
        SessionProfile {
            id: String::new(),
            name: " web-1 ".to_string(),
            host: host.to_string(),
            port: 22,
            user: "deploy".to_string(),
            auth: AuthRef::Keychain {
                entry: String::new(),
            },
            group: Some("prod".to_string()),
            color_tag: None,
            jump: None,
            source: None,
            password_required: false,
            created_at: 0,
            last_used_at: None,
        }
    }

    #[test]
    fn upsert_normalizes_and_roundtrips() {
        let mut store = temp_store("roundtrip");
        let saved = store.upsert(sample(" 10.0.0.10 ")).unwrap();
        assert_eq!(saved.host, "10.0.0.10");
        assert_eq!(saved.name, "web-1");
        assert!(!saved.id.is_empty());
        assert!(saved.created_at > 0);
        assert_eq!(
            saved.keychain_entry(),
            format!("deploy@10.0.0.10:22#{}", saved.id),
            "空 entry 应自动补成 user@host:port#profileId"
        );

        store.save().unwrap();
        let reloaded = SessionStore::load(store.path()).unwrap();
        assert_eq!(reloaded.profiles.len(), 1);
        assert_eq!(reloaded.profiles[0], saved);
    }

    #[test]
    fn keychain_entry_is_per_profile_and_keeps_legacy_entry() {
        let mut store = temp_store("keys");
        let a = store.upsert(sample("a.example.com")).unwrap();
        let b = store.upsert(sample("a.example.com")).unwrap();
        assert_ne!(
            a.keychain_entry(),
            b.keychain_entry(),
            "同主机不同会话应使用不同钥匙串条目"
        );

        let mut legacy = sample("legacy.example.com");
        legacy.auth = AuthRef::Keychain {
            entry: "deploy@legacy.example.com:22".to_string(),
        };
        let saved = store.upsert(legacy).unwrap();
        assert_eq!(
            saved.keychain_entry(),
            "deploy@legacy.example.com:22",
            "旧配置中已保存的条目名必须保持兼容"
        );
    }

    #[test]
    fn upsert_by_id_keeps_created_at_and_last_used() {
        let mut store = temp_store("update");
        let saved = store.upsert(sample("10.0.0.10")).unwrap();
        assert!(store.touch(&saved.id));
        let after_touch = store.get(&saved.id).unwrap().clone();
        assert!(after_touch.last_used_at.is_some());

        let mut edited = saved.clone();
        edited.name = "web-1-renamed".to_string();
        edited.port = 2222;
        edited.created_at = 0;
        let updated = store.upsert(edited).unwrap();

        assert_eq!(store.profiles.len(), 1);
        assert_eq!(updated.name, "web-1-renamed");
        assert_eq!(updated.created_at, saved.created_at);
        assert_eq!(updated.last_used_at, after_touch.last_used_at);
    }

    #[test]
    fn remove_and_touch_missing_are_noops() {
        let mut store = temp_store("remove");
        let saved = store.upsert(sample("10.0.0.11")).unwrap();
        assert!(!store.touch("no-such-id"));
        assert!(store.remove(&saved.id));
        assert!(!store.remove(&saved.id));
        assert!(store.profiles.is_empty());
    }

    #[test]
    fn invalid_json_reports_error_instead_of_overwriting() {
        let store = temp_store("corrupt");
        let dir = store.path().parent().unwrap().to_path_buf();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(store.path(), "{ not json").unwrap();
        let err = SessionStore::load(store.path()).unwrap_err();
        assert!(err.to_string().contains("解析"), "err = {err}");
    }

    #[test]
    fn validation_rejects_missing_host_or_key_path() {
        let mut store = temp_store("validate");
        let mut no_host = sample("   ");
        no_host.host = "   ".to_string();
        assert!(store.upsert(no_host).is_err());

        let mut no_key = sample("10.0.0.12");
        no_key.auth = AuthRef::PrivateKey {
            path: "  ".to_string(),
        };
        assert!(store.upsert(no_key).is_err());
    }

    #[test]
    fn serialized_json_has_no_password_field() {
        let mut store = temp_store("nopass");
        store
            .upsert(SessionProfile {
                auth: AuthRef::PrivateKey {
                    path: "C:/Users/me/.ssh/id_ed25519".to_string(),
                },
                ..sample("10.0.0.13")
            })
            .unwrap();
        let json = serde_json::to_string(&store.profiles).unwrap();
        assert!(!json.contains("\"password\""), "json = {json}");
        assert!(!json.contains("\"pass\""), "json = {json}");
        assert!(json.contains("\"kind\":\"privateKey\""));
    }
}
