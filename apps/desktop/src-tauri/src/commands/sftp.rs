//! SFTP 相关 command：列目录、上传 / 下载 / 取消、建目录、删除、重命名。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use ssh_core::sftp::{SftpClient, TransferControl};

use crate::state::AppState;

/// 进度事件的最小间隔（字节），避免小文件刷屏。
const PROGRESS_STEP: u64 = 512 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpEntryDto {
    name: String,
    is_dir: bool,
    size: u64,
    /// 权限位（Unix mode & 0o7777）
    mode: Option<u32>,
    /// 修改时间（Unix 秒）
    modified: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SftpListingDto {
    /// 规范化后的当前目录（绝对路径）
    path: String,
    entries: Vec<SftpEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SftpProgressEvent {
    session_id: String,
    direction: String,
    name: String,
    done: u64,
    total: u64,
}

/// 获取（或懒加载）某个会话的 SFTP 客户端。
pub(crate) async fn get_sftp(
    state: &AppState,
    session_id: &str,
) -> Result<Arc<SftpClient>, String> {
    let (session, existing) = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        let entry = map
            .get(session_id)
            .ok_or_else(|| "会话不存在或已断开".to_string())?;
        (
            entry
                .session
                .clone()
                .ok_or_else(|| "会话已断开".to_string())?,
            entry.sftp.clone(),
        )
    };

    if let Some(sftp) = existing {
        return Ok(sftp);
    }

    // 打开 SFTP 子系统通道（不持锁跨 await）
    let sftp = Arc::new(session.open_sftp().await.map_err(|e| e.to_string())?);

    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(entry) = map.get_mut(session_id) {
        // 并发首次调用时以先写入的为准
        if let Some(existing) = &entry.sftp {
            return Ok(existing.clone());
        }
        entry.sftp = Some(sftp.clone());
    }
    Ok(sftp)
}

/// 列出远端目录；返回规范化后的绝对路径与条目。
#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<SftpListingDto, String> {
    let sftp = get_sftp(&state, &session_id).await?;

    // 规范化失败（例如目录不存在）时退回原始路径，让 list 报出真实错误
    let canonical = sftp
        .canonicalize(&path)
        .await
        .unwrap_or_else(|_| path.clone());

    let entries = sftp.list(&canonical).await.map_err(|e| e.to_string())?;

    Ok(SftpListingDto {
        path: canonical,
        entries: entries
            .into_iter()
            .map(|entry| SftpEntryDto {
                name: entry.name,
                is_dir: entry.is_dir,
                size: entry.size,
                mode: entry.mode,
                modified: entry.modified.and_then(|t| {
                    t.duration_since(std::time::UNIX_EPOCH)
                        .ok()
                        .map(|d| d.as_secs() as i64)
                }),
            })
            .collect(),
    })
}

/// 下载远端文件到本地路径，期间推送 `sftp://progress` 事件。
///
/// `transfer_id` 供 `sftp_cancel` 取消该任务；`rate_limit` 为每秒字节数上限（省略或 0 表示不限速）。
#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    remote: String,
    local: String,
    transfer_id: Option<String>,
    rate_limit: Option<u64>,
) -> Result<u64, String> {
    let sftp = get_sftp(&state, &session_id).await?;
    let total = sftp.file_size(&remote).await.unwrap_or(0);
    let name = remote
        .rsplit('/')
        .next()
        .unwrap_or(remote.as_str())
        .to_string();

    let flag = Arc::new(AtomicBool::new(false));
    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.insert(id.to_string(), flag.clone());
    }
    let control = TransferControl::new(
        transfer_id.as_ref().map(|_| flag.clone()),
        rate_limit.unwrap_or(0),
    );

    let mut last_emitted = 0u64;
    let result = sftp
        .download_with_control(&remote, Path::new(&local), &control, |done| {
            if done == total || done.saturating_sub(last_emitted) >= PROGRESS_STEP {
                last_emitted = done;
                let _ = app.emit(
                    "sftp://progress",
                    SftpProgressEvent {
                        session_id: session_id.clone(),
                        direction: "download".to_string(),
                        name: name.clone(),
                        done,
                        total,
                    },
                );
            }
        })
        .await;

    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.remove(id);
    }
    let bytes = result.map_err(|e| e.to_string())?;

    let _ = app.emit(
        "sftp://progress",
        SftpProgressEvent {
            session_id,
            direction: "download".to_string(),
            name,
            done: bytes,
            total: bytes.max(total),
        },
    );

    Ok(bytes)
}

/// 上传本地文件到远端路径，期间推送 `sftp://progress` 事件。
///
/// `transfer_id` 供 `sftp_cancel` 取消该任务；`rate_limit` 为每秒字节数上限（省略或 0 表示不限速）。
#[tauri::command]
pub async fn sftp_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    local: String,
    remote: String,
    transfer_id: Option<String>,
    rate_limit: Option<u64>,
) -> Result<u64, String> {
    let sftp = get_sftp(&state, &session_id).await?;
    let total = tokio::fs::metadata(&local)
        .await
        .map(|meta| meta.len())
        .unwrap_or(0);
    let name = remote
        .rsplit('/')
        .next()
        .unwrap_or(remote.as_str())
        .to_string();

    let flag = Arc::new(AtomicBool::new(false));
    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.insert(id.to_string(), flag.clone());
    }
    let control = TransferControl::new(
        transfer_id.as_ref().map(|_| flag.clone()),
        rate_limit.unwrap_or(0),
    );

    let mut last_emitted = 0u64;
    let result = sftp
        .upload_with_control(Path::new(&local), &remote, &control, |done| {
            if done == total || done.saturating_sub(last_emitted) >= PROGRESS_STEP {
                last_emitted = done;
                let _ = app.emit(
                    "sftp://progress",
                    SftpProgressEvent {
                        session_id: session_id.clone(),
                        direction: "upload".to_string(),
                        name: name.clone(),
                        done,
                        total,
                    },
                );
            }
        })
        .await;

    if let (Some(id), Ok(mut map)) = (transfer_id.as_deref(), state.transfers.lock()) {
        map.remove(id);
    }
    let bytes = result.map_err(|e| e.to_string())?;

    let _ = app.emit(
        "sftp://progress",
        SftpProgressEvent {
            session_id,
            direction: "upload".to_string(),
            name,
            done: bytes,
            total: bytes.max(total),
        },
    );

    Ok(bytes)
}

/// 取消进行中的 SFTP 传输任务：设置取消标志，传输会在下一个分块边界返回「传输已取消」。
#[tauri::command]
pub fn sftp_cancel(state: State<'_, AppState>, transfer_id: String) -> Result<bool, String> {
    let map = state.transfers.lock().map_err(|e| e.to_string())?;
    match map.get(&transfer_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// 在远端新建目录（单层；父目录需已存在）。
#[tauri::command]
pub async fn sftp_mkdir(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("目录路径不能为空".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.create_dir(path).await.map_err(|e| e.to_string())
}

/// 删除远端文件或空目录（非空目录会失败）。
#[tauri::command]
pub async fn sftp_delete(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
    is_dir: bool,
) -> Result<(), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("路径不能为空".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.delete(path, is_dir).await.map_err(|e| e.to_string())
}

/// 递归删除远端文件或目录（目录会先删空其中内容），返回删除的条目总数。
#[tauri::command]
pub async fn sftp_delete_recursive(
    state: State<'_, AppState>,
    session_id: String,
    path: String,
) -> Result<u64, String> {
    let path = path.trim();
    if path.is_empty() || path == "/" {
        return Err("不能删除根目录".to_string());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.delete_recursive(path).await.map_err(|e| e.to_string())
}

/// 重命名 / 移动远端文件或目录。
#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    session_id: String,
    from: String,
    to: String,
) -> Result<(), String> {
    let from = from.trim();
    let to = to.trim();
    if from.is_empty() || to.is_empty() {
        return Err("路径不能为空".to_string());
    }
    if from == to {
        return Ok(());
    }
    let sftp = get_sftp(&state, &session_id).await?;
    sftp.rename(from, to).await.map_err(|e| e.to_string())
}
