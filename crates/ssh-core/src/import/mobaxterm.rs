//! MobaXterm 会话导入。
//!
//! `MobaXterm.ini` 是 INI 风格文件，每个书签占一个 `[Bookmarks]` / `[Bookmarks_1]` /
//! `[Bookmarks_2]` ... 段，常用字段：
//!
//! ```ini
//! [Bookmarks_3]
//! SubRep=prod\web
//! SessionName=web-01
//! Host=10.0.0.10
//! Port=22
//! UserName=deploy
//! PrivateKey=C:\Users\me\.ssh\id_ed25519
//! Pass=<加密后的密码或口令>
//! RemoteCommand=
//! ```
//!
//! 解析策略偏宽容：未知字段（如端口转发规则 `2000=#98#1%127.0.0.1%2000%%`）直接忽略；
//! 值会去掉首尾引号并解码 `%XX`；带 `Pass` 的书签标记为 `had_secret`，导入后提示用户补录密码。
//! 非 SSH 书签（缺少 `Host`）会被跳过。

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::config::home_dir;
use crate::error::Result;
use crate::profiles::{AuthRef, SessionProfile, SessionStore};
use crate::secrets::account_key;

/// 从 `MobaXterm.ini` 解析出的单个书签（只含可安全迁移的字段）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MobaBookmark {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub group: Option<String>,
    pub private_key: Option<String>,
    pub jump: Option<String>,
    pub remote_command: Option<String>,
    /// 源书签带有 `Pass`（密码或私钥口令，已加密），不导入，仅用于提示用户补录。
    pub had_secret: bool,
}

/// 一次导入的结果摘要。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub source: String,
    /// 源文件中的有效书签数（含重复）
    pub total: usize,
    /// 新增的会话数
    pub imported: usize,
    /// 因与已有会话重复而跳过的数量
    pub skipped: usize,
    /// 导入后仍需要用户补录密码 / 口令的会话数
    pub password_required: usize,
}

/// 解析 `MobaXterm.ini` 文本，返回所有可导入的 SSH 书签。
pub fn parse_mobaxterm_ini(text: &str) -> Vec<MobaBookmark> {
    let mut bookmarks = Vec::new();

    for (section, entries) in parse_ini(text) {
        let lower = section.to_ascii_lowercase();
        if lower != "bookmarks" && !lower.starts_with("bookmarks_") {
            continue;
        }
        if let Some(bookmark) = bookmark_from_entries(&entries) {
            bookmarks.push(bookmark);
        }
    }

    bookmarks
}

/// 把 `MobaXterm.ini` 文本导入会话存储（按 名称+主机+端口+用户 去重），返回摘要。
pub fn import_mobaxterm_into(store: &mut SessionStore, text: &str) -> ImportSummary {
    let bookmarks = parse_mobaxterm_ini(text);
    let total = bookmarks.len();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut password_required = 0usize;

    for bookmark in bookmarks {
        let key = dedupe_key(
            &bookmark.name,
            &bookmark.host,
            bookmark.port,
            &bookmark.user,
        );
        let exists = store
            .profiles
            .iter()
            .any(|p| dedupe_key(&p.name, &p.host, p.port, &p.user) == key);
        if exists {
            skipped += 1;
            continue;
        }

        let profile = bookmark_to_profile(bookmark);
        if profile.password_required {
            password_required += 1;
        }
        match store.upsert(profile) {
            Ok(_) => imported += 1,
            Err(_) => skipped += 1,
        }
    }

    ImportSummary {
        source: "mobaxterm".to_string(),
        total,
        imported,
        skipped,
        password_required,
    }
}

/// 读取 `MobaXterm.ini` 文件并导入会话存储。
pub fn import_mobaxterm_file(store: &mut SessionStore, path: &Path) -> Result<ImportSummary> {
    let bytes = std::fs::read(path)?;
    let text = decode_text(&bytes);
    Ok(import_mobaxterm_into(store, &text))
}

/// 把书签转换为会话配置：不包含任何密码；密码 / 口令需要用户补录。
pub fn bookmark_to_profile(bookmark: MobaBookmark) -> SessionProfile {
    let user = bookmark.user.trim().to_string();
    let host = bookmark.host.trim().to_string();
    let port = if bookmark.port == 0 {
        22
    } else {
        bookmark.port
    };

    let (auth, password_required) = match bookmark.private_key {
        Some(path) if !path.trim().is_empty() => (
            AuthRef::PrivateKey {
                path: path.trim().to_string(),
            },
            // 私钥可能带口令（MobaXterm 的 Pass 字段无法迁移），提示用户可能需要口令
            bookmark.had_secret,
        ),
        _ => (
            AuthRef::Keychain {
                entry: account_key(&user, &host, port),
            },
            // 密码认证的导入会话一律需要用户输入一次密码（可选择存入钥匙串）
            true,
        ),
    };

    SessionProfile {
        id: String::new(),
        name: bookmark.name,
        host,
        port,
        user,
        auth,
        group: bookmark.group,
        color_tag: None,
        jump: bookmark.jump,
        source: Some("mobaxterm".to_string()),
        password_required,
        created_at: 0,
        last_used_at: None,
    }
}

fn dedupe_key(name: &str, host: &str, port: u16, user: &str) -> (String, String, u16, String) {
    (
        name.trim().to_lowercase(),
        host.trim().to_lowercase(),
        port,
        user.trim().to_lowercase(),
    )
}

fn bookmark_from_entries(entries: &[(String, String)]) -> Option<MobaBookmark> {
    let host = get(entries, "host")?;
    if host.is_empty() {
        return None;
    }
    let user = get(entries, "username")
        .or_else(|| get(entries, "user"))
        .unwrap_or_default();
    let port = get(entries, "port")
        .and_then(|p| p.parse::<u16>().ok())
        .filter(|p| *p > 0)
        .unwrap_or(22);
    let name = {
        let raw = get(entries, "sessionname").unwrap_or_default();
        if raw.is_empty() {
            if user.is_empty() {
                host.clone()
            } else {
                format!("{user}@{host}")
            }
        } else {
            raw
        }
    };
    let group = get(entries, "subrep").and_then(|sub| {
        let normalized = sub
            .split(['\\', '/'])
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("/");
        if normalized.is_empty() {
            None
        } else {
            Some(normalized)
        }
    });

    let private_key = get(entries, "privatekey")
        .filter(|v| !v.is_empty())
        .map(|v| expand_tilde(&v));
    let jump = {
        let proxy = get(entries, "proxyjump").unwrap_or_default();
        if !proxy.is_empty() {
            Some(proxy)
        } else {
            gateway_jump(entries)
        }
    };
    let remote_command = get(entries, "remotecommand").filter(|v| !v.is_empty());
    let had_secret = ["pass", "passphrase", "privatekeypass"]
        .iter()
        .any(|key| get(entries, key).is_some_and(|v| !v.is_empty()));

    Some(MobaBookmark {
        name,
        host,
        port,
        user,
        group,
        private_key,
        jump,
        remote_command,
        had_secret,
    })
}

/// MobaXterm 的 SSH 网关字段（不同版本键名略有差异）：拼成 FerroSSH 的 ProxyJump 规格。
fn gateway_jump(entries: &[(String, String)]) -> Option<String> {
    let host = get(entries, "gatewayhost")?;
    if host.is_empty() {
        return None;
    }
    let user = get(entries, "gatewayusername").or_else(|| get(entries, "gatewayuser"));
    let port = get(entries, "gatewayport").and_then(|p| p.parse::<u16>().ok());
    let mut spec = String::new();
    if let Some(user) = user.filter(|u| !u.is_empty()) {
        spec.push_str(&user);
        spec.push('@');
    }
    spec.push_str(&host);
    if let Some(port) = port.filter(|p| *p > 0 && *p != 22) {
        spec.push(':');
        spec.push_str(&port.to_string());
    }
    Some(spec)
}

/// 把 INI 文本切成 (段名, [(小写键, 原始值)])。
fn parse_ini(text: &str) -> Vec<(String, Vec<(String, String)>)> {
    let mut sections: Vec<(String, Vec<(String, String)>)> = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix('[') {
            if let Some(name) = rest.strip_suffix(']') {
                sections.push((name.trim().to_string(), Vec::new()));
                continue;
            }
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let Some((_, entries)) = sections.last_mut() else {
            continue;
        };
        entries.push((key.trim().to_ascii_lowercase(), clean_value(value)));
    }
    sections
}

/// 取某个键的值（同名键取第一个非空值）。
fn get(entries: &[(String, String)], key: &str) -> Option<String> {
    entries
        .iter()
        .find(|(k, v)| k == key && !v.is_empty())
        .map(|(_, v)| v.clone())
}

fn clean_value(raw: &str) -> String {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(trimmed);
    percent_decode(unquoted)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn expand_tilde(value: &str) -> String {
    if value == "~" {
        return home_dir()
            .map(|h| h.display().to_string())
            .unwrap_or_else(|| value.to_string());
    }
    if let Some(rest) = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        if let Some(home) = home_dir() {
            return home.join(rest).display().to_string();
        }
    }
    value.to_string()
}

/// 兼容 UTF-8（含 BOM）、UTF-16 LE/BE（带 BOM）以及非 UTF-8 的 ANSI 文本（宽松解码）。
fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// 读取并解码文本文件（供 Tauri / CLI 复用时可选；`import_mobaxterm_file` 内部也走这里）。
pub fn read_text_file(path: &Path) -> Result<String> {
    let bytes = std::fs::read(path)?;
    Ok(decode_text(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
[Settings]
version=24.1

[Bookmarks]
SubRep=
ImgNum=42
SessionName=gateway
Host=203.0.113.10
Port=22
UserName=demo
Pass=3A9F21D0B7
RemoteCommand=

[Bookmarks_1]
SubRep=prod\web
ImgNum=42
SessionName=web-01
Host=10.0.0.10
Port=2222
UserName=deploy
PrivateKey=~/.ssh/id_ed25519
RemoteCommand=cd /var/www

[Bookmarks_2]
SubRep=prod\db
ImgNum=42
SessionName=db%20primary
Host=10.0.0.20
UserName=root
Pass=ABCDEF
ProxyJump=demo@203.0.113.10:22

[Bookmarks_3]
SubRep=lab
SessionName=gw-hop
Host=10.0.0.30
UserName=ops
GatewayHost=203.0.113.10
GatewayUserName=demo
GatewayPort=2222

[Bookmarks_4]
ImgNum=41
SessionName=local-only
2000=#98#1%127.0.0.1%2000%%
"#;

    #[test]
    fn parses_ssh_bookmarks_and_skips_others() {
        let bookmarks = parse_mobaxterm_ini(SAMPLE);
        assert_eq!(bookmarks.len(), 4, "没有 Host 的段应被跳过");

        let gw = &bookmarks[0];
        assert_eq!(gw.name, "gateway");
        assert_eq!(gw.host, "203.0.113.10");
        assert_eq!(gw.port, 22);
        assert_eq!(gw.user, "demo");
        assert_eq!(gw.group, None);
        assert!(gw.had_secret, "Pass 字段应标记 had_secret");
        assert_eq!(gw.private_key, None);

        let web = &bookmarks[1];
        assert_eq!(web.name, "web-01");
        assert_eq!(web.port, 2222);
        assert_eq!(web.group.as_deref(), Some("prod/web"));
        let key_path = web.private_key.as_deref().expect("private key");
        assert!(key_path.ends_with("id_ed25519"), "path = {key_path}");
        assert!(key_path.contains(".ssh"), "~ 应展开为家目录: {key_path}");
        assert_eq!(web.remote_command.as_deref(), Some("cd /var/www"));
        assert!(!web.had_secret);

        let db = &bookmarks[2];
        assert_eq!(db.name, "db primary", "%20 应被解码");
        assert_eq!(db.port, 22, "缺省端口回退 22");
        assert_eq!(db.jump.as_deref(), Some("demo@203.0.113.10:22"));
        assert!(db.had_secret);

        let hop = &bookmarks[3];
        assert_eq!(hop.jump.as_deref(), Some("demo@203.0.113.10:2222"));
    }

    #[test]
    fn import_into_store_dedupes_and_never_stores_passwords() {
        let dir =
            std::env::temp_dir().join(format!("FerroSSH-moba-import-{}", uuid::Uuid::new_v4()));
        let mut store = SessionStore::load(&dir.join("sessions.json")).unwrap();

        let first = import_mobaxterm_into(&mut store, SAMPLE);
        assert_eq!(first.total, 4);
        assert_eq!(first.imported, 4);
        assert_eq!(first.skipped, 0);
        assert_eq!(
            first.password_required, 3,
            "gateway / db 无密钥且带 Pass，hop 无密钥"
        );
        assert_eq!(store.profiles.len(), 4);

        let web = store
            .profiles
            .iter()
            .find(|p| p.name == "web-01")
            .expect("web-01");
        match &web.auth {
            AuthRef::PrivateKey { path } => {
                assert!(path.ends_with("id_ed25519"), "path = {path}");
                assert!(path.contains(".ssh"), "~ 应展开为家目录: {path}");
            }
            other => panic!("expected PrivateKey, got {other:?}"),
        }
        assert_eq!(web.group.as_deref(), Some("prod/web"));
        assert_eq!(web.source.as_deref(), Some("mobaxterm"));

        let gateway = store
            .profiles
            .iter()
            .find(|p| p.name == "gateway")
            .expect("gateway");
        assert!(gateway.password_required);
        assert_eq!(
            gateway.auth,
            AuthRef::Keychain {
                entry: "demo@203.0.113.10:22".to_string()
            }
        );
        assert_eq!(gateway.keychain_entry(), "demo@203.0.113.10:22");

        let json = serde_json::to_string(&store.profiles).unwrap();
        assert!(!json.contains("3A9F21D0B7"), "加密 Pass 不应进入会话配置");
        assert!(!json.contains("ABCDEF"));
        assert!(!json.contains("\"pass\""));

        // 再次导入同一份文件应全部跳过
        let second = import_mobaxterm_into(&mut store, SAMPLE);
        assert_eq!(second.imported, 0);
        assert_eq!(second.skipped, 4);
        assert_eq!(store.profiles.len(), 4);
    }

    #[test]
    fn decodes_utf16_and_utf8_bom() {
        let text = "[Bookmarks]\r\nSessionName=测试主机\r\nHost=10.0.0.9\r\nUserName=root\r\n";
        let mut utf16 = vec![0xFF, 0xFE];
        for unit in text.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode_text(&utf16);
        let bookmarks = parse_mobaxterm_ini(&decoded);
        assert_eq!(bookmarks.len(), 1);
        assert_eq!(bookmarks[0].name, "测试主机");

        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice(text.as_bytes());
        let decoded = decode_text(&bom);
        assert!(decoded.contains("测试主机"));
    }

    #[test]
    fn percent_decode_only_touches_valid_escapes() {
        assert_eq!(percent_decode("100%CPU"), "100%CPU");
        assert_eq!(percent_decode("a%20b%2Fc"), "a b/c");
        assert_eq!(percent_decode("%E4%B8%AD"), "中");
        assert_eq!(percent_decode("50%"), "50%");
    }
}
