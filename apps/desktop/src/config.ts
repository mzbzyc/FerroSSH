import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** themes/*.json 中的一个自定义主题 */
export interface ThemeFile {
  id: string;
  name: string;
  base?: "dark" | "light";
  /** 工作台颜色 token（bg/panel/panel2/border/text/muted/accent/accentStrong/danger/ok/warn/terminalBg） */
  colors?: Record<string, string>;
  /** 终端配色（xterm ITheme 字段：background/foreground/cursor/selectionBackground/black…brightWhite） */
  terminal?: Record<string, string>;
  error?: string;
}

/** keybindings.json 中的一条快捷键绑定 */
export interface Keybinding {
  key: string;
  command: string;
  when?: string;
}

/** tasks.json 中的一个登录后任务 */
export interface TaskDef {
  id?: string;
  name?: string;
  /** 匹配的会话：会话名 / 会话 id / 主机 / user@host；为空表示所有会话 */
  profiles?: string[];
  commands: string[];
  delayMs?: number;
}

export interface WorkspaceSummary {
  file: string;
  name: string;
  tabCount: number;
  updatedAt: number;
}

export interface WorkspaceTab {
  id?: string;
  title: string;
  restore: Record<string, unknown>;
}

export interface WorkspaceDoc {
  file?: string;
  name: string;
  updatedAt?: number;
  tabs: WorkspaceTab[];
}

/** state.json：机器状态（由应用自动维护） */
export interface UiState {
  version?: number;
  tabs?: unknown[];
  profileOrder?: string[];
  collapsedGroups?: string[];
  sftpFavorites?: string[];
  sftpFollow?: boolean;
  recentCommands?: string[];
}

export interface ConfigSnapshot {
  configDir: string;
  portable: boolean;
  settings: Record<string, unknown>;
  state: UiState;
  snippets: unknown;
  keybindings: unknown;
  tasks: unknown;
  themes: ThemeFile[];
  workspaces: WorkspaceSummary[];
  errors: string[];
}

/** 旧版存在 localStorage 中的状态（仅用于首次启动迁移） */
export interface LegacyConfig {
  settings?: unknown;
  snippets?: unknown;
  tabs?: unknown;
  profileOrder?: unknown;
  collapsedGroups?: unknown;
  sftpFavorites?: unknown;
  sftpFollow?: unknown;
}

const LEGACY_KEYS: Record<keyof LegacyConfig, string> = {
  settings: "ferrossh.settings.v1",
  snippets: "ferrossh.snippets.v1",
  tabs: "ferrossh.tabs.v1",
  profileOrder: "ferrossh.profiles.order.v1",
  collapsedGroups: "ferrossh.groups.collapsed.v1",
  sftpFavorites: "ferrossh.sftp.favorites.v1",
  sftpFollow: "ferrossh.sftp.follow.v1",
};

function parseLegacy(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** 读取旧版 localStorage 配置；全部不存在时返回 null */
export function readLegacyConfig(): LegacyConfig | null {
  const legacy: LegacyConfig = {};
  let any = false;
  for (const [field, key] of Object.entries(LEGACY_KEYS) as [keyof LegacyConfig, string][]) {
    if (field === "sftpFollow") {
      try {
        const raw = localStorage.getItem(key);
        if (raw !== null) {
          legacy.sftpFollow = raw !== "0";
          any = true;
        }
      } catch {
        /* ignore */
      }
      continue;
    }
    const value = parseLegacy(key);
    if (value !== undefined) {
      (legacy as Record<string, unknown>)[field] = value;
      any = true;
    }
  }
  return any ? legacy : null;
}

/** 迁移完成后清除旧版 localStorage 键（配置文件成为唯一真相源） */
export function clearLegacyConfig(): void {
  try {
    for (const key of Object.values(LEGACY_KEYS)) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function configLoad(legacy: LegacyConfig | null): Promise<ConfigSnapshot> {
  return invoke<ConfigSnapshot>("config_load", { legacy });
}

export function configSaveSettings(settings: unknown): Promise<void> {
  return invoke("config_save_settings", { settings });
}

export function configSaveState(state: UiState): Promise<void> {
  return invoke("config_save_state", { state });
}

export function configSaveSnippets(snippets: unknown): Promise<void> {
  return invoke("config_save_snippets", { snippets });
}

export function configSaveKeybindings(bindings: Keybinding[]): Promise<void> {
  return invoke("config_save_keybindings", { bindings });
}

export function configSaveTasks(tasks: TaskDef[]): Promise<void> {
  return invoke("config_save_tasks", { tasks });
}

export function configSaveTheme(theme: unknown): Promise<ThemeFile> {
  return invoke<ThemeFile>("config_save_theme", { theme });
}

export function configImportThemeFile(path: string): Promise<ThemeFile> {
  return invoke<ThemeFile>("config_import_theme_file", { path });
}

export function configDeleteTheme(id: string): Promise<void> {
  return invoke("config_delete_theme", { id });
}

export function configSaveWorkspace(
  name: string,
  tabs: WorkspaceTab[],
  file?: string,
): Promise<WorkspaceSummary> {
  return invoke<WorkspaceSummary>("config_save_workspace", { name, tabs, file: file ?? null });
}

export function configLoadWorkspace(file: string): Promise<WorkspaceDoc> {
  return invoke<WorkspaceDoc>("config_load_workspace", { file });
}

export function configDeleteWorkspace(file: string): Promise<void> {
  return invoke("config_delete_workspace", { file });
}

export type ConfigOpenKind =
  | "settings"
  | "keybindings"
  | "snippets"
  | "tasks"
  | "schema"
  | "themes"
  | "workspaces"
  | "dir";

/** 用系统默认程序打开配置文件 / 配置目录 */
export function configOpen(kind: ConfigOpenKind): Promise<void> {
  return invoke("config_open", { kind });
}

/** 配置文件被外部修改（或应用自身写入）后后端上报的变更文件名列表 */
export function onConfigChanged(cb: (files: string[]) => void): Promise<UnlistenFn> {
  return listen<string[]>("config://changed", (event) => cb(event.payload));
}

/** 取走首次启动命令行里的 --workspace 参数 */
export function takeLaunchWorkspace(): Promise<string | null> {
  return invoke<string | null>("take_launch_workspace");
}

/** 单实例第二次启动带 --workspace 时，主实例收到的工作区名称 */
export function onCliWorkspace(cb: (name: string) => void): Promise<UnlistenFn> {
  return listen<string>("cli://workspace", (event) => cb(event.payload));
}
