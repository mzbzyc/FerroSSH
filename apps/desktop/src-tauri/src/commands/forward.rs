//! 端口转发相关 command：启动 / 停止 / 列出，以及会话断开时的批量停止。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use ssh_core::forward::{start_forward, ForwardHandle, ForwardKind, ForwardSpec};

use crate::state::{AppState, ForwardEntry};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStartRequest {
    pub(crate) session_id: String,
    /// "local" | "remote" | "dynamic"
    kind: String,
    #[serde(default)]
    bind_host: String,
    bind_port: u16,
    #[serde(default)]
    target_host: String,
    #[serde(default)]
    target_port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInfoDto {
    id: String,
    session_id: String,
    kind: String,
    bind_host: String,
    bind_port: u16,
    target_host: String,
    target_port: u16,
}

/// 停止某个会话名下的全部端口转发（会话断开 / 远端退出时调用）。
pub(crate) async fn stop_session_forwards(app: &AppHandle, session_id: &str) {
    let handles: Vec<ForwardHandle> = {
        let state = app.state::<AppState>();
        let Ok(mut map) = state.forwards.lock() else {
            return;
        };
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, entry)| entry.session_id == session_id)
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| map.remove(&id).and_then(|mut entry| entry.handle.take()))
            .collect()
    };
    for handle in handles {
        handle.stop().await;
    }
}

/// 启动一条端口转发（本地 -L / 远程 -R / 动态 SOCKS5 -D）。
#[tauri::command]
pub async fn forward_start(
    state: State<'_, AppState>,
    req: ForwardStartRequest,
) -> Result<ForwardInfoDto, String> {
    let kind =
        ForwardKind::parse(&req.kind).ok_or_else(|| format!("不支持的转发类型：{}", req.kind))?;

    let session = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        let entry = map
            .get(&req.session_id)
            .ok_or_else(|| "会话不存在或已断开".to_string())?;
        entry
            .session
            .clone()
            .ok_or_else(|| "会话已断开".to_string())?
    };

    let target_host = req.target_host.trim().to_string();
    if kind != ForwardKind::Dynamic && (target_host.is_empty() || req.target_port == 0) {
        return Err("请填写目标主机与目标端口".to_string());
    }

    let spec = ForwardSpec {
        kind,
        bind_host: req.bind_host.trim().to_string(),
        bind_port: req.bind_port,
        target_host,
        target_port: req.target_port,
    };

    let handle = start_forward(session, spec)
        .await
        .map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let info = ForwardInfoDto {
        id: id.clone(),
        session_id: req.session_id.clone(),
        kind: kind.as_str().to_string(),
        bind_host: handle.bind_host.clone(),
        bind_port: handle.bind_port,
        target_host: handle.target_host.clone(),
        target_port: handle.target_port,
    };

    state.forwards.lock().map_err(|e| e.to_string())?.insert(
        id,
        ForwardEntry {
            session_id: req.session_id,
            info: info.clone(),
            handle: Some(handle),
        },
    );
    Ok(info)
}

/// 停止一条端口转发并释放监听端口。
#[tauri::command]
pub async fn forward_stop(state: State<'_, AppState>, forward_id: String) -> Result<(), String> {
    let entry = {
        let mut map = state.forwards.lock().map_err(|e| e.to_string())?;
        map.remove(&forward_id)
    };
    if let Some(mut entry) = entry {
        if let Some(handle) = entry.handle.take() {
            handle.stop().await;
        }
    }
    Ok(())
}

/// 列出当前所有运行中的端口转发。
#[tauri::command]
pub fn forward_list(state: State<'_, AppState>) -> Result<Vec<ForwardInfoDto>, String> {
    let map = state.forwards.lock().map_err(|e| e.to_string())?;
    Ok(map.values().map(|entry| entry.info.clone()).collect())
}
