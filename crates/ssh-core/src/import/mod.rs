//! 会话导入：把其他 SSH 客户端的会话配置转换为 FerroSSH 的 `SessionProfile`。
//!
//! 当前支持 MobaXterm（`MobaXterm.ini` 中的 `[Bookmarks*]` 段）。
//! 安全约定：**不导入任何密码 / 口令**（MobaXterm 中为加密存储，且迁移明文凭据风险高），
//! 导入后的会话只保留主机、端口、用户名、分组、私钥路径、跳板机等非敏感字段，
//! 密码由用户在首次连接时重新输入并可选择存入系统钥匙串。

pub mod mobaxterm;

pub use mobaxterm::{
    import_mobaxterm_file, import_mobaxterm_into, parse_mobaxterm_ini, ImportSummary, MobaBookmark,
};
