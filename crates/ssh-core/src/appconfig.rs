//! 文件化配置（仿 VS Code）：所有用户配置都存放在配置目录（默认 `~/.ferrossh/`）中，
//! 可手工编辑、可版本管理、可便携携带。
//!
//! 目录结构：
//! - `settings.json`      用户设置（JSONC，带 `$schema`）
//! - `settings.schema.json` 设置 JSON Schema（供 VS Code 等编辑器补全校验）
//! - `sessions.json`      保存的会话（见 `profiles` 模块）
//! - `keybindings.json`   自定义快捷键（JSONC 数组）
//! - `snippets.json`      快捷片段（JSON 数组）
//! - `tasks.json`         连接后自动执行的任务（JSONC）
//! - `themes/*.json`      自定义主题（工作区配色 + 终端配色）
//! - `workspaces/*.json`  保存的工作区（一组标签页）
//! - `state.json`         机器状态（折叠分组、排序、收藏、恢复标签等），由应用自动维护
//!
//! 约束：
//! - 密码 / 私钥口令绝不写入配置目录（只进系统钥匙串，见 `secrets` 模块）；
//! - 写入采用「临时文件 + rename」原子替换；
//! - 单个文件解析失败不会导致启动失败：回退默认值并在 `errors` 中报告。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::config::{config_dir, portable_data_dir};

pub const SETTINGS_FILE: &str = "settings.json";
pub const SCHEMA_FILE: &str = "settings.schema.json";
pub const KEYBINDINGS_FILE: &str = "keybindings.json";
pub const SNIPPETS_FILE: &str = "snippets.json";
pub const TASKS_FILE: &str = "tasks.json";
pub const STATE_FILE: &str = "state.json";
pub const THEMES_DIR: &str = "themes";
pub const WORKSPACES_DIR: &str = "workspaces";

const SETTINGS_HEADER: &str = "// FerroSSH 用户设置（JSONC：支持 //、/* */ 注释与尾逗号）。\n\
// 修改保存后自动生效；通过设置界面修改时会重写本文件（保留未知字段，但注释会丢失）。\n\
// 在 VS Code 中打开本文件可获得补全与校验（$schema 指向同目录的 settings.schema.json）。\n";

const SETTINGS_TEMPLATE: &str = "// FerroSSH 用户设置（JSONC：支持 //、/* */ 注释与尾逗号）。\n\
// 修改保存后自动生效；通过设置界面修改时会重写本文件（保留未知字段，但注释会丢失）。\n\
// 在 VS Code 中打开本文件可获得补全与校验（$schema 指向同目录的 settings.schema.json）。\n\
{\n\
  \"$schema\": \"./settings.schema.json\",\n\
  // 应用主题：dark / light / system（跟随系统）\n\
  \"theme\": \"dark\",\n\
  // 自定义主题 id（themes/*.json 的文件名）；空串表示使用内置主题\n\
  \"customTheme\": \"\",\n\
  // 终端配色：auto（跟随主题）/ midnight / daylight / solarized-dark / solarized-light / dracula / monokai\n\
  \"terminalScheme\": \"auto\",\n\
  // 终端字体大小（8–32）\n\
  \"terminalFontSize\": 14,\n\
  // 双击 SFTP 文件：ask（每次询问另存为）/ dir（直接下载到目录）\n\
  \"downloadMode\": \"ask\",\n\
  // 固定下载目录；空串表示系统下载目录\n\
  \"downloadDir\": \"\",\n\
  // SFTP 是否显示隐藏文件\n\
  \"sftpShowHidden\": false,\n\
  // SFTP 是否启用本地 / 远端双栏\n\
  \"sftpDualPane\": false,\n\
  // 左侧会话栏宽度（180–520）\n\
  \"sidebarWidth\": 280\n\
}\n";

const KEYBINDINGS_TEMPLATE: &str = "// FerroSSH 自定义快捷键（VS Code 风格）。\n\
// 每个元素：{ \"key\": \"ctrl+alt+t\", \"command\": \"sftp.toggle\", \"when\": \"connected\" }\n\
// 默认键位与全部命令可在「设置 → 键盘快捷方式」或命令面板（Ctrl+Shift+P）中查看。\n\
// when 支持：terminal / input / sftp / sidebar / connected，可用 ! 取反、&& 连接。\n\
[\n\
  // 示例（取消注释即可生效）：\n\
  // { \"key\": \"ctrl+alt+t\", \"command\": \"sftp.toggle\" }\n\
]\n";

const SNIPPETS_TEMPLATE: &str = "[\n\
  { \"id\": \"default-disk\", \"name\": \"磁盘使用\", \"command\": \"df -h\", \"enter\": true },\n\
  { \"id\": \"default-mem\", \"name\": \"内存与负载\", \"command\": \"free -m; uptime\", \"enter\": true },\n\
  { \"id\": \"default-ports\", \"name\": \"监听端口\", \"command\": \"ss -tulpn\", \"enter\": true }\n\
]\n";

const TASKS_TEMPLATE: &str = "// 连接后自动执行的任务（可手工编辑；保存后自动生效）。\n\
// 每个任务：{ \"id\": \"...\", \"name\": \"显示名称\", \"profiles\": [\"会话名 / 会话 id / 主机\"], \"commands\": [\"命令1\", \"命令2\"], \"delayMs\": 600 }\n\
// profiles 为空或省略表示对所有会话生效；命令按顺序在登录 Shell 就绪后发送。\n\
{\n\
  \"version\": 1,\n\
  \"tasks\": [\n\
    // 示例：\n\
    // { \"id\": \"tail-app\", \"name\": \"查看应用日志\", \"profiles\": [\"prod-web\"], \"commands\": [\"cd /var/log && tail -f app.log\"], \"delayMs\": 600 }\n\
  ]\n\
}\n";

const SCHEMA_JSON: &str = r##"{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "FerroSSH settings",
  "description": "FerroSSH 用户设置（~/.ferrossh/settings.json）",
  "type": "object",
  "additionalProperties": true,
  "properties": {
    "$schema": { "type": "string" },
    "theme": {
      "type": "string",
      "enum": ["dark", "light", "system"],
      "default": "dark",
      "description": "应用主题模式"
    },
    "customTheme": {
      "type": "string",
      "default": "",
      "description": "自定义主题 id（themes/*.json 的文件名，不含扩展名）；空串表示使用内置主题"
    },
    "terminalScheme": {
      "type": "string",
      "enum": ["auto", "midnight", "daylight", "solarized-dark", "solarized-light", "dracula", "monokai"],
      "default": "auto",
      "description": "终端配色方案；auto 跟随应用主题"
    },
    "terminalFontSize": {
      "type": "integer",
      "minimum": 8,
      "maximum": 32,
      "default": 14,
      "description": "终端字体大小"
    },
    "sidebarWidth": {
      "type": "integer",
      "minimum": 180,
      "maximum": 520,
      "default": 280,
      "description": "左侧会话栏宽度（像素），可拖动侧栏右侧分隔线调整"
    },
    "downloadMode": {
      "type": "string",
      "enum": ["ask", "dir"],
      "default": "ask",
      "description": "双击 SFTP 文件时的下载方式"
    },
    "downloadDir": {
      "type": "string",
      "default": "",
      "description": "固定下载目录；空串表示系统下载目录"
    },
    "sftpShowHidden": {
      "type": "boolean",
      "default": false,
      "description": "SFTP 是否显示隐藏文件"
    },
    "sftpDualPane": {
      "type": "boolean",
      "default": false,
      "description": "SFTP 是否启用本地 / 远端双栏"
    }
  }
}
"##;

const NORD_THEME: &str = r##"{
  "name": "Nord",
  "base": "dark",
  "colors": {
    "bg": "#2e3440",
    "panel": "#3b4252",
    "panel2": "#434c5e",
    "border": "#4c566a",
    "text": "#eceff4",
    "muted": "#a8b3c5",
    "accent": "#88c0d0",
    "accentStrong": "#8fbcbb",
    "danger": "#bf616a",
    "ok": "#a3be8c",
    "warn": "#ebcb8b",
    "terminalBg": "#2e3440"
  },
  "terminal": {
    "background": "#2e3440",
    "foreground": "#d8dee9",
    "cursor": "#d8dee9",
    "selectionBackground": "#434c5e",
    "black": "#3b4252",
    "red": "#bf616a",
    "green": "#a3be8c",
    "yellow": "#ebcb8b",
    "blue": "#81a1c1",
    "magenta": "#b48ead",
    "cyan": "#88c0d0",
    "white": "#e5e9f0",
    "brightBlack": "#4c566a",
    "brightRed": "#bf616a",
    "brightGreen": "#a3be8c",
    "brightYellow": "#ebcb8b",
    "brightBlue": "#81a1c1",
    "brightMagenta": "#b48ead",
    "brightCyan": "#8fbcbb",
    "brightWhite": "#eceff4"
  }
}
"##;

/// 配置快照：启动时一次性返回给前端，热加载时再次读取。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSnapshot {
    pub config_dir: String,
    pub portable: bool,
    pub settings: Value,
    pub state: Value,
    pub snippets: Value,
    pub keybindings: Value,
    pub tasks: Vec<Value>,
    pub themes: Vec<Value>,
    pub workspaces: Vec<Value>,
    /// 解析失败但已回退默认值的文件错误信息（启动不中断）
    pub errors: Vec<String>,
}

/// 去掉 JSONC 中的注释与尾逗号，得到标准 JSON 文本。
pub fn strip_jsonc(input: &str) -> Result<String, String> {
    let chars: Vec<char> = input.trim_start_matches('\u{feff}').chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let mut in_string = false;
    let mut escape = false;

    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            let mut closed = false;
            while i + 1 < chars.len() {
                if chars[i] == '*' && chars[i + 1] == '/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err("块注释未闭合".to_string());
            }
            out.push(' ');
            continue;
        }
        out.push(ch);
        i += 1;
    }
    if in_string {
        return Err("字符串未闭合".to_string());
    }

    // 第二遍：去掉字符串外的尾逗号
    let chars: Vec<char> = out.chars().collect();
    let mut cleaned = String::with_capacity(out.len());
    let mut i = 0usize;
    let mut in_string = false;
    let mut escape = false;
    while i < chars.len() {
        let ch = chars[i];
        if in_string {
            cleaned.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            cleaned.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '}' || chars[j] == ']') {
                i += 1;
                continue;
            }
        }
        cleaned.push(ch);
        i += 1;
    }
    Ok(cleaned)
}

/// 解析 JSONC 文本（允许注释、尾逗号、空文件）。
pub fn parse_jsonc(text: &str) -> Result<Value, String> {
    let cleaned = strip_jsonc(text)?;
    if cleaned.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&cleaned).map_err(|e| format!("JSON 解析失败：{e}"))
}

/// 原子写入：先写同目录临时文件再 rename 替换，避免中途崩溃写坏配置。
fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        crate::config::ensure_private_dir(parent)
            .map_err(|e| format!("创建目录失败 {}：{e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!(
        "{}.tmp",
        path.extension().and_then(|e| e.to_str()).unwrap_or("json")
    ));
    std::fs::write(&tmp, content).map_err(|e| format!("写入失败 {}：{e}", tmp.display()))?;
    crate::config::restrict_private_file(&tmp);
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("保存失败 {}：{e}", path.display())
    })?;
    crate::config::restrict_private_file(path);
    Ok(())
}

fn default_settings_value() -> Value {
    json!({
        "theme": "dark",
        "customTheme": "",
        "terminalScheme": "auto",
        "terminalFontSize": 14,
        "downloadMode": "ask",
        "downloadDir": "",
        "sftpShowHidden": false,
        "sftpDualPane": false
    })
}

/// 生成 `settings.schema.json` 的内容。
pub fn schema_json() -> &'static str {
    SCHEMA_JSON
}

/// 确保配置目录与默认文件存在（只补缺失的文件，不覆盖已有文件）。
pub fn ensure_defaults_in(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败 {}：{e}", dir.display()))?;
    std::fs::create_dir_all(dir.join(THEMES_DIR)).map_err(|e| format!("创建主题目录失败：{e}"))?;

    let defaults: [(&str, &str); 5] = [
        (SETTINGS_FILE, SETTINGS_TEMPLATE),
        (SCHEMA_FILE, SCHEMA_JSON),
        (KEYBINDINGS_FILE, KEYBINDINGS_TEMPLATE),
        (SNIPPETS_FILE, SNIPPETS_TEMPLATE),
        (TASKS_FILE, TASKS_TEMPLATE),
    ];
    for (name, content) in defaults {
        let path = dir.join(name);
        if !path.exists() {
            write_atomic(&path, content)?;
        }
    }
    // 主题目录为空时放入一份示例主题（Nord），已有自定义主题时不再补写
    let themes_dir = dir.join(THEMES_DIR);
    let has_theme = std::fs::read_dir(&themes_dir)
        .map(|read| {
            read.flatten()
                .any(|entry| entry.path().extension().and_then(|e| e.to_str()) == Some("json"))
        })
        .unwrap_or(false);
    if !has_theme {
        write_atomic(&themes_dir.join("nord.json"), NORD_THEME)?;
    }
    Ok(())
}

/// 读取配置目录下的所有文件，生成快照（单个文件损坏时回退默认值并记录错误）。
pub fn load_snapshot_in(dir: &Path) -> Result<ConfigSnapshot, String> {
    ensure_defaults_in(dir)?;
    let mut errors = Vec::new();

    let settings = match read_text(&dir.join(SETTINGS_FILE)) {
        Ok(Some(text)) => match parse_jsonc(&text) {
            Ok(Value::Object(map)) => Value::Object(map),
            Ok(_) => {
                errors.push(format!("{SETTINGS_FILE} 顶层必须是对象，已使用默认设置"));
                default_settings_value()
            }
            Err(e) => {
                errors.push(format!("{SETTINGS_FILE} {e}，已使用默认设置"));
                default_settings_value()
            }
        },
        Ok(None) => default_settings_value(),
        Err(e) => {
            errors.push(format!("{SETTINGS_FILE} 读取失败：{e}"));
            default_settings_value()
        }
    };

    let state = match read_json_file(dir, STATE_FILE) {
        Ok(Some(Value::Object(map))) => Value::Object(map),
        Ok(Some(_)) => {
            errors.push(format!("{STATE_FILE} 顶层必须是对象，已忽略"));
            json!({ "version": 1 })
        }
        Ok(None) => json!({ "version": 1 }),
        Err(e) => {
            errors.push(format!("{STATE_FILE} {e}，已忽略"));
            json!({ "version": 1 })
        }
    };

    let snippets = match read_json_file(dir, SNIPPETS_FILE) {
        Ok(Some(v @ Value::Array(_))) => v,
        Ok(Some(_)) => {
            errors.push(format!("{SNIPPETS_FILE} 顶层必须是数组，已忽略"));
            json!([])
        }
        Ok(None) => json!([]),
        Err(e) => {
            errors.push(format!("{SNIPPETS_FILE} {e}，已忽略"));
            json!([])
        }
    };

    let keybindings = match read_json_file(dir, KEYBINDINGS_FILE) {
        Ok(Some(v @ Value::Array(_))) => v,
        Ok(Some(_)) => {
            errors.push(format!("{KEYBINDINGS_FILE} 顶层必须是数组，已忽略"));
            json!([])
        }
        Ok(None) => json!([]),
        Err(e) => {
            errors.push(format!("{KEYBINDINGS_FILE} {e}，已忽略"));
            json!([])
        }
    };

    let tasks = match read_json_file(dir, TASKS_FILE) {
        Ok(Some(Value::Object(map))) => map
            .get("tasks")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        Ok(Some(Value::Array(items))) => items,
        Ok(Some(_)) => {
            errors.push(format!("{TASKS_FILE} 格式无效（应为对象或数组），已忽略"));
            Vec::new()
        }
        Ok(None) => Vec::new(),
        Err(e) => {
            errors.push(format!("{TASKS_FILE} {e}，已忽略"));
            Vec::new()
        }
    };

    let portable = std::env::var_os("FERROSSH_HOME").is_none() && portable_data_dir().is_some();

    Ok(ConfigSnapshot {
        config_dir: dir.to_string_lossy().to_string(),
        portable,
        settings,
        state,
        snippets,
        keybindings,
        tasks,
        themes: list_themes_in(dir),
        workspaces: list_workspaces_in(dir),
        errors,
    })
}

fn read_text(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn read_json_file(dir: &Path, name: &str) -> Result<Option<Value>, String> {
    match read_text(&dir.join(name))? {
        None => Ok(None),
        Some(text) => {
            let value = parse_jsonc(&text)?;
            if value.is_null() {
                Ok(None)
            } else {
                Ok(Some(value))
            }
        }
    }
}

/// 启动加载：首次运行（settings.json 尚不存在）且带旧版 localStorage 数据时自动迁移。
pub fn load_or_migrate(legacy: Option<&Value>) -> Result<ConfigSnapshot, String> {
    let dir = config_dir();
    let fresh = !dir.join(SETTINGS_FILE).exists();
    ensure_defaults_in(&dir)?;
    if fresh {
        if let Some(legacy) = legacy {
            migrate_legacy_in(&dir, legacy)?;
        }
    }
    load_snapshot_in(&dir)
}

fn migrate_legacy_in(dir: &Path, legacy: &Value) -> Result<(), String> {
    if let Some(obj) = legacy.get("settings").and_then(Value::as_object) {
        let mut merged = default_settings_value();
        if let Some(map) = merged.as_object_mut() {
            for (key, value) in obj {
                map.insert(key.clone(), value.clone());
            }
        }
        save_settings_in(dir, &merged)?;
    }
    if let Some(snippets) = legacy.get("snippets").filter(|v| v.is_array()) {
        save_snippets_in(dir, snippets)?;
    }
    let mut state = Map::new();
    state.insert("version".to_string(), json!(1));
    for key in [
        "tabs",
        "profileOrder",
        "collapsedGroups",
        "sftpFavorites",
        "recentCommands",
    ] {
        if let Some(value) = legacy.get(key) {
            if !value.is_null() {
                state.insert(key.to_string(), value.clone());
            }
        }
    }
    if let Some(follow) = legacy.get("sftpFollow").and_then(Value::as_bool) {
        state.insert("sftpFollow".to_string(), json!(follow));
    }
    if state.len() > 1 {
        save_state_in(dir, &Value::Object(state))?;
    }
    Ok(())
}

/// 保存用户设置：与已有文件合并（保留未知字段），重写为带注释头的 JSONC。
pub fn save_settings_in(dir: &Path, settings: &Value) -> Result<(), String> {
    let obj = settings
        .as_object()
        .ok_or_else(|| "设置必须是 JSON 对象".to_string())?;
    let mut merged: Map<String, Value> = match read_text(&dir.join(SETTINGS_FILE)) {
        Ok(Some(text)) => match parse_jsonc(&text) {
            Ok(Value::Object(existing)) => existing,
            _ => Map::new(),
        },
        _ => Map::new(),
    };
    for (key, value) in obj {
        if key == "$schema" {
            continue;
        }
        merged.insert(key.clone(), value.clone());
    }
    let mut ordered = Map::new();
    ordered.insert("$schema".to_string(), json!(format!("./{SCHEMA_FILE}")));
    let mut keys: Vec<&String> = merged.keys().collect();
    keys.sort();
    for key in keys {
        if let Some(value) = merged.get(key) {
            ordered.insert(key.clone(), value.clone());
        }
    }
    let body = serde_json::to_string_pretty(&Value::Object(ordered))
        .map_err(|e| format!("序列化设置失败：{e}"))?;
    write_atomic(
        &dir.join(SETTINGS_FILE),
        &format!("{SETTINGS_HEADER}{body}\n"),
    )
}

pub fn save_state_in(dir: &Path, state: &Value) -> Result<(), String> {
    if !state.is_object() {
        return Err("state 必须是 JSON 对象".to_string());
    }
    write_pretty(&dir.join(STATE_FILE), state)
}

pub fn save_snippets_in(dir: &Path, snippets: &Value) -> Result<(), String> {
    if !snippets.is_array() {
        return Err("snippets 必须是 JSON 数组".to_string());
    }
    write_pretty(&dir.join(SNIPPETS_FILE), snippets)
}

pub fn save_keybindings_in(dir: &Path, bindings: &Value) -> Result<(), String> {
    let items = bindings
        .as_array()
        .ok_or_else(|| "keybindings 必须是 JSON 数组".to_string())?;
    for item in items {
        let Some(obj) = item.as_object() else {
            return Err("keybindings 的每一项必须是对象".to_string());
        };
        let key = obj.get("key").and_then(Value::as_str).unwrap_or("").trim();
        let command = obj
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if key.is_empty() || command.is_empty() {
            return Err("keybindings 每一项都需要非空的 key 与 command".to_string());
        }
    }
    write_pretty(&dir.join(KEYBINDINGS_FILE), bindings)
}

pub fn save_tasks_in(dir: &Path, tasks: &Value) -> Result<(), String> {
    let items = tasks
        .as_array()
        .ok_or_else(|| "tasks 必须是 JSON 数组".to_string())?;
    let doc = json!({ "version": 1, "tasks": items });
    write_pretty(&dir.join(TASKS_FILE), &doc)
}

fn write_pretty(path: &Path, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败：{e}"))?;
    write_atomic(path, &format!("{text}\n"))
}

// ---------- 主题 ----------

/// 把主题名转换成安全的文件名 id（只保留字母数字、中文、`-`、`_`）。
fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in name.trim().chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch.to_ascii_lowercase());
            last_dash = ch == '-';
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "theme".to_string()
    } else {
        trimmed
    }
}

fn validate_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|ch| ch.is_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err(format!("非法的主题 id：{id}"));
    }
    Ok(())
}

/// 读取 `themes/*.json`，返回带 `id` 的主题列表（损坏的文件带 `error` 字段，不影响其他主题）。
pub fn list_themes_in(dir: &Path) -> Vec<Value> {
    let themes_dir = dir.join(THEMES_DIR);
    let Ok(read) = std::fs::read_dir(&themes_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(String, PathBuf)> = read
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                return None;
            }
            let stem = path.file_stem()?.to_string_lossy().to_string();
            Some((stem, path))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));

    files
        .into_iter()
        .map(
            |(id, path)| match std::fs::read_to_string(&path).map_err(|e| e.to_string()) {
                Ok(text) => match parse_jsonc(&text) {
                    Ok(Value::Object(map)) => {
                        let mut out = Map::new();
                        out.insert("id".to_string(), json!(id));
                        for (key, value) in map {
                            out.insert(key, value);
                        }
                        Value::Object(out)
                    }
                    Ok(_) => json!({ "id": id, "name": id, "error": "主题文件顶层必须是对象" }),
                    Err(e) => json!({ "id": id, "name": id, "error": e }),
                },
                Err(e) => json!({ "id": id, "name": id, "error": format!("读取失败：{e}") }),
            },
        )
        .collect()
}

/// 导入主题（来自 JSON 值）：校验结构后写入 `themes/<id>.json`，返回带 `id` 的主题。
pub fn import_theme_value_in(dir: &Path, theme: &Value) -> Result<Value, String> {
    let obj = theme
        .as_object()
        .ok_or_else(|| "主题必须是 JSON 对象".to_string())?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("custom-theme")
        .to_string();
    let base = match obj.get("base").and_then(Value::as_str) {
        None | Some("dark") => "dark",
        Some("light") => "light",
        Some(other) => return Err(format!("base 只能是 dark 或 light，当前为 {other}")),
    };
    let colors = match obj.get("colors") {
        None => Map::new(),
        Some(Value::Object(map)) => {
            for (key, value) in map {
                if !value.is_string() {
                    return Err(format!("colors.{key} 必须是颜色字符串"));
                }
            }
            map.clone()
        }
        Some(_) => return Err("colors 必须是对象".to_string()),
    };
    let terminal = match obj.get("terminal") {
        None => Map::new(),
        Some(Value::Object(map)) => {
            for (key, value) in map {
                if !value.is_string() {
                    return Err(format!("terminal.{key} 必须是颜色字符串"));
                }
            }
            map.clone()
        }
        Some(_) => return Err("terminal 必须是对象".to_string()),
    };

    let themes_dir = dir.join(THEMES_DIR);
    std::fs::create_dir_all(&themes_dir).map_err(|e| format!("创建主题目录失败：{e}"))?;
    let slug = slugify(&name);
    let mut id = slug.clone();
    let mut counter = 2;
    loop {
        let candidate = themes_dir.join(format!("{id}.json"));
        if !candidate.exists() {
            break;
        }
        // 同名主题重复导入时覆盖原文件；不同名冲突时追加序号
        let existing_name = std::fs::read_to_string(&candidate)
            .ok()
            .and_then(|text| parse_jsonc(&text).ok())
            .and_then(|value| {
                value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            });
        if existing_name.as_deref() == Some(name.as_str()) {
            break;
        }
        id = format!("{slug}-{counter}");
        counter += 1;
    }

    let stored = json!({
        "name": name,
        "base": base,
        "colors": Value::Object(colors),
        "terminal": Value::Object(terminal),
    });
    write_pretty(&themes_dir.join(format!("{id}.json")), &stored)?;

    let mut out = Map::new();
    out.insert("id".to_string(), json!(id));
    out.insert("name".to_string(), json!(name));
    out.insert("base".to_string(), json!(base));
    out.insert("colors".to_string(), stored["colors"].clone());
    out.insert("terminal".to_string(), stored["terminal"].clone());
    Ok(Value::Object(out))
}

/// 从文件导入主题（读取 JSON/JSONC 文件并复制到 themes 目录）。
pub fn import_theme_file_in(dir: &Path, path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("读取主题文件失败 {}：{e}", path.display()))?;
    let value = parse_jsonc(&text)?;
    import_theme_value_in(dir, &value)
}

/// 删除自定义主题文件。
pub fn delete_theme_in(dir: &Path, id: &str) -> Result<(), String> {
    validate_id(id)?;
    let path = dir.join(THEMES_DIR).join(format!("{id}.json"));
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err("主题不存在".to_string()),
        Err(e) => Err(format!("删除主题失败：{e}")),
    }
}

// ---------- 工作区 ----------

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn sanitize_workspace_file(name: &str) -> String {
    let mut out = String::new();
    let mut last_sep = false;
    for ch in name.trim().chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
            last_sep = false;
        } else if !last_sep && !out.is_empty() {
            out.push('_');
            last_sep = true;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    let base = if trimmed.is_empty() {
        "workspace".to_string()
    } else {
        trimmed
    };
    format!("{base}.json")
}

fn validate_workspace_file(file: &str) -> Result<(), String> {
    if file.is_empty()
        || !file.ends_with(".json")
        || file.contains('/')
        || file.contains('\\')
        || file.contains("..")
    {
        return Err(format!("非法的工作区文件名：{file}"));
    }
    Ok(())
}

fn workspace_summary(file: &str, doc: &Value) -> Value {
    let name = doc
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(file.trim_end_matches(".json"));
    let tab_count = doc
        .get("tabs")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let updated_at = doc.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    json!({
        "file": file,
        "name": name,
        "tabCount": tab_count,
        "updatedAt": updated_at,
    })
}

/// 列出保存的工作区摘要（按更新时间倒序）。
pub fn list_workspaces_in(dir: &Path) -> Vec<Value> {
    let ws_dir = dir.join(WORKSPACES_DIR);
    let Ok(read) = std::fs::read_dir(&ws_dir) else {
        return Vec::new();
    };
    let mut items: Vec<(u64, String, Value)> = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(file) = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(doc) = parse_jsonc(&text) else {
            continue;
        };
        if !doc.is_object() {
            continue;
        }
        let summary = workspace_summary(&file, &doc);
        let updated = summary
            .get("updatedAt")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        items.push((updated, file, summary));
    }
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    items.into_iter().map(|(_, _, summary)| summary).collect()
}

/// 保存工作区：`file` 为空时按名称生成文件名；`tabs` 为保存的标签数组。
pub fn save_workspace_in(
    dir: &Path,
    name: &str,
    tabs: &Value,
    file: Option<&str>,
) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("工作区名称不能为空".to_string());
    }
    let tabs_arr = tabs
        .as_array()
        .ok_or_else(|| "tabs 必须是 JSON 数组".to_string())?;
    let ws_dir = dir.join(WORKSPACES_DIR);
    std::fs::create_dir_all(&ws_dir).map_err(|e| format!("创建工作区目录失败：{e}"))?;

    let target_file = match file.map(str::trim).filter(|f| !f.is_empty()) {
        Some(existing) => {
            validate_workspace_file(existing)?;
            existing.to_string()
        }
        None => {
            let base = sanitize_workspace_file(name);
            let mut candidate = base.clone();
            let mut counter = 2;
            loop {
                let path = ws_dir.join(&candidate);
                if !path.exists() {
                    break;
                }
                let existing_name = std::fs::read_to_string(&path)
                    .ok()
                    .and_then(|text| parse_jsonc(&text).ok())
                    .and_then(|doc| doc.get("name").and_then(Value::as_str).map(str::to_string));
                if existing_name.as_deref() == Some(name) {
                    break;
                }
                candidate = format!("{}-{counter}.json", base.trim_end_matches(".json"));
                counter += 1;
            }
            candidate
        }
    };

    let updated_at = now_secs();
    let doc = json!({
        "name": name,
        "updatedAt": updated_at,
        "tabs": tabs_arr,
    });
    write_pretty(&ws_dir.join(&target_file), &doc)?;
    Ok(workspace_summary(&target_file, &doc))
}

/// 读取一个工作区文件（返回 `{ name, updatedAt, tabs, file }`）。
pub fn load_workspace_in(dir: &Path, file: &str) -> Result<Value, String> {
    let file = file.trim();
    validate_workspace_file(file)?;
    let path = dir.join(WORKSPACES_DIR).join(file);
    let text = std::fs::read_to_string(&path)
        .map_err(|e| format!("读取工作区失败 {}：{e}", path.display()))?;
    let mut doc = parse_jsonc(&text)?;
    let Some(obj) = doc.as_object_mut() else {
        return Err("工作区文件顶层必须是对象".to_string());
    };
    obj.insert("file".to_string(), json!(file));
    Ok(doc)
}

/// 删除工作区文件。
pub fn delete_workspace_in(dir: &Path, file: &str) -> Result<(), String> {
    let file = file.trim();
    validate_workspace_file(file)?;
    let path = dir.join(WORKSPACES_DIR).join(file);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err("工作区不存在".to_string()),
        Err(e) => Err(format!("删除工作区失败：{e}")),
    }
}

// ---------- 配置目录监视（供 Tauri 层轮询文件变化） ----------

/// 计算配置目录下受监视文件的签名（相对路径 -> (修改时间纳秒, 长度)），用于检测外部修改。
pub fn config_signature(dir: &Path) -> BTreeMap<String, (u128, u64)> {
    let mut map = BTreeMap::new();
    let mut add = |key: String, path: PathBuf| {
        if let Ok(meta) = std::fs::metadata(&path) {
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            map.insert(key, (mtime, meta.len()));
        }
    };
    for name in [
        SETTINGS_FILE,
        KEYBINDINGS_FILE,
        SNIPPETS_FILE,
        TASKS_FILE,
        STATE_FILE,
    ] {
        add(name.to_string(), dir.join(name));
    }
    for sub in [THEMES_DIR, WORKSPACES_DIR] {
        if let Ok(read) = std::fs::read_dir(dir.join(sub)) {
            for entry in read.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    add(format!("{sub}/{name}"), path);
                }
            }
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("FerroSSH-appconfig-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn strip_jsonc_handles_comments_and_trailing_commas() {
        let input = r#"{
            // 行注释
            "url": "http://example.com/a//b", /* 块注释 */
            "escaped": "quote \" // not comment",
            "list": [1, 2, 3,],
        }"#;
        let value = parse_jsonc(input).expect("parse jsonc");
        assert_eq!(value["url"], "http://example.com/a//b");
        assert_eq!(value["escaped"], "quote \" // not comment");
        assert_eq!(value["list"], json!([1, 2, 3]));
    }

    #[test]
    fn strip_jsonc_rejects_unclosed_block_comment() {
        assert!(parse_jsonc("{ /* oops }").is_err());
    }

    #[test]
    fn ensure_defaults_creates_all_files() {
        let dir = temp_dir("defaults");
        ensure_defaults_in(&dir).unwrap();
        for name in [
            SETTINGS_FILE,
            SCHEMA_FILE,
            KEYBINDINGS_FILE,
            SNIPPETS_FILE,
            TASKS_FILE,
            "themes/nord.json",
        ] {
            assert!(dir.join(name).exists(), "missing {name}");
        }
        let snapshot = load_snapshot_in(&dir).unwrap();
        assert_eq!(snapshot.settings["theme"], "dark");
        assert_eq!(snapshot.settings["terminalFontSize"], 14);
        assert_eq!(snapshot.settings["sidebarWidth"], 280);
        assert!(snapshot.errors.is_empty(), "errors: {:?}", snapshot.errors);
        assert_eq!(snapshot.themes.len(), 1);
        assert_eq!(snapshot.themes[0]["id"], "nord");
    }

    #[test]
    fn schema_json_is_valid_and_documents_sidebar_width() {
        let schema: Value = serde_json::from_str(schema_json()).expect("schema must be valid JSON");
        assert_eq!(schema["properties"]["sidebarWidth"]["default"], 280);
        assert_eq!(schema["properties"]["sidebarWidth"]["minimum"], 180);
        assert_eq!(schema["properties"]["sidebarWidth"]["maximum"], 520);
        assert!(SETTINGS_TEMPLATE.contains("\"sidebarWidth\""));
    }

    #[test]
    fn save_settings_preserves_unknown_keys() {
        let dir = temp_dir("settings");
        ensure_defaults_in(&dir).unwrap();
        // 用户手工加入未知字段
        let path = dir.join(SETTINGS_FILE);
        let text = std::fs::read_to_string(&path).unwrap();
        let patched = text.replace(
            "\"theme\": \"dark\"",
            "\"theme\": \"dark\",\n  \"futureOption\": 42",
        );
        std::fs::write(&path, patched).unwrap();

        save_settings_in(&dir, &json!({ "theme": "light", "terminalFontSize": 16 })).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let value = parse_jsonc(&text).unwrap();
        assert_eq!(value["theme"], "light");
        assert_eq!(value["terminalFontSize"], 16);
        assert_eq!(value["futureOption"], 42);
        assert_eq!(value["$schema"], "./settings.schema.json");
        assert!(text.starts_with("// FerroSSH"));
    }

    #[test]
    fn corrupt_settings_falls_back_without_failing() {
        let dir = temp_dir("corrupt");
        ensure_defaults_in(&dir).unwrap();
        std::fs::write(dir.join(SETTINGS_FILE), "{ broken json").unwrap();
        let snapshot = load_snapshot_in(&dir).unwrap();
        assert_eq!(snapshot.settings["theme"], "dark");
        assert_eq!(snapshot.errors.len(), 1);
        assert!(snapshot.errors[0].contains("settings.json"));
    }

    #[test]
    fn legacy_migration_writes_settings_snippets_and_state() {
        let dir = temp_dir("migrate");
        let legacy = json!({
            "settings": { "theme": "light", "sftpDualPane": true, "unknown": "kept" },
            "snippets": [{ "id": "a", "name": "A", "command": "ls", "enter": true }],
            "tabs": [{ "id": "pending-1", "title": "t", "restore": { "host": "h", "user": "u" } }],
            "profileOrder": ["p1", "p2"],
            "collapsedGroups": ["prod"],
            "sftpFavorites": ["/var"],
            "sftpFollow": false
        });
        // 模拟首次启动：settings.json 尚不存在
        std::fs::create_dir_all(&dir).unwrap();
        ensure_defaults_in(&dir).unwrap();
        migrate_legacy_in(&dir, &legacy).unwrap();
        let snapshot = load_snapshot_in(&dir).unwrap();
        assert_eq!(snapshot.settings["theme"], "light");
        assert_eq!(snapshot.settings["sftpDualPane"], true);
        assert_eq!(snapshot.settings["unknown"], "kept");
        assert_eq!(snapshot.snippets[0]["id"], "a");
        assert_eq!(snapshot.state["profileOrder"], json!(["p1", "p2"]));
        assert_eq!(snapshot.state["sftpFollow"], false);
        assert_eq!(snapshot.state["tabs"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn keybindings_validation_and_save() {
        let dir = temp_dir("keys");
        ensure_defaults_in(&dir).unwrap();
        assert!(save_keybindings_in(&dir, &json!([{ "key": "ctrl+k" }])).is_err());
        save_keybindings_in(
            &dir,
            &json!([{ "key": "ctrl+alt+t", "command": "sftp.toggle", "when": "connected" }]),
        )
        .unwrap();
        let snapshot = load_snapshot_in(&dir).unwrap();
        assert_eq!(snapshot.keybindings[0]["command"], "sftp.toggle");
    }

    #[test]
    fn tasks_save_and_load() {
        let dir = temp_dir("tasks");
        ensure_defaults_in(&dir).unwrap();
        save_tasks_in(
            &dir,
            &json!([{ "id": "t1", "name": "日志", "commands": ["tail -f app.log"] }]),
        )
        .unwrap();
        let snapshot = load_snapshot_in(&dir).unwrap();
        assert_eq!(snapshot.tasks.len(), 1);
        assert_eq!(snapshot.tasks[0]["id"], "t1");
    }

    #[test]
    fn theme_import_deduplicates_and_deletes() {
        let dir = temp_dir("themes");
        ensure_defaults_in(&dir).unwrap();
        let theme = json!({
            "name": "Ocean Blue",
            "base": "dark",
            "colors": { "bg": "#001122" },
            "terminal": { "background": "#001122" }
        });
        let first = import_theme_value_in(&dir, &theme).unwrap();
        assert_eq!(first["id"], "ocean-blue");
        // 同名重复导入覆盖同一个文件
        let second = import_theme_value_in(&dir, &theme).unwrap();
        assert_eq!(second["id"], "ocean-blue");
        // 不同名但 slug 冲突时追加序号
        let other = json!({ "name": "Ocean/Blue", "base": "light" });
        let third = import_theme_value_in(&dir, &other).unwrap();
        assert_eq!(third["id"], "ocean-blue-2");
        assert_eq!(list_themes_in(&dir).len(), 3); // nord + 2

        assert!(import_theme_value_in(&dir, &json!({ "name": "x", "base": "neon" })).is_err());
        delete_theme_in(&dir, "ocean-blue-2").unwrap();
        assert!(delete_theme_in(&dir, "ocean-blue-2").is_err());
        assert!(delete_theme_in(&dir, "../settings").is_err());
    }

    #[test]
    fn workspace_roundtrip() {
        let dir = temp_dir("workspaces");
        ensure_defaults_in(&dir).unwrap();
        let tabs = json!([
            { "id": "a", "title": "prod", "restore": { "host": "10.0.0.1", "user": "root" } }
        ]);
        let saved = save_workspace_in(&dir, "生产 巡检", &tabs, None).unwrap();
        let file = saved["file"].as_str().unwrap().to_string();
        assert_eq!(file, "生产_巡检.json");
        assert_eq!(saved["tabCount"], 1);

        let list = list_workspaces_in(&dir);
        assert_eq!(list.len(), 1);
        let loaded = load_workspace_in(&dir, &file).unwrap();
        assert_eq!(loaded["name"], "生产 巡检");
        assert_eq!(loaded["tabs"].as_array().unwrap().len(), 1);

        // 同名覆盖同一文件，不同名追加序号
        let again = save_workspace_in(&dir, "生产 巡检", &tabs, None).unwrap();
        assert_eq!(again["file"], file);
        let another = save_workspace_in(&dir, "生产/巡检", &tabs, None).unwrap();
        assert_eq!(another["file"], "生产_巡检-2.json");

        delete_workspace_in(&dir, &file).unwrap();
        assert!(load_workspace_in(&dir, &file).is_err());
        assert!(load_workspace_in(&dir, "../settings.json").is_err());
    }

    #[test]
    fn signature_changes_when_file_written() {
        let dir = temp_dir("sig");
        ensure_defaults_in(&dir).unwrap();
        let before = config_signature(&dir);
        std::thread::sleep(std::time::Duration::from_millis(20));
        save_settings_in(&dir, &json!({ "theme": "light" })).unwrap();
        let after = config_signature(&dir);
        assert_ne!(before.get(SETTINGS_FILE), after.get(SETTINGS_FILE));
    }
}
