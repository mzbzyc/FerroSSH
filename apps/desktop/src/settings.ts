import type { ITheme } from "@xterm/xterm";
import type { ThemeFile } from "./config";

/** 应用主题模式：深色 / 浅色 / 跟随系统 */
export type ThemeMode = "dark" | "light" | "system";
/** 实际生效的主题（把 system 解析后的结果） */
export type ResolvedTheme = "dark" | "light";
/** 终端配色方案；auto 表示跟随应用主题 */
export type TerminalScheme =
  | "auto"
  | "midnight"
  | "daylight"
  | "solarized-dark"
  | "solarized-light"
  | "dracula"
  | "monokai";
/** 双击文件时的下载方式：每次询问另存为 / 直接下载到目录 */
export type DownloadMode = "ask" | "dir";

export interface Settings {
  theme: ThemeMode;
  /** 自定义主题 id（themes/*.json 文件名）；空串表示使用内置主题 */
  customTheme: string;
  terminalScheme: TerminalScheme;
  /** 终端字体大小（8–32） */
  terminalFontSize: number;
  downloadMode: DownloadMode;
  /** 固定下载目录；空串表示使用系统下载目录 */
  downloadDir: string;
  /** SFTP 是否显示隐藏文件（. 开头） */
  sftpShowHidden: boolean;
  /** SFTP 是否启用本地 / 远端双栏 */
  sftpDualPane: boolean;
  /** 左侧会话栏宽度（px） */
  sidebarWidth: number;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  customTheme: "",
  terminalScheme: "auto",
  terminalFontSize: 14,
  downloadMode: "ask",
  downloadDir: "",
  sftpShowHidden: false,
  sftpDualPane: false,
  sidebarWidth: 280,
};

export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 520;
export const DEFAULT_SIDEBAR_WIDTH = 280;

const THEME_MODES: ThemeMode[] = ["dark", "light", "system"];
const TERMINAL_SCHEMES: TerminalScheme[] = [
  "auto",
  "midnight",
  "daylight",
  "solarized-dark",
  "solarized-light",
  "dracula",
  "monokai",
];

/** 把 settings.json 里的任意 JSON 归一化为合法的 Settings（未知字段忽略，非法值回退默认） */
export function normalizeSettings(raw: unknown): Settings {
  const parsed = (raw && typeof raw === "object" ? raw : {}) as Partial<Settings>;
  const fontSize = Number(parsed.terminalFontSize);
  const sidebarWidth = Number(parsed.sidebarWidth);
  return {
    theme: THEME_MODES.includes(parsed.theme as ThemeMode)
      ? (parsed.theme as ThemeMode)
      : DEFAULT_SETTINGS.theme,
    customTheme: typeof parsed.customTheme === "string" ? parsed.customTheme : "",
    terminalScheme: TERMINAL_SCHEMES.includes(parsed.terminalScheme as TerminalScheme)
      ? (parsed.terminalScheme as TerminalScheme)
      : DEFAULT_SETTINGS.terminalScheme,
    terminalFontSize: Number.isFinite(fontSize)
      ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(fontSize)))
      : DEFAULT_SETTINGS.terminalFontSize,
    downloadMode: parsed.downloadMode === "dir" ? "dir" : "ask",
    downloadDir: typeof parsed.downloadDir === "string" ? parsed.downloadDir : "",
    sftpShowHidden: parsed.sftpShowHidden === true,
    sftpDualPane: parsed.sftpDualPane === true,
    sidebarWidth: Number.isFinite(sidebarWidth)
      ? Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(sidebarWidth)))
      : DEFAULT_SETTINGS.sidebarWidth,
  };
}

export function resolveTheme(mode: ThemeMode, prefersLight: boolean): ResolvedTheme {
  if (mode === "system") return prefersLight ? "light" : "dark";
  return mode;
}

interface SchemeDef {
  label: string;
  theme: ITheme;
}

export const TERMINAL_SCHEME_DEFS: Record<Exclude<TerminalScheme, "auto">, SchemeDef> = {
  midnight: {
    label: "午夜蓝（默认）",
    theme: {
      background: "#0f172a",
      foreground: "#e2e8f0",
      cursor: "#38bdf8",
      selectionBackground: "#334155",
    },
  },
  daylight: {
    label: "浅色",
    theme: {
      background: "#f8fafc",
      foreground: "#1e293b",
      cursor: "#0284c7",
      selectionBackground: "#cbd5e1",
    },
  },
  "solarized-dark": {
    label: "Solarized Dark",
    theme: {
      background: "#002b36",
      foreground: "#839496",
      cursor: "#93a1a1",
      selectionBackground: "#073642",
    },
  },
  "solarized-light": {
    label: "Solarized Light",
    theme: {
      background: "#fdf6e3",
      foreground: "#657b83",
      cursor: "#586e75",
      selectionBackground: "#eee8d5",
    },
  },
  dracula: {
    label: "Dracula",
    theme: {
      background: "#282a36",
      foreground: "#f8f8f2",
      cursor: "#f8f8f2",
      selectionBackground: "#44475a",
    },
  },
  monokai: {
    label: "Monokai",
    theme: {
      background: "#272822",
      foreground: "#f8f8f2",
      cursor: "#f8f8f2",
      selectionBackground: "#49483e",
    },
  },
};

/** 终端配色列表（含 auto），供设置弹窗渲染下拉框 */
export const TERMINAL_SCHEME_OPTIONS: { id: TerminalScheme; label: string }[] = [
  { id: "auto", label: "跟随应用主题" },
  ...(Object.keys(TERMINAL_SCHEME_DEFS) as Exclude<TerminalScheme, "auto">[]).map((id) => ({
    id,
    label: TERMINAL_SCHEME_DEFS[id].label,
  })),
];

/** xterm 主题支持的键（自定义主题 terminal 字段可用） */
const XTERM_THEME_KEYS: (keyof ITheme)[] = [
  "background",
  "foreground",
  "cursor",
  "selectionBackground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];

/** 计算终端主题：自定义主题的 terminal 字段覆盖在基础配色之上 */
export function terminalThemeFor(
  scheme: TerminalScheme,
  resolved: ResolvedTheme,
  customTheme?: ThemeFile | null,
): ITheme {
  const base =
    scheme === "auto"
      ? TERMINAL_SCHEME_DEFS[resolved === "light" ? "daylight" : "midnight"].theme
      : TERMINAL_SCHEME_DEFS[scheme].theme;
  const terminal = customTheme?.terminal;
  if (!terminal) return base;
  const out: Record<string, string> = { ...(base as Record<string, string>) };
  for (const key of XTERM_THEME_KEYS) {
    const value = terminal[key];
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  return out as ITheme;
}

export const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: "dark", label: "深色" },
  { id: "light", label: "浅色" },
  { id: "system", label: "跟随系统" },
];

/** 工作台颜色 token -> CSS 变量（自定义主题 colors 字段使用） */
const THEME_CSS_VARS: Record<string, string> = {
  bg: "--bg",
  panel: "--panel",
  panel2: "--panel-2",
  border: "--border",
  text: "--text",
  muted: "--muted",
  accent: "--accent",
  accentStrong: "--accent-strong",
  danger: "--danger",
  ok: "--ok",
  warn: "--warn",
  terminalBg: "--terminal-bg",
};

/** 在已加载的主题列表中按 id 找到可用的自定义主题（损坏的、不存在的返回 null） */
export function findCustomTheme(themes: ThemeFile[], id: string): ThemeFile | null {
  if (!id) return null;
  const found = themes.find((theme) => theme.id === id && !theme.error);
  return found ?? null;
}

/**
 * 把主题应用到文档：设置 data-theme（驱动浅色专用规则）并写入自定义主题的 CSS 变量覆盖。
 * 未指定自定义主题时清除内联变量，回退到 styles.css 的深 / 浅色变量。
 */
export function applyThemeToDocument(resolved: ResolvedTheme, customTheme: ThemeFile | null): void {
  const root = document.documentElement;
  const effective: ResolvedTheme = customTheme
    ? customTheme.base === "light"
      ? "light"
      : "dark"
    : resolved;
  root.dataset.theme = effective;
  root.style.colorScheme = effective;
  const colors = customTheme?.colors ?? {};
  for (const [token, cssVar] of Object.entries(THEME_CSS_VARS)) {
    const value = colors[token];
    if (typeof value === "string" && value.trim()) {
      root.style.setProperty(cssVar, value.trim());
    } else {
      root.style.removeProperty(cssVar);
    }
  }
}
