//! 本地文件系统相关 command：列目录、删除、新建文件夹、在文件管理器中显示。

use std::path::Path;

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalEntryDto {
    name: String,
    is_dir: bool,
    size: u64,
    modified: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalListingDto {
    path: String,
    parent: Option<String>,
    entries: Vec<LocalEntryDto>,
}

/// 默认本地目录：系统下载目录（不存在时退回用户主目录）。
fn default_local_dir() -> std::path::PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok();
    if let Some(home) = home {
        let downloads = Path::new(&home).join("Downloads");
        if downloads.is_dir() {
            return downloads;
        }
        return std::path::PathBuf::from(home);
    }
    std::path::PathBuf::from(".")
}

/// 列出本地目录（供 SFTP 双栏视图的本地侧使用）；`path` 为空时返回系统下载目录。
#[tauri::command]
pub fn local_list_dir(path: Option<String>) -> Result<LocalListingDto, String> {
    let dir = match path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        Some(p) => std::path::PathBuf::from(p),
        None => default_local_dir(),
    };
    let read =
        std::fs::read_dir(&dir).map_err(|e| format!("无法读取本地目录 {}：{e}", dir.display()))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        let Ok(meta) = item.metadata() else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);
        entries.push(LocalEntryDto {
            name: item.file_name().to_string_lossy().to_string(),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    let parent = dir
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| !p.is_empty());
    Ok(LocalListingDto {
        path: dir.to_string_lossy().to_string(),
        parent,
        entries,
    })
}

/// 递归统计本地路径包含的条目数（文件 / 目录自身各算 1 项）
fn count_local_items(path: &Path) -> u64 {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(_) => return 0,
    };
    if !meta.is_dir() {
        return 1;
    }
    let mut count = 1u64;
    if let Ok(read) = std::fs::read_dir(path) {
        for item in read.flatten() {
            count += count_local_items(&item.path());
        }
    }
    count
}

/// 删除本地文件或目录（目录递归删除），返回删除的条目总数。
#[tauri::command]
pub fn local_delete(paths: Vec<String>) -> Result<u64, String> {
    let mut removed = 0u64;
    for raw in paths {
        let path = std::path::PathBuf::from(raw.trim());
        if raw.trim().is_empty() || path.parent().is_none() {
            return Err("不能删除根目录".to_string());
        }
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| format!("无法访问 {}：{e}", path.display()))?;
        removed += count_local_items(&path);
        if meta.is_dir() {
            std::fs::remove_dir_all(&path)
                .map_err(|e| format!("删除目录 {} 失败：{e}", path.display()))?;
        } else {
            std::fs::remove_file(&path)
                .map_err(|e| format!("删除文件 {} 失败：{e}", path.display()))?;
        }
    }
    Ok(removed)
}

/// 在本地目录下新建文件夹，返回新目录路径。
#[tauri::command]
pub fn local_mkdir(parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err("名称不能为空，且不能包含路径分隔符".to_string());
    }
    let dir = std::path::PathBuf::from(parent.trim()).join(name);
    std::fs::create_dir(&dir).map_err(|e| format!("无法创建目录 {}：{e}", dir.display()))?;
    Ok(dir.to_string_lossy().to_string())
}

/// 在系统文件管理器中显示本地文件或目录（Windows 资源管理器 / macOS Finder / Linux xdg-open）。
#[tauri::command]
pub fn local_reveal(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(path.trim());
    if !target.exists() {
        return Err(format!("路径不存在：{}", target.display()));
    }
    #[cfg(target_os = "windows")]
    {
        let arg = if target.is_dir() {
            target.to_string_lossy().to_string()
        } else {
            format!("/select,{}", target.to_string_lossy())
        };
        std::process::Command::new("explorer")
            .arg(arg)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器：{e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开 Finder：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target.clone()
        } else {
            target
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or(target.clone())
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器：{e}"))?;
    }
    Ok(())
}
