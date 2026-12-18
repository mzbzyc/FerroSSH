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

/// 生成钥匙串条目的账户名：`user@host:port`。
pub fn account_key(user: &str, host: &str, port: u16) -> String {
    format!("{user}@{host}:{port}")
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
