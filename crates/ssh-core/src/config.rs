//! 轻量 `~/.ssh/config` 解析器。
//!
//! 目标不是 100% 复刻 OpenSSH 的 `readconf.c`，而是覆盖日常 90% 的写法：
//! `Host` 多别名、通配符、`HostName` / `User` / `Port` / `IdentityFile` / `ProxyJump`，
//! 以及 `Key Value` 和 `Key=Value` 两种书写形式。
//! 语义遵循 OpenSSH：**同一个参数以最先出现的值为准**。

use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HostBlock {
    pub patterns: Vec<String>,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_files: Vec<PathBuf>,
    pub proxy_jump: Option<String>,
}

/// 解析后的配置：按文件顺序保存的 Host 块列表。
#[derive(Debug, Clone, Default)]
pub struct SshConfig {
    pub blocks: Vec<HostBlock>,
}

/// 某个别名解析后的最终连接参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedHost {
    pub alias: String,
    pub hostname: String,
    pub user: Option<String>,
    pub port: u16,
    pub identity_files: Vec<PathBuf>,
    pub proxy_jump: Option<String>,
}

impl SshConfig {
    /// 读取默认位置的 `~/.ssh/config`；文件不存在时返回空配置而不是报错。
    pub fn load_default() -> std::io::Result<Self> {
        let path = default_config_path();
        match std::fs::read_to_string(&path) {
            Ok(text) => Ok(Self::parse(&text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e),
        }
    }

    pub fn load(path: &Path) -> std::io::Result<Self> {
        Ok(Self::parse(&std::fs::read_to_string(path)?))
    }

    pub fn parse(text: &str) -> Self {
        let mut blocks: Vec<HostBlock> = Vec::new();

        for raw_line in text.lines() {
            let line = strip_comment(raw_line).trim();
            if line.is_empty() {
                continue;
            }

            // 兼容 `HostName=1.2.3.4` 与 `HostName 1.2.3.4` 两种写法
            let normalized = line.replacen('=', " ", 1);
            let mut parts = normalized.split_whitespace();
            let Some(keyword) = parts.next() else {
                continue;
            };
            let value = parts.collect::<Vec<_>>().join(" ");
            let keyword = keyword.to_ascii_lowercase();

            if keyword == "host" {
                let patterns: Vec<String> = value
                    .split_whitespace()
                    .map(|p| p.trim_matches('"').to_string())
                    .filter(|p| !p.is_empty())
                    .collect();
                if !patterns.is_empty() {
                    blocks.push(HostBlock {
                        patterns,
                        ..Default::default()
                    });
                }
                continue;
            }

            let Some(block) = blocks.last_mut() else {
                // 出现在任何 Host 块之前的全局参数（如 ServerAliveInterval），当前版本忽略
                continue;
            };

            let value = value.trim_matches('"');
            match keyword.as_str() {
                "hostname" if block.hostname.is_none() => {
                    block.hostname = Some(value.to_string());
                }
                "user" if block.user.is_none() => {
                    block.user = Some(value.to_string());
                }
                "port" if block.port.is_none() => {
                    if let Ok(port) = value.parse::<u16>() {
                        block.port = Some(port);
                    }
                }
                "identityfile" => {
                    block.identity_files.push(expand_tilde(value));
                }
                "proxyjump" if block.proxy_jump.is_none() => {
                    block.proxy_jump = if value.eq_ignore_ascii_case("none") {
                        None
                    } else {
                        Some(value.to_string())
                    };
                }
                _ => {}
            }
        }

        Self { blocks }
    }

    /// 把用户输入的别名解析成真实连接参数。
    ///
    /// 未命中任何 Host 块时，把 alias 本身当作主机名，端口 22，user 留空由调用方决定。
    pub fn resolve(&self, alias: &str) -> ResolvedHost {
        let mut resolved = ResolvedHost {
            alias: alias.to_string(),
            hostname: alias.to_string(),
            user: None,
            port: 22,
            identity_files: Vec::new(),
            proxy_jump: None,
        };

        for block in &self.blocks {
            if !block_matches(block, alias) {
                continue;
            }
            // OpenSSH 语义：每个参数以最先出现的值为准
            if resolved.hostname == alias {
                if let Some(hostname) = &block.hostname {
                    resolved.hostname = hostname.clone();
                }
            }
            if resolved.user.is_none() {
                resolved.user = block.user.clone();
            }
            if resolved.port == 22 {
                if let Some(port) = block.port {
                    resolved.port = port;
                }
            }
            resolved
                .identity_files
                .extend(block.identity_files.iter().cloned());
            if resolved.proxy_jump.is_none() {
                resolved.proxy_jump = block.proxy_jump.clone();
            }
        }

        resolved
    }

    /// 列出所有可当作别名使用的具体主机（跳过通配符和 `!` 否定模式）。
    pub fn host_aliases(&self) -> Vec<String> {
        let mut aliases = Vec::new();
        for block in &self.blocks {
            for pattern in &block.patterns {
                if pattern.contains('*') || pattern.contains('?') || pattern.starts_with('!') {
                    continue;
                }
                if !aliases.contains(pattern) {
                    aliases.push(pattern.clone());
                }
            }
        }
        aliases
    }
}

/// 默认配置文件路径：Unix 用 `$HOME/.ssh/config`，Windows 用 `%USERPROFILE%\.ssh\config`。
pub fn default_config_path() -> PathBuf {
    home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".ssh")
        .join("config")
}

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// 便携模式数据目录：可执行文件同目录下存在 `ferrossh-data` 文件夹时启用。
pub fn portable_data_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.join("ferrossh-data");
    if dir.is_dir() {
        Some(dir)
    } else {
        None
    }
}

/// FerroSSH 配置目录：配置文件（settings.json 等）、`sessions.json`、`known_hosts` 均位于此目录。
///
/// 解析顺序：
/// 1. 环境变量 `FERROSSH_HOME`（非空时优先）；
/// 2. 便携模式：可执行文件同目录存在 `ferrossh-data` 目录；
/// 3. 默认：`~/.ferrossh`（Windows 为 `%USERPROFILE%\.ferrossh`）。
pub fn config_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("FERROSSH_HOME") {
        if !custom.is_empty() {
            return PathBuf::from(custom);
        }
    }
    if let Some(dir) = portable_data_dir() {
        return dir;
    }
    home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".ferrossh")
}

/// 创建配置目录并在 Unix 上收紧权限为 `0700`（目录含主机、用户名等敏感信息）。
pub fn ensure_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)?;
    restrict_private_dir(path);
    Ok(())
}

/// 在 Unix 上把已存在的目录权限收紧为 `0700`；其他平台为空操作。
pub fn restrict_private_dir(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

/// 在 Unix 上把配置文件权限收紧为 `0600`（仅当前用户可读写）；其他平台为空操作。
pub fn restrict_private_file(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn strip_comment(line: &str) -> &str {
    match line.find('#') {
        Some(idx) => &line[..idx],
        None => line,
    }
}

fn expand_tilde(value: &str) -> PathBuf {
    if value == "~" {
        return home_dir().unwrap_or_else(|| PathBuf::from(value));
    }
    if let Some(rest) = value
        .strip_prefix("~/")
        .or_else(|| value.strip_prefix("~\\"))
    {
        if let Some(home) = home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(value)
}

fn block_matches(block: &HostBlock, alias: &str) -> bool {
    let mut matched = false;
    for pattern in &block.patterns {
        if let Some(negated) = pattern.strip_prefix('!') {
            if pattern_matches(negated, alias) {
                return false;
            }
        } else if pattern_matches(pattern, alias) {
            matched = true;
        }
    }
    matched
}

/// 支持 `*` 和 `?` 的简单 glob 匹配。
fn pattern_matches(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut mark = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some(pi);
            pi += 1;
            mark = ti;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ti = mark;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"
# 全局配置会被忽略
ServerAliveInterval 30

Host web-prod
    HostName 10.0.0.10
    User deploy
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host web-*
    User ops
    IdentityFile ~/.ssh/web_key

Host *
    User fallback
    Port 2200
"#;

    #[test]
    fn parses_and_resolves_exact_host() {
        let cfg = SshConfig::parse(SAMPLE);
        let r = cfg.resolve("web-prod");
        assert_eq!(r.hostname, "10.0.0.10");
        assert_eq!(r.user.as_deref(), Some("deploy"));
        assert_eq!(r.port, 2222);
        assert_eq!(r.identity_files.len(), 2);
        assert!(r.identity_files[0].ends_with("id_ed25519"));
    }

    #[test]
    fn wildcard_block_applies_when_no_exact_match() {
        let cfg = SshConfig::parse(SAMPLE);
        let r = cfg.resolve("web-staging");
        assert_eq!(r.hostname, "web-staging");
        assert_eq!(r.user.as_deref(), Some("ops"));
        assert_eq!(r.port, 2200);
    }

    #[test]
    fn first_value_wins() {
        let cfg = SshConfig::parse(SAMPLE);
        let r = cfg.resolve("web-prod");
        // web-prod 显式给了 deploy，后面的 web-* 和 * 不应该覆盖它
        assert_eq!(r.user.as_deref(), Some("deploy"));
    }

    #[test]
    fn unknown_alias_falls_back_to_itself() {
        let cfg = SshConfig::parse(SAMPLE);
        let r = cfg.resolve("random-box");
        assert_eq!(r.hostname, "random-box");
        assert_eq!(r.port, 2200);
    }

    #[test]
    fn equals_syntax_is_supported() {
        let cfg = SshConfig::parse("Host db\n  HostName=192.168.1.5\n  Port=2022\n");
        let r = cfg.resolve("db");
        assert_eq!(r.hostname, "192.168.1.5");
        assert_eq!(r.port, 2022);
    }

    #[test]
    fn host_aliases_skip_wildcards() {
        let cfg = SshConfig::parse(SAMPLE);
        assert_eq!(cfg.host_aliases(), vec!["web-prod".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn private_dir_and_file_permissions_are_restricted() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "FerroSSH-private-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let nested = dir.join("nested");
        ensure_private_dir(&nested).unwrap();
        let mode = std::fs::metadata(&nested).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700);

        let file = nested.join("settings.json");
        std::fs::write(&file, "{}").unwrap();
        restrict_private_file(&file);
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
