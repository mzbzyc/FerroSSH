export interface HostSummary {
  alias: string;
  hostname: string;
  user: string | null;
  port: number;
  /** ~/.ssh/config 中的 ProxyJump（用于连接弹窗预填） */
  proxyJump: string | null;
}

export interface ConnectRequest {
  host: string;
  port: number;
  user: string;
  password: string | null;
  identityPath: string | null;
  /** 加密私钥的口令（私钥未加密时传 null） */
  passphrase: string | null;
  /** 使用 ssh-agent 认证（优先于私钥与密码） */
  useAgent: boolean;
  /** 指定 ssh-agent 套接字 / 命名管道；null 表示自动探测 */
  agentSock: string | null;
  /** 用户已确认未知主机密钥，本次连接将其写入 known_hosts */
  trustHostKey: boolean;
  /** 认证成功后把密码保存到系统钥匙串 */
  savePassword: boolean;
  /** 跳板机（ProxyJump）：[user@]host[:port]，多跳用逗号分隔 */
  jump: string | null;
  /** 来自「我的会话」的会话 id；连接成功后更新最近使用时间 */
  profileId: string | null;
}

export interface ConnectResponse {
  sessionId: string;
  fingerprint: string;
}

/** ssh_connect 失败时后端返回的结构化错误（Tauri invoke 的 rejection 值） */
export type ConnectError =
  | { kind: "hostKeyUnknown"; host: string; port: number; fingerprint: string }
  | {
      kind: "hostKeyMismatch";
      host: string;
      port: number;
      expected: string;
      actual: string;
    }
  | { kind: "other"; message: string };

export interface DataEvent {
  sessionId: string;
  dataBase64: string;
}

export interface ClosedEvent {
  sessionId: string;
  reason: string;
}

export interface SftpEntry {
  name: string;
  isDir: boolean;
  size: number;
  /** 权限位（Unix mode & 0o7777） */
  mode?: number | null;
  /** 修改时间（Unix 秒） */
  modified?: number | null;
}

export interface SftpListing {
  /** 规范化后的远端绝对路径 */
  path: string;
  entries: SftpEntry[];
}

/** 本地目录项（双栏 SFTP 的本地侧） */
export interface LocalEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified?: number | null;
}

export interface LocalListing {
  path: string;
  parent: string | null;
  entries: LocalEntry[];
}

/** 远端 shell 当前目录变化事件（ssh://cwd） */
export interface CwdEvent {
  sessionId: string;
  path: string;
}

/** 命令行 / URL 传入的连接目标 */
export interface OpenTarget {
  user: string | null;
  host: string;
  port: number;
}

export interface SftpProgressEvent {
  sessionId: string;
  direction: "upload" | "download";
  name: string;
  done: number;
  total: number;
}

export type ForwardKind = "local" | "remote" | "dynamic";

export interface ForwardRequest {
  sessionId: string;
  kind: ForwardKind;
  bindHost: string;
  bindPort: number;
  targetHost: string;
  targetPort: number;
}

export interface ForwardInfo {
  id: string;
  sessionId: string;
  kind: ForwardKind;
  bindHost: string;
  bindPort: number;
  targetHost: string;
  targetPort: number;
}

export interface Snippet {
  id: string;
  name: string;
  command: string;
  /** 发送后是否自动追加回车 */
  enter: boolean;
}

/** 会话认证方式引用：只存引用，绝不存明文密码 */
export type AuthRef =
  | { kind: "keychain"; entry: string }
  | { kind: "privateKey"; path: string }
  | { kind: "agent" };

/** FerroSSH 自己保存的会话（~/.ferrossh/sessions.json） */
export interface SessionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  auth: AuthRef;
  group?: string | null;
  colorTag?: string | null;
  jump?: string | null;
  source?: string | null;
  /** 需要用户补录密码 / 私钥口令 */
  passwordRequired: boolean;
  createdAt: number;
  lastUsedAt?: number | null;
}

export interface ImportSummary {
  source: string;
  total: number;
  imported: number;
  skipped: number;
  passwordRequired: number;
}

export type ExportFormat = "ssh-config" | "mobaxterm";
