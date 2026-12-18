/**
 * 远端目录跟踪用的纯函数：路径规范化、`cd` 命令解析、OSC 7 序列解析。
 * 不依赖 DOM / xterm，便于单元推理与复用。
 */

/** 规范化远端绝对路径：折叠重复的 `/`、`.`、`..` */
export function normalizeRemotePath(path: string): string {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0) parts.pop();
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (absolute) return `/${joined}`;
  return joined || ".";
}

/**
 * 从用户键入的一行命令里解析 `cd` 的目标目录。
 *
 * 只处理可静态判定的写法：
 * - `cd` / `cd ~` / `cd ~/xxx` → 家目录（`home` 未知时返回 null）
 * - `cd /abs` / `cd rel` / `cd ..` / `cd "带 空格"` → 规范化后的绝对路径
 * - `cd /tmp && ls` → 只取第一条命令的目录
 * 含变量 / 通配 / 转义 / `cd -` 等无法静态判定的写法返回 null（保持原目录）。
 */
export function resolveCdTarget(
  line: string,
  cwd: string | null,
  home: string | null,
): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const first = trimmed.split(/&&|\|\||;|\|/)[0].trim();
  const match = /^cd(?:\s+(.*))?$/.exec(first);
  if (!match) return null;

  let arg = (match[1] ?? "").trim();
  if (!arg) {
    // `cd` 无参数 → 家目录
    return home ? normalizeRemotePath(home) : null;
  }
  if (
    arg.length >= 2 &&
    ((arg.startsWith('"') && arg.endsWith('"')) ||
      (arg.startsWith("'") && arg.endsWith("'")))
  ) {
    arg = arg.slice(1, -1);
    if (!arg) return null;
  }
  if (arg === "-") return null;
  if (/[$`*?\\\t]/.test(arg)) return null;

  if (arg === "~" || arg.startsWith("~/")) {
    if (!home) return null;
    const base = home.replace(/\/+$/, "") || "/";
    return normalizeRemotePath(arg === "~" ? base : `${base}/${arg.slice(2)}`);
  }
  if (arg.startsWith("/")) return normalizeRemotePath(arg);
  if (!cwd) return null;
  const base = cwd.replace(/\/+$/, "");
  return normalizeRemotePath(`${base}/${arg}`);
}

/**
 * 解析 OSC 7（`ESC ] 7 ; file://host/path BEL`）负载里的绝对路径。
 * 负载形如 `file://demo-host/home/demo`，路径部分可能经过百分号编码。
 */
export function parseOsc7(data: string): string | null {
  const idx = data.indexOf("file://");
  if (idx < 0) return null;
  const rest = data.slice(idx + "file://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return null;
  let path = rest.slice(slash);
  try {
    path = decodeURIComponent(path);
  } catch {
    /* 保留原样 */
  }
  if (!path.startsWith("/")) return null;
  return normalizeRemotePath(path);
}
