//! ProxyJump 解析：把 `ProxyJump` / `--jump` 字符串解析成跳板机链路。
//!
//! 支持逗号分隔的多跳，每一跳写成 `[user@]host[:port]`，其中 `host` 可以是
//! `~/.ssh/config` 里的别名（会按 HostName / User / Port / IdentityFile 解析）。
//! 跳板机认证优先用配置里的 IdentityFile，其次用系统钥匙串里保存的密码。

use crate::config::SshConfig;
use crate::error::{Result, SshError};
use crate::secrets::{account_key, load_password};
use crate::session::{Auth, JumpHop};

/// 解析跳板机字符串为 `JumpHop` 列表；`none` / 空串返回空列表。
pub fn resolve_jumps(spec: &str, cfg: &SshConfig) -> Result<Vec<JumpHop>> {
    let mut hops = Vec::new();
    for raw in spec.split(',') {
        let entry = raw.trim();
        if entry.is_empty() || entry.eq_ignore_ascii_case("none") {
            continue;
        }
        hops.push(resolve_one(entry, cfg)?);
    }
    Ok(hops)
}

fn resolve_one(entry: &str, cfg: &SshConfig) -> Result<JumpHop> {
    let (explicit_user, host_part, explicit_port) = split_entry(entry);
    let resolved = cfg.resolve(host_part);
    let hostname = resolved.hostname.clone();
    let port = explicit_port.unwrap_or(resolved.port);

    let user = explicit_user
        .or_else(|| resolved.user.clone())
        .or_else(local_username)
        .ok_or_else(|| {
            SshError::Config(format!(
                "无法确定跳板机 {entry} 的用户名，请写成 user@host 形式"
            ))
        })?;

    let account = account_key(&user, &hostname, port);
    let auth = if let Some(path) = resolved
        .identity_files
        .iter()
        .find(|path| path.exists())
        .cloned()
    {
        // 跳板机没有交互输入口令的入口：加密私钥交给 ssh-agent 签名（自动探测 agent）
        if crate::session::private_key_needs_passphrase(&path).unwrap_or(false) {
            Auth::Agent { sock: None }
        } else {
            Auth::PrivateKey {
                path,
                passphrase: None,
            }
        }
    } else if let Some(saved) = load_password(&account)? {
        Auth::Password(saved.to_string())
    } else {
        return Err(SshError::Config(format!(
            "跳板机 {user}@{hostname}:{port} 没有可用凭据：请在 ~/.ssh/config 中为它配置 IdentityFile，或先单独连接一次并勾选「保存密码到系统钥匙串」"
        )));
    };

    Ok(JumpHop {
        alias: entry.to_string(),
        host: hostname,
        port,
        user,
        auth,
    })
}

/// 拆分 `[user@]host[:port]`，支持 `[ipv6]:port`。
fn split_entry(entry: &str) -> (Option<String>, &str, Option<u16>) {
    let (user, rest) = match entry.rsplit_once('@') {
        Some((user, rest)) if !user.is_empty() => (Some(user.to_string()), rest),
        _ => (None, entry),
    };

    if let Some(stripped) = rest.strip_prefix('[') {
        if let Some((host, tail)) = stripped.split_once(']') {
            let port = tail.strip_prefix(':').and_then(|p| p.parse::<u16>().ok());
            return (user, host, port);
        }
    }

    match rest.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && !host.contains(':') => {
            match port.parse::<u16>() {
                Ok(parsed) => (user, host, Some(parsed)),
                Err(_) => (user, rest, None),
            }
        }
        _ => (user, rest, None),
    }
}

fn local_username() -> Option<String> {
    std::env::var("USER")
        .ok()
        .or_else(|| std::env::var("USERNAME").ok())
        .filter(|name| !name.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_user_host_port_forms() {
        assert_eq!(
            split_entry("ops@bastion.example.com:2222"),
            (Some("ops".to_string()), "bastion.example.com", Some(2222))
        );
        assert_eq!(split_entry("bastion"), (None, "bastion", None));
        assert_eq!(
            split_entry("ops@10.0.0.1"),
            (Some("ops".to_string()), "10.0.0.1", None)
        );
        assert_eq!(split_entry("[::1]:2200"), (None, "::1", Some(2200)));
    }

    #[test]
    fn resolves_alias_from_ssh_config() {
        let key = format!("{}/tests/fixtures/host_ed25519", env!("CARGO_MANIFEST_DIR"));
        let cfg = SshConfig::parse(&format!(
            "Host bastion\n  HostName 10.0.0.9\n  User ops\n  Port 2201\n  IdentityFile {key}\n"
        ));
        let hops = resolve_jumps("bastion", &cfg).expect("应能解析别名");
        assert_eq!(hops.len(), 1);
        assert_eq!(hops[0].host, "10.0.0.9");
        assert_eq!(hops[0].port, 2201);
        assert_eq!(hops[0].user, "ops");
        assert!(matches!(hops[0].auth, Auth::PrivateKey { .. }));
    }

    #[test]
    fn explicit_user_and_port_override_config() {
        let key = format!("{}/tests/fixtures/host_ed25519", env!("CARGO_MANIFEST_DIR"));
        let cfg = SshConfig::parse(&format!(
            "Host bastion\n  HostName 10.0.0.9\n  User ops\n  IdentityFile {key}\n"
        ));
        let hops = resolve_jumps("admin@bastion:2022", &cfg).unwrap();
        assert_eq!(hops[0].user, "admin");
        assert_eq!(hops[0].port, 2022);
    }

    #[test]
    fn multiple_hops_are_split_by_comma() {
        let key = format!("{}/tests/fixtures/host_ed25519", env!("CARGO_MANIFEST_DIR"));
        let cfg = SshConfig::parse(&format!(
            "Host a\n  HostName 10.0.0.1\n  IdentityFile {key}\nHost b\n  HostName 10.0.0.2\n  IdentityFile {key}\n"
        ));
        let hops = resolve_jumps("a, b", &cfg).unwrap();
        assert_eq!(hops.len(), 2);
        assert_eq!(hops[0].host, "10.0.0.1");
        assert_eq!(hops[1].host, "10.0.0.2");
        assert!(resolve_jumps("none", &cfg).unwrap().is_empty());
    }

    #[test]
    fn encrypted_jump_key_falls_back_to_agent() {
        let key = format!(
            "{}/tests/fixtures/user_ed25519_encrypted",
            env!("CARGO_MANIFEST_DIR")
        );
        let cfg = SshConfig::parse(&format!(
            "Host bastion\n  HostName 10.0.0.9\n  User ops\n  IdentityFile {key}\n"
        ));
        let hops = resolve_jumps("bastion", &cfg).unwrap();
        // 跳板机无法交互输入口令：加密私钥改用 ssh-agent 自动探测
        assert!(matches!(hops[0].auth, Auth::Agent { sock: None }));
    }
}
