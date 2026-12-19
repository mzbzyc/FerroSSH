//! 基于 russh-sftp 4.0 的文件传输封装。
//!
//! 上传 / 下载均为 64KB 分块流式读写，通过回调上报进度，避免大文件一次性占满内存。

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use russh::client::Handle;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::{Result, SshError};
use crate::session::ClientHandler;

/// 拼接远端 POSIX 路径。
fn join_remote(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// 分块大小：64KB，兼顾吞吐与进度反馈粒度。
const CHUNK_SIZE: usize = 64 * 1024;

/// 传输控制：可选的取消标志 + 限速（字节 / 秒，0 表示不限速）。
#[derive(Clone, Default)]
pub struct TransferControl {
    cancel: Option<Arc<AtomicBool>>,
    rate_limit: u64,
}

impl TransferControl {
    /// `rate_limit` 为每秒字节数上限，0 表示不限速。
    pub fn new(cancel: Option<Arc<AtomicBool>>, rate_limit: u64) -> Self {
        Self { cancel, rate_limit }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::Relaxed))
    }
}

/// 按累计字节数与速率上限计算需要等待的时间，让平均速率贴近上限。
struct Throttle {
    started: Instant,
    rate: u64,
}

impl Throttle {
    fn new(rate: u64) -> Self {
        Self {
            started: Instant::now(),
            rate,
        }
    }

    async fn wait(&self, done: u64) {
        if self.rate == 0 {
            return;
        }
        let expected = Duration::from_secs_f64(done as f64 / self.rate as f64);
        let elapsed = self.started.elapsed();
        if expected > elapsed {
            tokio::time::sleep(expected - elapsed).await;
        }
    }
}

fn cancelled_error() -> SshError {
    SshError::Sftp("传输已取消".to_string())
}

/// 把 russh-sftp 的错误翻译成对用户更友好的中文说明（保留动作与原因）。
fn map_op_error(action: &str, err: russh_sftp::client::error::Error) -> SshError {
    use russh_sftp::client::error::Error as SftpError;
    use russh_sftp::protocol::StatusCode;

    let reason = match &err {
        SftpError::Status(status) => match status.status_code {
            StatusCode::NoSuchFile => "文件或目录不存在".to_string(),
            StatusCode::PermissionDenied => "权限不足".to_string(),
            StatusCode::Failure => "服务端拒绝操作（目录可能非空、目标已存在或无权限）".to_string(),
            StatusCode::OpUnsupported => "服务端不支持该操作".to_string(),
            StatusCode::ConnectionLost | StatusCode::NoConnection => {
                "连接已断开，请重新连接后再试".to_string()
            }
            other => other.to_string(),
        },
        SftpError::Timeout => "操作超时".to_string(),
        other => other.to_string(),
    };
    SshError::Sftp(format!("{action}失败：{reason}"))
}

/// 目录项，供 CLI 展示或 GUI 文件树使用。
#[derive(Debug, Clone)]
pub struct FileEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    /// 权限位（Unix mode & 0o7777），服务端未提供时为 None
    pub mode: Option<u32>,
    pub modified: Option<SystemTime>,
}

/// 复用已有 SSH 连接上的 SFTP 子系统会话。
///
/// 所有方法只借用 `&self`，上层可以用 `Arc<SftpClient>` 在多个 command 之间共享。
pub struct SftpClient {
    sftp: SftpSession,
}

impl SftpClient {
    /// 在已认证的会话上打开一个 SFTP 子系统通道。
    pub async fn open(handle: &Handle<ClientHandler>) -> Result<Self> {
        let channel = handle.channel_open_session().await?;
        channel.request_subsystem(true, "sftp").await?;
        let sftp = SftpSession::new(channel.into_stream())
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))?;
        Ok(Self { sftp })
    }

    /// 列出目录，目录优先、同类按名称排序。
    pub async fn list(&self, path: &str) -> Result<Vec<FileEntry>> {
        let read_dir = self
            .sftp
            .read_dir(path)
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))?;

        let mut entries: Vec<FileEntry> = read_dir
            .map(|entry| {
                let meta = entry.metadata();
                FileEntry {
                    name: entry.file_name().to_string(),
                    is_dir: meta.is_dir(),
                    size: meta.len(),
                    mode: meta.permissions.map(|p| p & 0o7777),
                    modified: meta.modified().ok(),
                }
            })
            .collect();

        entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
        Ok(entries)
    }

    /// 解析远端路径为绝对路径（常用于把 "." 解析成登录用户的家目录）。
    pub async fn canonicalize(&self, path: &str) -> Result<String> {
        self.sftp
            .canonicalize(path)
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))
    }

    /// 查询远端文件大小（字节）；目录或不存在时可能失败。
    pub async fn file_size(&self, path: &str) -> Result<u64> {
        let meta = self
            .sftp
            .metadata(path)
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))?;
        Ok(meta.len())
    }

    /// 分块下载远端文件到本地路径，返回写入的总字节数。
    ///
    /// `on_progress` 在每写入一块后调用，参数为累计已写入字节数。
    pub async fn download_with_progress<F>(
        &self,
        remote: &str,
        local: &Path,
        on_progress: F,
    ) -> Result<u64>
    where
        F: FnMut(u64),
    {
        self.download_with_control(remote, local, &TransferControl::default(), on_progress)
            .await
    }

    /// 带取消 / 限速控制的分块下载。
    ///
    /// 每块读写前后检查取消标志；取消时返回 `SshError::Sftp("传输已取消")`，
    /// 已写入的本地文件会保留（不完整）。
    pub async fn download_with_control<F>(
        &self,
        remote: &str,
        local: &Path,
        control: &TransferControl,
        mut on_progress: F,
    ) -> Result<u64>
    where
        F: FnMut(u64),
    {
        let mut remote_file = self
            .sftp
            .open_with_flags(remote, OpenFlags::READ)
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))?;
        let mut local_file = tokio::fs::File::create(local).await?;
        let throttle = Throttle::new(control.rate_limit);

        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut done = 0u64;
        loop {
            if control.is_cancelled() {
                return Err(cancelled_error());
            }
            let read = remote_file.read(&mut buf).await?;
            if read == 0 {
                break;
            }
            local_file.write_all(&buf[..read]).await?;
            done += read as u64;
            on_progress(done);
            throttle.wait(done).await;
            if control.is_cancelled() {
                return Err(cancelled_error());
            }
        }
        local_file.flush().await?;
        Ok(done)
    }

    /// 分块上传本地文件到远端路径（覆盖写），返回读取的总字节数。
    ///
    /// `on_progress` 在每发送一块后调用，参数为累计已发送字节数。
    pub async fn upload_with_progress<F>(
        &self,
        local: &Path,
        remote: &str,
        on_progress: F,
    ) -> Result<u64>
    where
        F: FnMut(u64),
    {
        self.upload_with_control(local, remote, &TransferControl::default(), on_progress)
            .await
    }

    /// 带取消 / 限速控制的分块上传（覆盖写）。
    ///
    /// 取消时返回 `SshError::Sftp("传输已取消")`，远端可能留下已写入的部分内容。
    pub async fn upload_with_control<F>(
        &self,
        local: &Path,
        remote: &str,
        control: &TransferControl,
        mut on_progress: F,
    ) -> Result<u64>
    where
        F: FnMut(u64),
    {
        let mut local_file = tokio::fs::File::open(local).await?;
        let mut remote_file = self
            .sftp
            .open_with_flags(
                remote,
                OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
            )
            .await
            .map_err(|e| SshError::Sftp(e.to_string()))?;
        let throttle = Throttle::new(control.rate_limit);

        let mut buf = vec![0u8; CHUNK_SIZE];
        let mut done = 0u64;
        loop {
            if control.is_cancelled() {
                return Err(cancelled_error());
            }
            let read = local_file.read(&mut buf).await?;
            if read == 0 {
                break;
            }
            remote_file.write_all(&buf[..read]).await?;
            done += read as u64;
            on_progress(done);
            throttle.wait(done).await;
            if control.is_cancelled() {
                return Err(cancelled_error());
            }
        }
        remote_file.flush().await?;
        remote_file.shutdown().await?;
        Ok(done)
    }

    /// 新建目录（单层；父目录需已存在）。
    pub async fn create_dir(&self, path: &str) -> Result<()> {
        self.sftp
            .create_dir(path)
            .await
            .map_err(|e| map_op_error("新建目录", e))
    }

    /// 删除远端文件。
    pub async fn remove_file(&self, path: &str) -> Result<()> {
        self.sftp
            .remove_file(path)
            .await
            .map_err(|e| map_op_error("删除文件", e))
    }

    /// 删除远端空目录（非空目录会失败）。
    pub async fn remove_dir(&self, path: &str) -> Result<()> {
        self.sftp
            .remove_dir(path)
            .await
            .map_err(|e| map_op_error("删除目录", e))
    }

    /// 重命名 / 移动远端文件或目录（目标已存在时部分服务端会拒绝）。
    pub async fn rename(&self, old_path: &str, new_path: &str) -> Result<()> {
        self.sftp
            .rename(old_path, new_path)
            .await
            .map_err(|e| map_op_error("重命名", e))
    }

    /// 删除条目：目录走 `remove_dir`（仅空目录），文件走 `remove_file`。
    pub async fn delete(&self, path: &str, is_dir: bool) -> Result<()> {
        if is_dir {
            self.remove_dir(path).await
        } else {
            self.remove_file(path).await
        }
    }

    /// 递归删除文件或目录（目录先删空其中内容再删自身），返回删除的条目总数（含自身）。
    ///
    /// 符号链接只删除链接本身，不会进入链接指向的目录。
    pub async fn delete_recursive(&self, path: &str) -> Result<u64> {
        let meta = self
            .sftp
            .symlink_metadata(path)
            .await
            .map_err(|e| map_op_error("删除", e))?;
        if meta.is_dir() && !meta.is_symlink() {
            let entries = self.list(path).await?;
            let mut removed = 0u64;
            for entry in entries {
                if entry.name == "." || entry.name == ".." {
                    continue;
                }
                let child = join_remote(path, &entry.name);
                removed += Box::pin(self.delete_recursive(&child)).await?;
            }
            self.remove_dir(path).await?;
            Ok(removed + 1)
        } else {
            self.remove_file(path).await?;
            Ok(1)
        }
    }

    /// 下载远端文件到本地路径（不带进度回调的便捷版本）。
    pub async fn download(&self, remote: &str, local: &Path) -> Result<u64> {
        self.download_with_progress(remote, local, |_| {}).await
    }

    /// 上传本地文件到远端路径（不带进度回调的便捷版本）。
    pub async fn upload(&self, local: &Path, remote: &str) -> Result<u64> {
        self.upload_with_progress(local, remote, |_| {}).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh_sftp::client::error::Error as SftpError;
    use russh_sftp::protocol::{Status, StatusCode};

    fn status(code: StatusCode) -> SftpError {
        SftpError::Status(Status {
            id: 1,
            status_code: code,
            error_message: code.to_string(),
            language_tag: String::new(),
        })
    }

    #[test]
    fn transfer_control_tracks_cancel_flag() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let control = TransferControl::default();
        assert!(!control.is_cancelled());
        let flag = Arc::new(AtomicBool::new(false));
        let control = TransferControl::new(Some(flag.clone()), 1024);
        assert!(!control.is_cancelled());
        flag.store(true, Ordering::Relaxed);
        assert!(control.is_cancelled());
    }

    #[test]
    fn maps_sftp_status_to_friendly_message() {
        let err = map_op_error("删除目录", status(StatusCode::Failure));
        let msg = err.to_string();
        assert!(msg.contains("删除目录失败"), "{msg}");
        assert!(msg.contains("目录可能非空"), "{msg}");

        let err = map_op_error("重命名", status(StatusCode::PermissionDenied));
        assert!(err.to_string().contains("权限不足"), "{err}");

        let err = map_op_error("新建目录", status(StatusCode::NoSuchFile));
        assert!(err.to_string().contains("不存在"), "{err}");

        let err = map_op_error("新建目录", SftpError::Timeout);
        assert!(err.to_string().contains("操作超时"), "{err}");
    }
}
