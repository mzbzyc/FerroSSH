//! 桌面端全局状态与会话表（各 command 模块共享）。

use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use tokio::sync::mpsc;

use ssh_core::forward::ForwardHandle;
use ssh_core::session::SshSession;
use ssh_core::sftp::SftpClient;

use crate::commands::forward::ForwardInfoDto;
use crate::commands::launch::OpenTarget;

/// 全局会话表。`Mutex` 只做短暂加锁，绝不跨 await 持有。
#[derive(Default)]
pub struct AppState {
    pub(crate) sessions: Mutex<HashMap<String, SessionEntry>>,
    pub(crate) forwards: Mutex<HashMap<String, ForwardEntry>>,
    /// 进行中的 SFTP 传输取消标志（key 为前端传入的传输任务 id）
    pub(crate) transfers: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// 首次启动时命令行里带的 `[user@]host[:port]`，由前端启动后取走
    pub(crate) pending_open: Mutex<Option<OpenTarget>>,
    /// 首次启动时命令行里带的 `--workspace <名称>`，由前端启动后取走
    pub(crate) pending_workspace: Mutex<Option<String>>,
}

/// 一条运行中的端口转发（归属某个会话，会话结束 / 断开时一并停止）。
pub(crate) struct ForwardEntry {
    pub(crate) session_id: String,
    pub(crate) info: ForwardInfoDto,
    pub(crate) handle: Option<ForwardHandle>,
}

pub(crate) struct SessionEntry {
    /// 已认证会话（Arc 共享：Shell 泵与 SFTP 各开各的通道）
    pub(crate) session: Option<Arc<SshSession>>,
    /// Shell 启动后用于向后台任务发送写入指令。
    pub(crate) tx: Option<mpsc::Sender<WriterMsg>>,
    /// 懒加载的 SFTP 会话（首次使用时打开，随会话一起释放）
    pub(crate) sftp: Option<Arc<SftpClient>>,
}

pub(crate) enum WriterMsg {
    Data(Vec<u8>),
    Resize(u32, u32),
    Close,
}
