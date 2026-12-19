//! 启动参数（命令行 / URL scheme）解析与一次性取走。

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::state::AppState;

/// 命令行 / URL scheme 传入的连接目标。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTarget {
    user: Option<String>,
    host: String,
    port: u16,
}

/// 解析命令行 / URL 参数中的连接目标：`[user@]host[:port]` 或 `ssh://user@host:port`。
pub(crate) fn parse_open_target(args: &[String]) -> Option<OpenTarget> {
    let mut index = 1usize;
    while index < args.len() {
        let arg = args[index].trim();
        index += 1;
        if arg == "--workspace" {
            // 跳过 --workspace 的取值，避免把工作区名当成主机
            index += 1;
            continue;
        }
        if arg.starts_with("--workspace=") {
            continue;
        }
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let candidate = match arg.strip_prefix("ssh://") {
            Some(rest) => rest.trim_end_matches('/'),
            None => {
                // 跳过可执行文件路径等明显不是主机的参数
                if arg.contains('\\') || arg.contains('/') || arg.ends_with(".exe") {
                    continue;
                }
                arg
            }
        };
        if candidate.is_empty() {
            continue;
        }
        let (user_host, port) = split_host_port(candidate);
        let (user, host) = split_user_host(user_host);
        if host.is_empty() || host.contains(char::is_whitespace) {
            continue;
        }
        return Some(OpenTarget { user, host, port });
    }
    None
}

fn split_host_port(value: &str) -> (&str, u16) {
    if let Some((host, port)) = value.rsplit_once(':') {
        if !host.contains(':') {
            if let Ok(port) = port.parse::<u16>() {
                return (host, port);
            }
        }
    }
    (value, 22)
}

fn split_user_host(value: &str) -> (Option<String>, String) {
    match value.rsplit_once('@') {
        Some((user, host)) if !user.is_empty() => (Some(user.to_string()), host.to_string()),
        _ => (None, value.to_string()),
    }
}

/// 取走首次启动命令行里带的连接目标（前端挂载后调用一次）。
#[tauri::command]
pub fn take_launch_target(state: State<'_, AppState>) -> Option<OpenTarget> {
    state
        .pending_open
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
}

/// 解析 `--workspace <名称>` / `--workspace=<名称>` 启动参数。
pub(crate) fn parse_workspace_arg(args: &[String]) -> Option<String> {
    let mut iter = args.iter().skip(1);
    while let Some(raw) = iter.next() {
        let arg = raw.trim();
        if arg == "--workspace" {
            return iter
                .next()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty());
        }
        if let Some(rest) = arg.strip_prefix("--workspace=") {
            let rest = rest.trim();
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }
    }
    None
}

/// 取走首次启动命令行里带的工作区名称（前端挂载后调用一次）。
#[tauri::command]
pub fn take_launch_workspace(state: State<'_, AppState>) -> Option<String> {
    state
        .pending_workspace
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
}
