//! FerroSSH 桌面端 Tauri 后端：把 ssh-core 包装成 IPC command 与事件。
//!
//! 模块划分：
//! - `state`：`AppState`（会话表 / 转发表 / 传输取消标志 / 启动参数）；
//! - `commands::ssh`：连接、Shell 泵（16ms / 64KB 输出合并）、写入 / 尺寸 / 断开；
//! - `commands::sftp`：列目录、上传 / 下载 / 取消（限速 + 取消标志）、建目录 / 删除 / 重命名；
//! - `commands::forward`：本地 / 远程 / 动态端口转发；
//! - `commands::local`：SFTP 本地侧目录列表 / 删除 / 新建 / 在文件管理器中显示；
//! - `commands::profile`：会话配置（sessions.json）与钥匙串条目解析；
//! - `commands::config`：文件化配置（settings / keybindings / snippets / tasks / themes / workspaces）与变更监听；
//! - `commands::launch`：命令行 / URL scheme 启动参数解析。
//!
//! 主机密钥（TOFU）流程：
//! - 默认使用 `HostKeyPolicy::Strict`（同时只读参考 `~/.ssh/known_hosts`），未知指纹时返回
//!   `ConnectError::HostKeyUnknown`，前端弹出确认框展示指纹；
//! - 用户点击「信任并继续」后带 `trustHostKey: true` 重试，后端用 `TrustAndRecord`
//!   写入 `~/.ferrossh/known_hosts` 并继续认证；
//! - 指纹不一致返回 `ConnectError::HostKeyMismatch`，前端直接报错阻断。

use tauri::{Emitter, Manager};

mod commands;
mod state;

pub use state::AppState;

use commands::config::start_config_watcher;
use commands::launch::{parse_open_target, parse_workspace_arg};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // 开发 / 自动化测试时可用 FERROSSH_NO_SINGLE_INSTANCE=1 跳过单实例锁（避免与已安装实例互相干扰）
    let builder = if std::env::var_os("FERROSSH_NO_SINGLE_INSTANCE").is_some() {
        builder
    } else {
        // 单实例：第二次启动时聚焦已有窗口并退出新进程（需注册在其他插件之前）；
        // 若命令行带了 `[user@]host[:port]` / `ssh://...` 或 `--workspace <名称>`，通知前端
        builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(target) = parse_open_target(&args) {
                // 主实例窗口已在运行：直接通知前端；不写入 pending_open，避免页面重载时重复弹出
                let _ = app.emit("cli://open", target);
            }
            if let Some(workspace) = parse_workspace_arg(&args) {
                let _ = app.emit("cli://workspace", workspace);
            }
        }))
    };
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            if let Some(target) = parse_open_target(&args) {
                if let Ok(mut slot) = app.state::<AppState>().pending_open.lock() {
                    *slot = Some(target);
                }
            }
            if let Some(workspace) = parse_workspace_arg(&args) {
                if let Ok(mut slot) = app.state::<AppState>().pending_workspace.lock() {
                    *slot = Some(workspace);
                }
            }
            start_config_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ssh::ssh_list_hosts,
            commands::ssh::ssh_connect,
            commands::ssh::ssh_start_shell,
            commands::ssh::ssh_write,
            commands::ssh::ssh_resize,
            commands::ssh::ssh_disconnect,
            commands::ssh::ssh_forget_password,
            commands::sftp::sftp_list,
            commands::sftp::sftp_download,
            commands::sftp::sftp_upload,
            commands::sftp::sftp_cancel,
            commands::forward::forward_start,
            commands::forward::forward_stop,
            commands::forward::forward_list,
            commands::sftp::sftp_mkdir,
            commands::sftp::sftp_delete,
            commands::sftp::sftp_delete_recursive,
            commands::sftp::sftp_rename,
            commands::local::local_list_dir,
            commands::local::local_delete,
            commands::local::local_mkdir,
            commands::local::local_reveal,
            commands::launch::take_launch_target,
            commands::launch::take_launch_workspace,
            commands::profile::session_profiles_list,
            commands::profile::session_profile_save,
            commands::profile::session_profile_delete,
            commands::profile::session_import_mobaxterm,
            commands::profile::session_export_profiles,
            commands::config::config_load,
            commands::config::config_save_settings,
            commands::config::config_save_state,
            commands::config::config_save_snippets,
            commands::config::config_save_keybindings,
            commands::config::config_save_tasks,
            commands::config::config_save_theme,
            commands::config::config_import_theme_file,
            commands::config::config_delete_theme,
            commands::config::config_save_workspace,
            commands::config::config_load_workspace,
            commands::config::config_delete_workspace,
            commands::config::config_open
        ])
        .run(tauri::generate_context!())
        .expect("error while running FerroSSH desktop");
}
