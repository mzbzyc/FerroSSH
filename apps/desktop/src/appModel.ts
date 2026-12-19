/**
 * App 层的纯数据模型与转换函数（不依赖 React / DOM / Tauri）。
 *
 * 从 App.tsx 抽离出来，便于单元测试，也让 App 组件只关注状态编排与事件处理。
 */
import { EMPTY_CONNECT_FORM, type ConnectFormValues } from "./components/ConnectDialog";
import type { TaskDef, UiState } from "./config";
import {
  DEFAULT_SETTINGS,
  MAX_FONT_SIZE,
  MAX_SIDEBAR_WIDTH,
  MIN_FONT_SIZE,
  MIN_SIDEBAR_WIDTH,
} from "./settings";
import type { SessionProfile, Snippet } from "./types";

/** 恢复标签上限（与 parseRestoredTabs 保持一致） */
export const MAX_RESTORED_TABS = 20;

/** 分屏比例范围：任一侧不小于 20%，避免拖到完全看不见 */
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const DEFAULT_SPLIT_RATIO = 0.5;

export interface Tab {
  sessionId: string;
  title: string;
  fingerprint: string;
  status: "connected" | "closed";
  reason?: string;
  /** 重启后恢复的占位标签：尚未连接 */
  pending?: boolean;
  /** 固定标签：固定后排在前面，「关闭其他标签」不会关闭它 */
  pinned?: boolean;
  /** 建立该会话时的连接参数（不含密码 / 私钥口令），用于重启恢复 */
  restore: ConnectFormValues;
  /** 远端当前目录（终端 cd / OSC 7 上报，供 SFTP 面板跟随） */
  cwd?: string;
  /** 远端家目录（首次 SFTP 解析得到，用于终端展开 cd ~） */
  home?: string;
}

export interface SavedTab {
  id: string;
  title: string;
  restore: ConnectFormValues;
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** 去掉表单里的敏感字段与一次性字段，得到可持久化的会话恢复信息 */
export function sanitizeForm(values: ConnectFormValues): ConnectFormValues {
  return {
    ...values,
    password: "",
    passphrase: "",
    savePassword: false,
    saveProfile: false,
    replaceTabId: "",
  };
}

/** 会话排序：手动拖拽顺序优先，其余按最近连接时间倒序、名称（中文拼音）排序 */
export function sortProfiles(list: SessionProfile[], order: string[] = []): SessionProfile[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...list].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    const used = (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0);
    if (used !== 0) return used;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

/** 从 state.json 的 tabs 字段恢复上次未关闭的标签（只恢复连接参数，不会自动连接） */
export function parseRestoredTabs(raw: unknown): Tab[] {
  if (!Array.isArray(raw)) return [];
  const tabs: Tab[] = [];
  for (const item of raw as SavedTab[]) {
    if (!item || typeof item !== "object" || !item.restore) continue;
    const restore: ConnectFormValues = {
      ...EMPTY_CONNECT_FORM,
      ...item.restore,
      password: "",
      passphrase: "",
      savePassword: false,
      saveProfile: false,
      replaceTabId: "",
    };
    if (!restore.host.trim() || !restore.user.trim()) continue;
    const baseId = String(item.id || Math.random().toString(36).slice(2, 8)).replace(/^pending-/, "");
    tabs.push({
      sessionId: `pending-${baseId}`,
      title: item.title || `${restore.user}@${restore.host}`,
      fingerprint: "",
      status: "closed",
      pending: true,
      restore,
    });
    if (tabs.length >= MAX_RESTORED_TABS) break;
  }
  return tabs;
}

export function toSavedTabs(tabs: Tab[]): SavedTab[] {
  return tabs
    .filter((tab) => tab.restore.host.trim() && tab.restore.user.trim())
    .map((tab) => ({
      id: tab.sessionId,
      title: tab.title,
      restore: sanitizeForm(tab.restore),
    }));
}

/** 组装写入 state.json 的界面状态 */
export function buildUiState(
  tabs: Tab[],
  profileOrder: string[],
  collapsedGroups: string[],
  sftpFavorites: string[],
  sftpFollow: boolean,
  recentCommands: string[],
): UiState {
  return {
    version: 1,
    tabs: toSavedTabs(tabs),
    profileOrder,
    collapsedGroups,
    sftpFavorites,
    sftpFollow,
    recentCommands,
  };
}

/** 把保存的会话转换为连接弹窗的初始值 */
export function profileToForm(profile: SessionProfile): ConnectFormValues {
  return {
    label: profile.name,
    group: profile.group ?? "",
    colorTag: profile.colorTag ?? "",
    host: profile.host,
    port: String(profile.port),
    user: profile.user,
    password: "",
    identityPath: profile.auth.kind === "privateKey" ? profile.auth.path : "",
    passphrase: "",
    useAgent: profile.auth.kind === "agent",
    agentSock: "",
    jump: profile.jump ?? "",
    savePassword: false,
    profileId: profile.id,
    saveProfile: false,
    replaceTabId: "",
  };
}

/** 从「我的会话」打开连接弹窗时的提示文案 */
export function profileNotice(profile: SessionProfile): string | null {
  const kind = profile.auth.kind;
  if (profile.passwordRequired) {
    return kind === "privateKey"
      ? "该会话使用私钥认证，口令未迁移（不会写入配置）；如私钥已加密请在「私钥口令」中填写。"
      : "该会话的密码未从其他客户端迁移；请输入密码后连接（可勾选保存到系统钥匙串，下次无需再输入）。";
  }
  if (kind === "keychain") {
    return "该会话使用系统钥匙串中保存的密码；如未保存或已失效，请重新输入密码。";
  }
  if (kind === "privateKey") {
    return "该会话使用私钥认证；如私钥已加密请在「私钥口令」中填写。";
  }
  return null;
}

export function normalizeSnippets(raw: unknown): Snippet[] {
  if (!Array.isArray(raw)) return [];
  const out: Snippet[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const command = typeof rec.command === "string" ? rec.command : "";
    if (!command.trim()) continue;
    out.push({
      id:
        typeof rec.id === "string" && rec.id
          ? rec.id
          : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name : command,
      command,
      enter: rec.enter !== false,
    });
  }
  return out;
}

export function normalizeTasks(raw: unknown): TaskDef[] {
  if (!Array.isArray(raw)) return [];
  const out: TaskDef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const commands = Array.isArray(rec.commands)
      ? rec.commands.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
    if (commands.length === 0) continue;
    const task: TaskDef = { commands };
    if (typeof rec.id === "string") task.id = rec.id;
    if (typeof rec.name === "string") task.name = rec.name;
    if (Array.isArray(rec.profiles)) {
      task.profiles = rec.profiles.filter((p): p is string => typeof p === "string");
    }
    if (typeof rec.delayMs === "number" && Number.isFinite(rec.delayMs)) {
      task.delayMs = rec.delayMs;
    }
    out.push(task);
  }
  return out;
}

/** 解析快速打开里直接输入的 user@host[:port] */
export function parseRawTarget(raw: string): { host: string; user: string; port: string } {
  let rest = raw.trim();
  let user = "";
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    user = rest.slice(0, at);
    rest = rest.slice(at + 1);
  }
  let host = rest;
  let port = "22";
  const colon = rest.lastIndexOf(":");
  if (colon > 0 && rest.indexOf(":") === colon) {
    const parsed = Number(rest.slice(colon + 1));
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) {
      port = String(parsed);
      host = rest.slice(0, colon);
    }
  }
  return { host, user, port };
}

export function formatClock(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SETTINGS.sidebarWidth;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
}

export function clampFontSize(size: number): number {
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

/** 递归按键名排序的规范 JSON：用于比较配置内容是否变化（忽略对象键顺序） */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = canonicalize(source[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
