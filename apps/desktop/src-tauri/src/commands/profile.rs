//! 会话配置相关 command：列出 / 保存 / 删除 / 导入 / 导出，以及钥匙串条目解析。

use std::path::Path;

use ssh_core::profiles::{SessionProfile, SessionStore};
use ssh_core::ImportSummary;

/// 解析某条会话配置对应的钥匙串条目名：优先沿用配置中已保存的 `entry`（旧版条目），
/// 否则按 `user@host:port#<profileId>` 生成。
pub(crate) fn profile_account_key(profile_id: &str, user: &str, host: &str, port: u16) -> String {
    let explicit = SessionStore::load_default()
        .ok()
        .and_then(|store| store.get(profile_id).map(|p| p.auth.clone()))
        .and_then(|auth| match auth {
            ssh_core::AuthRef::Keychain { entry } if !entry.trim().is_empty() => {
                Some(entry.trim().to_string())
            }
            _ => None,
        });
    explicit.unwrap_or_else(|| ssh_core::account_key_for(user, host, port, Some(profile_id)))
}

/// 更新会话的最近使用时间；`clear_password_required` 为 true 时同时清除「需补录密码」标记。
pub(crate) fn touch_profile(profile_id: &str, clear_password_required: bool) {
    let Ok(mut store) = SessionStore::load_default() else {
        return;
    };
    if !store.touch(profile_id) {
        return;
    }
    if clear_password_required {
        if let Some(profile) = store.profiles.iter_mut().find(|p| p.id == profile_id) {
            profile.password_required = false;
        }
    }
    let _ = store.save();
}

/// 导出保存的会话为 ssh-config / mobaxterm 文件（不含密码 / 口令），返回导出的会话数。
#[tauri::command]
pub fn session_export_profiles(format: String, path: String) -> Result<usize, String> {
    let store = SessionStore::load_default().map_err(|e| e.to_string())?;
    let text = match format.as_str() {
        "ssh-config" => ssh_core::export_ssh_config(&store.profiles),
        "mobaxterm" => ssh_core::export_mobaxterm_ini(&store.profiles),
        other => return Err(format!("不支持的导出格式：{other}")),
    };
    let path = path.trim();
    if path.is_empty() {
        return Err("导出路径不能为空".to_string());
    }
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(store.profiles.len())
}

/// 列出 FerroSSH 自己保存的会话（`~/.ferrossh/sessions.json`）。
#[tauri::command]
pub async fn session_profiles_list() -> Result<Vec<SessionProfile>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        SessionStore::load_default()
            .map(|store| store.profiles)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 新增或更新一条会话：空 id 由后端生成，createdAt 自动补齐，钥匙串条目名自动规范化。
#[tauri::command]
pub async fn session_profile_save(profile: SessionProfile) -> Result<SessionProfile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        let saved = store.upsert(profile).map_err(|e| e.to_string())?;
        store.save().map_err(|e| e.to_string())?;
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 删除一条保存的会话（不会删除系统钥匙串里的密码）。
#[tauri::command]
pub async fn session_profile_delete(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        if store.remove(&id) {
            store.save().map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 从 `MobaXterm.ini` 导入会话（不导入密码 / 口令，按名称+主机+端口+用户去重）。
#[tauri::command]
pub async fn session_import_mobaxterm(path: String) -> Result<ImportSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = SessionStore::load_default().map_err(|e| e.to_string())?;
        let summary = ssh_core::import_mobaxterm_file(&mut store, Path::new(&path))
            .map_err(|e| e.to_string())?;
        if summary.imported > 0 {
            store.save().map_err(|e| e.to_string())?;
        }
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}
