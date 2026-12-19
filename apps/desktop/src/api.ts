import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ConnectError,
  ConnectRequest,
  ConnectResponse,
  ExportFormat,
  ForwardInfo,
  ForwardRequest,
  HostSummary,
  ImportSummary,
  LocalListing,
  OpenTarget,
  SessionProfile,
  SftpListing,
  SftpProgressEvent,
} from "./types";

export function listHosts(): Promise<HostSummary[]> {
  return invoke<HostSummary[]>("ssh_list_hosts");
}

/** 列出 FerroSSH 保存的会话 */
export function listProfiles(): Promise<SessionProfile[]> {
  return invoke<SessionProfile[]>("session_profiles_list");
}

/** 新增或更新一条保存的会话 */
export function saveProfile(profile: SessionProfile): Promise<SessionProfile> {
  return invoke<SessionProfile>("session_profile_save", { profile });
}

/** 删除一条保存的会话 */
export function deleteProfile(id: string): Promise<void> {
  return invoke("session_profile_delete", { id });
}

/** 从 MobaXterm.ini 导入会话，返回导入摘要 */
export function importMobaxterm(path: string): Promise<ImportSummary> {
  return invoke<ImportSummary>("session_import_mobaxterm", { path });
}

/** 导出保存的会话为 ssh-config / mobaxterm 文件，返回导出的会话数 */
export function exportProfiles(
  format: ExportFormat,
  path: string,
): Promise<number> {
  return invoke<number>("session_export_profiles", { format, path });
}

/** 失败时 reject 的值为 ConnectError（结构化对象，见 types.ts） */
export function connect(req: ConnectRequest): Promise<ConnectResponse> {
  return invoke<ConnectResponse>("ssh_connect", { req });
}

export function forgetPassword(
  user: string,
  host: string,
  port: number,
  profileId?: string,
): Promise<void> {
  return invoke("ssh_forget_password", {
    user,
    host,
    port,
    profileId: profileId ?? null,
  });
}

export function startShell(
  sessionId: string,
  cols: number,
  rows: number,
  term = "xterm-256color",
): Promise<void> {
  return invoke("ssh_start_shell", { req: { sessionId, cols, rows, term } });
}

export function writeSession(sessionId: string, data: string): Promise<void> {
  const bytes = new TextEncoder().encode(data);
  return invoke("ssh_write", { sessionId, dataBase64: bytesToBase64(bytes) });
}

export function resizeSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  return invoke("ssh_resize", { sessionId, cols, rows });
}

export function disconnectSession(sessionId: string): Promise<void> {
  return invoke("ssh_disconnect", { sessionId });
}

// 会话事件（ssh://data / ssh://closed / ssh://cwd）由 sessionBus 统一监听并按 sessionId 分发，
// 见 src/sessionBus.ts

/** 取走首次启动命令行里带的连接目标（[user@]host[:port] / ssh://...） */
export function takeLaunchTarget(): Promise<OpenTarget | null> {
  return invoke<OpenTarget | null>("take_launch_target");
}

/** 单实例第二次启动带参数时，主实例收到的新连接目标 */
export function onCliOpen(cb: (target: OpenTarget) => void): Promise<UnlistenFn> {
  return listen<OpenTarget>("cli://open", (event) => cb(event.payload));
}

/** 列出远端目录（path 传 "." 会解析为登录用户家目录） */
export function sftpList(sessionId: string, path: string): Promise<SftpListing> {
  return invoke<SftpListing>("sftp_list", { sessionId, path });
}

export interface SftpTransferOptions {
  /** 传输任务 id（与 `sftpCancel` 对应） */
  transferId?: string;
  /** 限速：每秒字节数；省略或 0 表示不限速 */
  rateLimit?: number;
}

function transferPayload(
  base: Record<string, unknown>,
  options: SftpTransferOptions,
): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...base };
  if (options.transferId) payload.transferId = options.transferId;
  if (options.rateLimit && options.rateLimit > 0) payload.rateLimit = options.rateLimit;
  return payload;
}

export function sftpDownload(
  sessionId: string,
  remote: string,
  local: string,
  options: SftpTransferOptions = {},
): Promise<number> {
  return invoke<number>(
    "sftp_download",
    transferPayload({ sessionId, remote, local }, options),
  );
}

export function sftpUpload(
  sessionId: string,
  local: string,
  remote: string,
  options: SftpTransferOptions = {},
): Promise<number> {
  return invoke<number>(
    "sftp_upload",
    transferPayload({ sessionId, local, remote }, options),
  );
}

/** 取消进行中的 SFTP 传输任务；返回是否找到并设置了取消标志 */
export function sftpCancel(transferId: string): Promise<boolean> {
  return invoke<boolean>("sftp_cancel", { transferId });
}

/** 在远端新建目录 */
export function sftpMkdir(sessionId: string, path: string): Promise<void> {
  return invoke("sftp_mkdir", { sessionId, path });
}

/** 删除远端文件或空目录 */
export function sftpDelete(
  sessionId: string,
  path: string,
  isDir: boolean,
): Promise<void> {
  return invoke("sftp_delete", { sessionId, path, isDir });
}

/** 递归删除远端文件或目录（目录会先删空其中内容），返回删除条目数 */
export function sftpDeleteRecursive(
  sessionId: string,
  path: string,
): Promise<number> {
  return invoke<number>("sftp_delete_recursive", { sessionId, path });
}

/** 列出本地目录（path 为 null 时返回系统下载目录） */
export function localListDir(path: string | null): Promise<LocalListing> {
  return invoke<LocalListing>("local_list_dir", { path });
}

/** 删除本地文件或目录（目录递归删除），返回删除的条目总数 */
export function localDelete(paths: string[]): Promise<number> {
  return invoke<number>("local_delete", { paths });
}

/** 在本地目录下新建文件夹，返回新目录路径 */
export function localMkdir(parent: string, name: string): Promise<string> {
  return invoke<string>("local_mkdir", { parent, name });
}

/** 在系统文件管理器中显示本地文件 / 目录 */
export function localReveal(path: string): Promise<void> {
  return invoke("local_reveal", { path });
}

/** 重命名 / 移动远端文件或目录 */
export function sftpRename(
  sessionId: string,
  from: string,
  to: string,
): Promise<void> {
  return invoke("sftp_rename", { sessionId, from, to });
}

export function onSftpProgress(
  cb: (ev: SftpProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<SftpProgressEvent>("sftp://progress", (event) => cb(event.payload));
}

/** 启动一条端口转发（local / remote / dynamic） */
export function forwardStart(req: ForwardRequest): Promise<ForwardInfo> {
  return invoke<ForwardInfo>("forward_start", { req });
}

/** 停止一条端口转发并释放端口 */
export function forwardStop(forwardId: string): Promise<void> {
  return invoke("forward_stop", { forwardId });
}

/** 列出当前所有运行中的端口转发 */
export function forwardList(): Promise<ForwardInfo[]> {
  return invoke<ForwardInfo[]>("forward_list");
}

/** 把 invoke 的 rejection 归一化成 ConnectError 对象 */
export function normalizeConnectError(err: unknown): ConnectError {
  if (err && typeof err === "object" && "kind" in err) {
    return err as ConnectError;
  }
  return { kind: "other", message: String(err) };
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
