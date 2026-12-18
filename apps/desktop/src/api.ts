import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ClosedEvent,
  ConnectError,
  ConnectRequest,
  ConnectResponse,
  CwdEvent,
  DataEvent,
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
): Promise<void> {
  return invoke("ssh_forget_password", { user, host, port });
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

export function onSessionData(cb: (ev: DataEvent) => void): Promise<UnlistenFn> {
  return listen<DataEvent>("ssh://data", (event) => cb(event.payload));
}

export function onSessionClosed(
  cb: (ev: ClosedEvent) => void,
): Promise<UnlistenFn> {
  return listen<ClosedEvent>("ssh://closed", (event) => cb(event.payload));
}

/** 远端 shell 当前目录变化（后端监视器上报） */
export function onSessionCwd(cb: (ev: CwdEvent) => void): Promise<UnlistenFn> {
  return listen<CwdEvent>("ssh://cwd", (event) => cb(event.payload));
}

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

export function sftpDownload(
  sessionId: string,
  remote: string,
  local: string,
): Promise<number> {
  return invoke<number>("sftp_download", { sessionId, remote, local });
}

export function sftpUpload(
  sessionId: string,
  local: string,
  remote: string,
): Promise<number> {
  return invoke<number>("sftp_upload", { sessionId, local, remote });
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
