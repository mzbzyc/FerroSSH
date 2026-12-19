//! 文件化配置相关 command（M9）：settings / keybindings / snippets / tasks / themes / workspaces，
//! 以及配置目录变更监听。

use std::path::Path;
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Emitter};

use ssh_core::appconfig;
use ssh_core::config::config_dir;

/// 启动加载配置快照；首次运行（settings.json 不存在）且带旧版 localStorage 数据时自动迁移。
#[tauri::command]
pub async fn config_load(legacy: Option<Value>) -> Result<appconfig::ConfigSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || appconfig::load_or_migrate(legacy.as_ref()))
        .await
        .map_err(|e| e.to_string())?
}

/// 保存用户设置到 `settings.json`（与已有文件合并，保留未知字段）。
#[tauri::command]
pub fn config_save_settings(settings: Value) -> Result<(), String> {
    appconfig::save_settings_in(&config_dir(), &settings)
}

/// 保存界面状态到 `state.json`（折叠分组、排序、收藏、恢复标签等）。
#[tauri::command]
pub fn config_save_state(state: Value) -> Result<(), String> {
    appconfig::save_state_in(&config_dir(), &state)
}

/// 保存快捷片段到 `snippets.json`。
#[tauri::command]
pub fn config_save_snippets(snippets: Value) -> Result<(), String> {
    appconfig::save_snippets_in(&config_dir(), &snippets)
}

/// 保存自定义快捷键到 `keybindings.json`。
#[tauri::command]
pub fn config_save_keybindings(bindings: Value) -> Result<(), String> {
    appconfig::save_keybindings_in(&config_dir(), &bindings)
}

/// 保存登录后任务到 `tasks.json`。
#[tauri::command]
pub fn config_save_tasks(tasks: Value) -> Result<(), String> {
    appconfig::save_tasks_in(&config_dir(), &tasks)
}

/// 从 JSON 值导入主题到 `themes/<id>.json`，返回带 id 的主题。
#[tauri::command]
pub fn config_save_theme(theme: Value) -> Result<Value, String> {
    appconfig::import_theme_value_in(&config_dir(), &theme)
}

/// 从主题文件导入（读取 JSON/JSONC 并复制到 themes 目录）。
#[tauri::command]
pub fn config_import_theme_file(path: String) -> Result<Value, String> {
    appconfig::import_theme_file_in(&config_dir(), Path::new(&path))
}

/// 删除自定义主题。
#[tauri::command]
pub fn config_delete_theme(id: String) -> Result<(), String> {
    appconfig::delete_theme_in(&config_dir(), &id)
}

/// 保存工作区（tabs 为已脱敏的标签数组），返回摘要 `{ file, name, tabCount, updatedAt }`。
#[tauri::command]
pub fn config_save_workspace(
    name: String,
    tabs: Value,
    file: Option<String>,
) -> Result<Value, String> {
    appconfig::save_workspace_in(&config_dir(), &name, &tabs, file.as_deref())
}

/// 读取工作区文件内容。
#[tauri::command]
pub fn config_load_workspace(file: String) -> Result<Value, String> {
    appconfig::load_workspace_in(&config_dir(), &file)
}

/// 删除工作区文件。
#[tauri::command]
pub fn config_delete_workspace(file: String) -> Result<(), String> {
    appconfig::delete_workspace_in(&config_dir(), &file)
}

/// 用系统默认程序打开配置目录中的文件 / 文件夹（settings.json、keybindings.json 等）。
#[tauri::command]
pub fn config_open(kind: String) -> Result<(), String> {
    let dir = config_dir();
    appconfig::ensure_defaults_in(&dir)?;
    let path = match kind.as_str() {
        "settings" => dir.join(appconfig::SETTINGS_FILE),
        "keybindings" => dir.join(appconfig::KEYBINDINGS_FILE),
        "snippets" => dir.join(appconfig::SNIPPETS_FILE),
        "tasks" => dir.join(appconfig::TASKS_FILE),
        "schema" => dir.join(appconfig::SCHEMA_FILE),
        "themes" => {
            let p = dir.join(appconfig::THEMES_DIR);
            std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            p
        }
        "workspaces" => {
            let p = dir.join(appconfig::WORKSPACES_DIR);
            std::fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            p
        }
        "dir" => dir.clone(),
        other => return Err(format!("未知的配置项：{other}")),
    };
    open_in_os(&path)
}

/// 用系统默认程序打开文件或文件夹。
fn open_in_os(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("路径不存在：{}", path.display()));
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path.to_string_lossy()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开失败：{e}"))?;
        Ok(())
    }
}

/// 轮询配置目录变化（约 0.9s 一次），外部修改文件后 emit `config://changed`（附变更文件名列表）。
pub(crate) fn start_config_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let dir = config_dir();
        let mut last = appconfig::config_signature(&dir);
        loop {
            std::thread::sleep(Duration::from_millis(900));
            let now = appconfig::config_signature(&dir);
            if now != last {
                let mut changed: Vec<String> = Vec::new();
                for (key, sig) in &now {
                    if last.get(key) != Some(sig) {
                        changed.push(key.clone());
                    }
                }
                for key in last.keys() {
                    if !now.contains_key(key) {
                        changed.push(key.clone());
                    }
                }
                last = now;
                if !changed.is_empty() {
                    changed.sort();
                    let _ = app.emit("config://changed", changed);
                }
            }
        }
    });
}
