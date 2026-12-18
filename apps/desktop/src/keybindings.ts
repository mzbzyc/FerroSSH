import type { Keybinding } from "./config";

/** 快捷键求值上下文（`when` 条件支持这些名字，可用 `!` 取反、`&&` 连接） */
export interface KeyContext {
  terminal: boolean;
  input: boolean;
  sftp: boolean;
  sidebar: boolean;
  connected: boolean;
}

/**
 * 默认快捷键（VS Code 风格）。
 * 注意终端占用了大量 Ctrl 组合键：涉及字符键的全局绑定都带 `!terminal` 条件，避免抢走 Shell 输入。
 */
export const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: "ctrl+shift+p", command: "view.commandPalette" },
  { key: "f1", command: "view.commandPalette" },
  { key: "ctrl+k", command: "session.quickOpen", when: "!terminal && !input" },
  { key: "ctrl+,", command: "view.openSettings", when: "!terminal" },
  { key: "ctrl+w", command: "terminal.closeTab", when: "!terminal && !input" },
  { key: "ctrl+tab", command: "terminal.nextTab" },
  { key: "ctrl+shift+tab", command: "terminal.prevTab" },
  { key: "ctrl+shift+c", command: "terminal.copy" },
  { key: "ctrl+shift+v", command: "terminal.paste" },
  { key: "ctrl+shift+f", command: "terminal.find" },
  { key: "ctrl+=", command: "terminal.fontIncrease" },
  { key: "ctrl+shift+=", command: "terminal.fontIncrease" },
  { key: "ctrl+-", command: "terminal.fontDecrease" },
  { key: "ctrl+0", command: "terminal.fontReset" },
];

/** 规范化键名组合：小写、修饰键顺序 ctrl+alt+shift+meta、别名归一 */
export function normalizeKeyCombo(raw: string): string {
  const parts = raw
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  let key = parts[parts.length - 1];
  const mods = new Set(
    parts.slice(0, -1).map((mod) => {
      if (mod === "control") return "ctrl";
      if (mod === "cmd" || mod === "command" || mod === "win" || mod === "super") return "meta";
      if (mod === "option") return "alt";
      return mod;
    }),
  );
  if (key === "+") key = "=";
  else if (key === "_") key = "-";
  else if (key === "escape") key = "esc";
  else if (key === " ") key = "space";
  const out: string[] = [];
  if (mods.has("ctrl")) out.push("ctrl");
  if (mods.has("alt")) out.push("alt");
  if (mods.has("shift")) out.push("shift");
  if (mods.has("meta")) out.push("meta");
  out.push(key);
  return out.join("+");
}

/** 从键盘事件得到规范化组合串；只按了修饰键时返回空串 */
export function comboFromEvent(event: KeyboardEvent): string {
  const rawKey = event.key;
  if (
    !rawKey ||
    rawKey === "Control" ||
    rawKey === "Shift" ||
    rawKey === "Alt" ||
    rawKey === "Meta" ||
    rawKey === "OS"
  ) {
    return "";
  }
  let key = rawKey.toLowerCase();
  if (key === " ") key = "space";
  else if (key === "escape") key = "esc";
  else if (key === "arrowup") key = "up";
  else if (key === "arrowdown") key = "down";
  else if (key === "arrowleft") key = "left";
  else if (key === "arrowright") key = "right";
  else if (key === "delete") key = "del";
  else if (key === "+") key = "=";
  else if (key === "_") key = "-";
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  if (event.metaKey) parts.push("meta");
  parts.push(key);
  return parts.join("+");
}

/** 把 keybindings.json 的原始值归一化为合法绑定列表（忽略格式错误的项） */
export function normalizeBindings(raw: unknown): Keybinding[] {
  if (!Array.isArray(raw)) return [];
  const out: Keybinding[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === "string" ? normalizeKeyCombo(rec.key) : "";
    const command = typeof rec.command === "string" ? rec.command.trim() : "";
    if (!key || !command) continue;
    const when = typeof rec.when === "string" ? rec.when.trim() : "";
    out.push(when ? { key, command, when } : { key, command });
  }
  return out;
}

/** 求值 `when` 条件；空条件视为恒真 */
export function evalWhen(when: string | undefined, ctx: KeyContext): boolean {
  if (!when || !when.trim()) return true;
  return when.split("&&").every((token) => {
    let term = token.trim();
    if (!term) return true;
    let negate = false;
    if (term.startsWith("!")) {
      negate = true;
      term = term.slice(1).trim();
    }
    let value = false;
    switch (term) {
      case "terminal":
        value = ctx.terminal;
        break;
      case "input":
        value = ctx.input;
        break;
      case "sftp":
        value = ctx.sftp;
        break;
      case "sidebar":
        value = ctx.sidebar;
        break;
      case "connected":
        value = ctx.connected;
        break;
      default:
        value = false;
    }
    return negate ? !value : value;
  });
}

/** 根据当前焦点位置与连接状态计算快捷键上下文 */
export function getKeyContext(connected: boolean): KeyContext {
  const el = document.activeElement as HTMLElement | null;
  const input =
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable);
  const terminal =
    !!el && typeof el.closest === "function" && !!el.closest(".xterm, .terminal-host");
  const sftp = !!el && typeof el.closest === "function" && !!el.closest(".sftp-panel");
  const sidebar = !!el && typeof el.closest === "function" && !!el.closest(".sidebar");
  return { terminal, input, sftp, sidebar, connected };
}

/** 查找与组合串匹配的绑定：自定义绑定后出现者优先，覆盖默认绑定 */
export function matchBinding(
  combo: string,
  ctx: KeyContext,
  userBindings: Keybinding[],
): Keybinding | null {
  const all = [...DEFAULT_KEYBINDINGS, ...userBindings];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const binding = all[i];
    if (binding.key === combo && evalWhen(binding.when, ctx)) return binding;
  }
  return null;
}

/** 把组合串格式化为展示文本（Ctrl+Shift+P） */
export function displayCombo(combo: string): string {
  return combo
    .split("+")
    .map((part) => {
      if (part === "ctrl") return "Ctrl";
      if (part === "alt") return "Alt";
      if (part === "shift") return "Shift";
      if (part === "meta") return "Meta";
      if (part === "esc") return "Esc";
      if (part === "tab") return "Tab";
      if (part === "space") return "Space";
      if (part.length === 1) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join("+");
}

/** 某个命令的默认绑定（用于快捷键弹窗显示与重置） */
export function defaultBindingFor(command: string): Keybinding | null {
  return DEFAULT_KEYBINDINGS.find((binding) => binding.command === command) ?? null;
}
