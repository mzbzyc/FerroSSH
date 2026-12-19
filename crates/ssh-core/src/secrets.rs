//! 凭据存储：把密码放进系统钥匙串，而不是写进配置文件。
//!
//! - Windows：Credential Manager
//! - macOS：Keychain
//! - Linux：Secret Service（需要 DBus / gnome-keyring 或 KWallet）
//!
//! 条目以 `(service="FerroSSH", account="user@host:port")` 标识。
//! 读出的密码用 `Zeroizing<String>` 包裹，离开作用域时自动清零内存。

use zeroize::Zeroizing;

use crate::error::{Result, SshError};

const SERVICE: &str = "FerroSSH";

/// 生成钥匙串条目的账户名：`user@host:port`（无会话配置的手动连接 / 旧版配置）。
pub fn account_key(user: &str, host: &str, port: u16) -> String {
    format!("{user}@{host}:{port}")
}

/// 生成带会话 id 的钥匙串条目账户名：`user@host:port#<profileId>`。
///
/// 同一主机可以保存多条会话配置，各自使用独立密码；`profile_id` 为空时回退旧格式
/// `user@host:port`，保持与历史版本的兼容。
pub fn account_key_for(user: &str, host: &str, port: u16, profile_id: Option<&str>) -> String {
    let base = account_key(user, host, port);
    match profile_id.map(str::trim).filter(|id| !id.is_empty()) {
        Some(id) => format!("{base}#{id}"),
        None => base,
    }
}

/// 保存密码（覆盖旧值）。
pub fn save_password(account: &str, password: &str) -> Result<()> {
    let entry = entry(account)?;
    entry
        .set_password(password)
        .map_err(|e| SshError::Secret(e.to_string()))
}

/// 读取密码；不存在时返回 `Ok(None)`。
pub fn load_password(account: &str) -> Result<Option<Zeroizing<String>>> {
    let entry = entry(account)?;
    match entry.get_password() {
        Ok(password) => Ok(Some(Zeroizing::new(password))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(SshError::Secret(e.to_string())),
    }
}

/// 删除已保存的密码；不存在时视为成功。
pub fn delete_password(account: &str) -> Result<()> {
    let entry = entry(account)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(SshError::Secret(e.to_string())),
    }
}

fn entry(account: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, account).map_err(|e| SshError::Secret(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_key_includes_profile_id_and_falls_back_to_legacy() {
        assert_eq!(
            account_key("deploy", "10.0.0.10", 22),
            "deploy@10.0.0.10:22"
        );
        assert_eq!(
            account_key_for("deploy", "10.0.0.10", 22, Some("profile-1")),
            "deploy@10.0.0.10:22#profile-1"
        );
        assert_eq!(
            account_key_for("deploy", "10.0.0.10", 22, None),
            "deploy@10.0.0.10:22"
        );
        assert_eq!(
            account_key_for("deploy", "10.0.0.10", 22, Some("  ")),
            "deploy@10.0.0.10:22"
        );
    }
}
