import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { downloadDir } from "@tauri-apps/api/path";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import * as api from "../api";
import type { Settings } from "../settings";
import type {
  LocalEntry,
  LocalListing,
  SftpEntry,
  SftpListing,
  SftpProgressEvent,
} from "../types";

interface Props {
  sessionId: string;
  /** 终端当前目录（用于「跟随终端目录」），未知时省略 */
  followPath?: string;
  /** 首次解析出用户家目录（`.` 的规范化路径）时回调，供终端展开 `cd ~` */
  onHome?: (path: string) => void;
  /** 「在终端 cd 到这里」：把 cd 命令发到终端 */
  onCdInTerminal?: (path: string) => void;
  settings: Settings;
  /** 收藏的远端目录（持久化在 state.json） */
  favorites: string[];
  onFavoritesChange: (next: string[]) => void;
  /** 是否跟随终端目录（持久化在 state.json） */
  defaultFollow: boolean;
  onFollowChange: (value: boolean) => void;
}

type SftpOp =
  | { kind: "mkdir" }
  | { kind: "rename"; entry: SftpEntry }
  | { kind: "delete"; entries: SftpEntry[] };

interface DeleteCount {
  files: number;
  dirs: number;
  truncated: boolean;
}

function joinRemote(dir: string, name: string): string {
  if (dir.endsWith("/")) return dir + name;
  return `${dir}/${name}`;
}

function joinLocal(dir: string, name: string): string {
  if (dir.endsWith("\\") || dir.endsWith("/")) return dir + name;
  return dir.includes("\\") ? `${dir}\\${name}` : `${dir}/${name}`;
}

function parentOf(dir: string): string {
  if (dir === "/" || dir === "") return "/";
  const trimmed = dir.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  if (index <= 0) return "/";
  return trimmed.slice(0, index);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

/** 把权限位（mode & 0o7777）格式化为 rwxr-xr-x 形式；首字符按 isDir 显示 d / - */
function formatMode(mode: number | null | undefined, isDir: boolean): string {
  if (mode == null) return "";
  const rwx = (bits: number) =>
    `${bits & 4 ? "r" : "-"}${bits & 2 ? "w" : "-"}${bits & 1 ? "x" : "-"}`;
  return `${isDir ? "d" : "-"}${rwx((mode >> 6) & 7)}${rwx((mode >> 3) & 7)}${rwx(mode & 7)}`;
}

function formatTime(seconds: number | null | undefined): string {
  if (!seconds) return "";
  const d = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function crumbPaths(path: string): { name: string; path: string }[] {
  if (!path || path === "/") return [{ name: "/", path: "/" }];
  const parts = path.split("/").filter(Boolean);
  const crumbs = [{ name: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ name: part, path: acc });
  }
  return crumbs;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 远端文件面板（可选双栏：左侧本地 / 右侧远端）。
 *
 * 交互：
 * - 单击选中（Ctrl 多选 / Shift 连选），双击目录进入、双击文件下载（按设置另存为或直接下载到目录）；
 * - 右键菜单：打开 / 下载 / 重命名 / 删除 / 复制路径 / 复制文件名 / 收藏目录 / 在终端 cd 到此处；
 * - 手动导航（双击目录、面包屑、收藏等）会自动暂停「跟随终端目录」，按钮变为「已暂停·恢复跟随」；
 * - 终端 cwd 指向已删除目录时，列表自动回退到上级目录；
 * - 删除目录为递归删除，确认框会先统计并显示将删除的条目数。
 */
export function SftpPanel({
  sessionId,
  followPath,
  onHome,
  onCdInTerminal,
  settings,
  favorites,
  onFavoritesChange,
  defaultFollow,
  onFollowChange,
}: Props) {
  const [path, setPath] = useState(".");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<SftpProgressEvent | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  const [follow, setFollow] = useState<boolean>(defaultFollow);
  const [paused, setPaused] = useState(false);
  const onFollowChangeRef = useRef(onFollowChange);
  onFollowChangeRef.current = onFollowChange;

  // 新建目录 / 重命名 / 删除 的小弹窗
  const [op, setOp] = useState<SftpOp | null>(null);
  const [opValue, setOpValue] = useState("");
  const [opError, setOpError] = useState<string | null>(null);
  const [opBusy, setOpBusy] = useState(false);
  const [deleteCount, setDeleteCount] = useState<DeleteCount | null>(null);
  const [deleteCounting, setDeleteCounting] = useState(false);
  const [deleteCountFailed, setDeleteCountFailed] = useState(false);
  const openedAtRef = useRef(0);

  // 右键菜单
  const [menu, setMenu] = useState<{ x: number; y: number; entry: SftpEntry | null } | null>(
    null,
  );

  // 双栏：本地文件
  const [localListing, setLocalListing] = useState<LocalListing | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localLoading, setLocalLoading] = useState(false);
  const [localSelected, setLocalSelected] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);

  const pathRef = useRef(".");
  const anchorRef = useRef<number | null>(null);
  const localPathRef = useRef<string | null>(null);
  const requestedRef = useRef<string | null>(null);
  const onHomeRef = useRef(onHome);
  onHomeRef.current = onHome;
  const onCdRef = useRef(onCdInTerminal);
  onCdRef.current = onCdInTerminal;
  const homeReportedRef = useRef(false);
  const followRef = useRef(follow);
  followRef.current = follow;
  const followPathRef = useRef(followPath);
  followPathRef.current = followPath;
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, 5000);
  }, []);

  const load = useCallback(
    async (target: string, opts?: { keepSelection?: boolean }) => {
      requestedRef.current = target;
      setLoading(true);
      try {
        let listing: SftpListing;
        try {
          listing = await api.sftpList(sessionId, target);
        } catch (err) {
          // 终端 cwd 指向已删除目录：自动回退到上级目录
          const parent = target.startsWith("/") && target !== "/" ? parentOf(target) : null;
          if (!parent) throw err;
          listing = await api.sftpList(sessionId, parent);
          showNotice(`目录不存在（可能已被删除），已回退到上级目录 ${parent}`);
        }
        pathRef.current = listing.path;
        setPath(listing.path);
        setEntries(listing.entries);
        if (!opts?.keepSelection) {
          setSelected([]);
          anchorRef.current = null;
        } else {
          setSelected((prev) => prev.filter((name) => listing.entries.some((e) => e.name === name)));
        }
        setError(null);
        if (target === "." && !homeReportedRef.current) {
          homeReportedRef.current = true;
          onHomeRef.current?.(listing.path);
        }
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [sessionId, showNotice],
  );

  /** 首次加载若直接从终端目录开始，额外解析一次家目录（供终端展开 `cd ~`） */
  const probeHome = useCallback(async () => {
    if (homeReportedRef.current) return;
    try {
      const home = await api.sftpList(sessionId, ".");
      if (!homeReportedRef.current) {
        homeReportedRef.current = true;
        onHomeRef.current?.(home.path);
      }
    } catch {
      /* 家目录探测失败不影响面板使用 */
    }
  }, [sessionId]);

  // 首次加载：跟随开启且已知终端目录时直接打开该目录，否则打开家目录（`.`）
  useEffect(() => {
    if (followRef.current && followPathRef.current) {
      void load(followPathRef.current);
      void probeHome();
    } else {
      void load(".");
    }
    // 仅在挂载 / sessionId 变化时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, probeHome]);

  // 终端目录变化时跟随切换（暂停时不动）
  useEffect(() => {
    if (!follow || paused || !followPath) return;
    if (followPath === pathRef.current || followPath === requestedRef.current) return;
    void load(followPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followPath, follow, paused]);

  /** 手动导航：跟随开启且终端目录已知时自动暂停跟随 */
  const navigate = useCallback(
    (target: string) => {
      if (followRef.current && followPathRef.current && target !== followPathRef.current) {
        setPaused(true);
      }
      void load(target);
    },
    [load],
  );

  const applyFollow = (next: boolean) => {
    setFollow(next);
    onFollowChangeRef.current(next);
  };

  const toggleFollow = () => {
    if (paused) {
      setPaused(false);
      if (!follow) applyFollow(true);
      if (followPathRef.current) void load(followPathRef.current);
      return;
    }
    if (follow) {
      applyFollow(false);
    } else {
      applyFollow(true);
      if (followPathRef.current) void load(followPathRef.current);
    }
  };
  const toggleFollowRef = useRef(toggleFollow);
  toggleFollowRef.current = toggleFollow;

  // 命令面板「切换 SFTP 跟随终端目录」：通过全局事件触发
  useEffect(() => {
    const handler = () => toggleFollowRef.current();
    window.addEventListener("ferrossh-sftp-toggle-follow", handler);
    return () => window.removeEventListener("ferrossh-sftp-toggle-follow", handler);
  }, []);

  // 传输进度
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .onSftpProgress((ev) => {
        if (ev.sessionId === sessionId) setProgress(ev);
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sessionId]);

  const uploadPaths = useCallback(
    async (localPaths: string[], targetDir: string) => {
      let uploaded = 0;
      for (const localPath of localPaths) {
        const name = localPath.split(/[\\/]/).pop() ?? "file";
        try {
          await api.sftpUpload(sessionId, localPath, joinRemote(targetDir, name));
          uploaded += 1;
          setError(null);
        } catch (err) {
          setError(`上传 ${name} 失败：${String(err)}`);
        }
      }
      if (uploaded > 0) showNotice(`已上传 ${uploaded} 个文件到 ${targetDir}`);
      await load(targetDir, { keepSelection: true });
    },
    [sessionId, load, showNotice],
  );

  // 拖拽本地文件到窗口上传到当前目录
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "drop") {
          setDragging(false);
          if (payload.paths.length > 0) void uploadPaths(payload.paths, pathRef.current);
        } else {
          setDragging(false);
        }
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch(() => {
        /* 非 Tauri 环境忽略 */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [uploadPaths]);

  const pickAndUpload = async () => {
    try {
      const picked = await open({ multiple: true, title: "选择要上传的文件" });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      await uploadPaths(paths, pathRef.current);
    } catch (err) {
      setError(String(err));
    }
  };

  const download = async (entry: SftpEntry) => {
    try {
      const remote = joinRemote(pathRef.current, entry.name);
      let target: string | null;
      if (settings.downloadMode === "dir") {
        let dir = settings.downloadDir.trim();
        if (!dir) dir = await downloadDir();
        if (!dir) throw new Error("未找到下载目录，请在设置中指定下载目录");
        target = joinLocal(dir, entry.name);
      } else {
        target = await save({ defaultPath: entry.name });
        if (!target) return;
      }
      await api.sftpDownload(sessionId, remote, target);
      setError(null);
      showNotice(`已下载 ${entry.name} 到 ${target}`);
    } catch (err) {
      setError(`下载 ${entry.name} 失败：${String(err)}`);
    }
  };

  const copy = async (text: string, label: string) => {
    const ok = await copyText(text);
    showNotice(ok ? `已复制${label}：${text}` : `复制失败：${text}`);
  };

  const toggleFavorite = (target: string) => {
    const next = favorites.includes(target)
      ? favorites.filter((item) => item !== target)
      : [...favorites, target];
    onFavoritesChange(next);
  };

  // ---------- 双栏：本地文件 ----------
  const loadLocal = useCallback(async (target: string | null) => {
    setLocalLoading(true);
    try {
      const listing = await api.localListDir(target);
      localPathRef.current = listing.path;
      setLocalListing(listing);
      setLocalError(null);
      setLocalSelected(null);
    } catch (err) {
      setLocalError(String(err));
    } finally {
      setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    if (settings.sftpDualPane) void loadLocal(localPathRef.current);
  }, [settings.sftpDualPane, loadLocal]);

  const uploadLocalEntry = async (entry: LocalEntry) => {
    const base = localListing?.path;
    if (!base || entry.isDir) return;
    setLocalBusy(true);
    try {
      await api.sftpUpload(
        sessionId,
        joinLocal(base, entry.name),
        joinRemote(pathRef.current, entry.name),
      );
      setError(null);
      showNotice(`已上传 ${entry.name} 到 ${pathRef.current}`);
      await load(pathRef.current, { keepSelection: true });
    } catch (err) {
      setError(`上传 ${entry.name} 失败：${String(err)}`);
    } finally {
      setLocalBusy(false);
    }
  };

  const uploadSelectedLocal = async () => {
    if (!localListing || !localSelected) return;
    const entry = localListing.entries.find((e) => e.name === localSelected);
    if (entry) await uploadLocalEntry(entry);
  };

  // ---------- 右键菜单：点击外部 / Esc 关闭 ----------
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const visibleEntries = useMemo(
    () =>
      settings.sftpShowHidden ? entries : entries.filter((entry) => !entry.name.startsWith(".")),
    [entries, settings.sftpShowHidden],
  );

  const visibleLocalEntries = useMemo(() => {
    const list = localListing?.entries ?? [];
    return settings.sftpShowHidden ? list : list.filter((entry) => !entry.name.startsWith("."));
  }, [localListing, settings.sftpShowHidden]);

  // ---------- 弹窗操作 ----------
  const openOp = (next: SftpOp) => {
    openedAtRef.current = Date.now();
    setMenu(null);
    setOp(next);
    setOpError(null);
    setOpBusy(false);
    setDeleteCount(null);
    setDeleteCounting(false);
    setDeleteCountFailed(false);
    if (next.kind === "rename") {
      setOpValue(next.entry.name);
    } else if (next.kind === "mkdir") {
      setOpValue("");
    } else {
      const dirs = next.entries.filter((entry) => entry.isDir);
      if (dirs.length === 0) return;
      const basePath = pathRef.current;
      setDeleteCounting(true);
      void (async () => {
        try {
          // 选中的普通文件也要计入总数，再递归统计各目录内容
          let files = next.entries.filter((entry) => !entry.isDir).length;
          let dirCount = 0;
          let truncated = false;
          const walk = async (dirPath: string, depth: number): Promise<void> => {
            if (truncated || depth > 8 || files + dirCount > 3000) {
              truncated = true;
              return;
            }
            const listing = await api.sftpList(sessionId, dirPath);
            for (const item of listing.entries) {
              if (item.name === "." || item.name === "..") continue;
              if (files + dirCount > 3000) {
                truncated = true;
                return;
              }
              if (item.isDir) {
                dirCount += 1;
                await walk(joinRemote(dirPath, item.name), depth + 1);
              } else {
                files += 1;
              }
            }
          };
          for (const dir of dirs) {
            if (truncated) break;
            dirCount += 1;
            await walk(joinRemote(basePath, dir.name), 1);
          }
          setDeleteCount({ files, dirs: dirCount, truncated });
        } catch {
          setDeleteCountFailed(true);
        } finally {
          setDeleteCounting(false);
        }
      })();
    }
  };

  const closeOp = () => {
    // 刚打开的 350ms 内忽略遮罩点击，避免双击行内按钮时「打开即被关掉」
    if (opBusy || Date.now() - openedAtRef.current < 350) return;
    setOp(null);
    setOpError(null);
  };

  const submitOp = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!op || opBusy) return;

    if (op.kind === "delete") {
      setOpBusy(true);
      let removed = 0;
      try {
        for (const entry of op.entries) {
          const remote = joinRemote(pathRef.current, entry.name);
          removed += await api.sftpDeleteRecursive(sessionId, remote);
        }
        setOp(null);
        setError(null);
        showNotice(`已删除 ${removed} 项`);
        await load(pathRef.current, { keepSelection: true });
      } catch (err) {
        setOpError(String(err));
      } finally {
        setOpBusy(false);
      }
      return;
    }

    const name = opValue.trim();
    if (!name) {
      setOpError("名称不能为空");
      return;
    }
    if (name.includes("/") || name === "." || name === "..") {
      setOpError("名称不能包含 / 或为 . / ..");
      return;
    }

    setOpBusy(true);
    try {
      if (op.kind === "mkdir") {
        await api.sftpMkdir(sessionId, joinRemote(pathRef.current, name));
      } else {
        if (name === op.entry.name) {
          setOp(null);
          return;
        }
        await api.sftpRename(
          sessionId,
          joinRemote(pathRef.current, op.entry.name),
          joinRemote(pathRef.current, name),
        );
      }
      setOp(null);
      setError(null);
      await load(pathRef.current, { keepSelection: true });
    } catch (err) {
      setOpError(String(err));
    } finally {
      setOpBusy(false);
    }
  };

  // ---------- 行交互 ----------
  const handleRowClick = (
    event: ReactMouseEvent,
    entry: SftpEntry,
    index: number,
  ) => {
    if (event.shiftKey && anchorRef.current !== null) {
      const start = Math.min(anchorRef.current, index);
      const end = Math.max(anchorRef.current, index);
      setSelected(visibleEntries.slice(start, end + 1).map((item) => item.name));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      setSelected((prev) =>
        prev.includes(entry.name)
          ? prev.filter((name) => name !== entry.name)
          : [...prev, entry.name],
      );
      anchorRef.current = index;
      return;
    }
    setSelected([entry.name]);
    anchorRef.current = index;
  };

  const handleRowDoubleClick = (entry: SftpEntry) => {
    if (entry.isDir) navigate(joinRemote(pathRef.current, entry.name));
    else void download(entry);
  };

  const openMenu = (event: ReactMouseEvent, entry: SftpEntry | null) => {
    event.preventDefault();
    event.stopPropagation();
    if (entry && !selected.includes(entry.name)) {
      setSelected([entry.name]);
      const index = visibleEntries.findIndex((item) => item.name === entry.name);
      anchorRef.current = index >= 0 ? index : null;
    }
    const cx = Number.isFinite(event.clientX) ? event.clientX : 120;
    const cy = Number.isFinite(event.clientY) ? event.clientY : 160;
    const x = Math.min(cx, Math.max(4, window.innerWidth - 210));
    const y = Math.min(cy, Math.max(4, window.innerHeight - 300));
    setMenu({ x: Math.max(4, x), y: Math.max(4, y), entry });
  };

  const cdInTerminal = (target: string) => {
    setPaused(false);
    onCdRef.current?.(target);
  };

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : null;

  const crumbs = crumbPaths(path);
  const isFav = favorites.includes(path);
  const hasDirs = op?.kind === "delete" && op.entries.some((entry) => entry.isDir);

  const renderMenu = () => {
    if (!menu) return null;
    const entry = menu.entry;
    if (!entry) {
      return (
        <div
          className="sftp-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              openOp({ kind: "mkdir" });
            }}
          >
            新建目录
          </button>
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              void pickAndUpload();
            }}
          >
            上传文件到此处
          </button>
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              void load(pathRef.current, { keepSelection: true });
            }}
          >
            刷新
          </button>
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              cdInTerminal(pathRef.current);
            }}
          >
            在终端 cd 到此处
          </button>
          <div className="sftp-menu-sep" />
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              void copy(pathRef.current, "当前路径");
            }}
          >
            复制当前路径
          </button>
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              toggleFavorite(pathRef.current);
            }}
          >
            {isFav ? "取消收藏当前目录" : "收藏当前目录"}
          </button>
        </div>
      );
    }

    const batch = selected.length > 1 && selected.includes(entry.name);
    const targetEntries = batch
      ? visibleEntries.filter((item) => selected.includes(item.name))
      : [entry];
    const remote = joinRemote(pathRef.current, entry.name);
    return (
      <div
        className="sftp-menu"
        role="menu"
        style={{ left: menu.x, top: menu.y }}
        onMouseDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        {entry.isDir ? (
          <>
            <button
              className="sftp-menu-item"
              onClick={() => {
                setMenu(null);
                navigate(remote);
              }}
            >
              打开
            </button>
            <button
              className="sftp-menu-item"
              onClick={() => {
                setMenu(null);
                cdInTerminal(remote);
              }}
            >
              在终端 cd 到此处
            </button>
          </>
        ) : (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              void download(entry);
            }}
          >
            下载
          </button>
        )}
        <button
          className="sftp-menu-item"
          disabled={batch}
          onClick={() => {
            setMenu(null);
            openOp({ kind: "rename", entry });
          }}
        >
          重命名
        </button>
        <button
          className="sftp-menu-item danger"
          onClick={() => {
            setMenu(null);
            openOp({ kind: "delete", entries: targetEntries });
          }}
        >
          {batch ? `删除所选 (${targetEntries.length})` : "删除"}
        </button>
        <div className="sftp-menu-sep" />
        <button
          className="sftp-menu-item"
          onClick={() => {
            setMenu(null);
            void copy(remote, "路径");
          }}
        >
          复制路径
        </button>
        <button
          className="sftp-menu-item"
          onClick={() => {
            setMenu(null);
            void copy(entry.name, "文件名");
          }}
        >
          复制文件名
        </button>
        {entry.isDir && (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              toggleFavorite(remote);
            }}
          >
            {favorites.includes(remote) ? "取消收藏此目录" : "收藏此目录"}
          </button>
        )}
      </div>
    );
  };

  const renderRemote = () => (
    <section className="sftp-side remote">
      <div className="sftp-header">
        <span className="sftp-title">SFTP 文件</span>
        <div className="sftp-actions">
          <button
            className="sftp-btn"
            onClick={() => void load(pathRef.current, { keepSelection: true })}
            disabled={loading}
          >
            {loading ? "加载中" : "刷新"}
          </button>
          <button
            className={`sftp-btn ${paused ? "paused" : follow ? "active" : ""}`}
            title={
              paused
                ? "手动导航已暂停跟随，点击恢复到终端当前目录"
                : follow
                  ? "跟随终端目录：已开启（终端 cd 后自动切换到对应目录）"
                  : "跟随终端目录：已关闭（点击开启）"
            }
            aria-pressed={follow && !paused}
            onClick={toggleFollow}
          >
            {paused ? "已暂停·恢复跟随" : "跟随"}
          </button>
          <button className="sftp-btn" onClick={() => openOp({ kind: "mkdir" })}>
            新建目录
          </button>
          <button className="sftp-btn primary" onClick={() => void pickAndUpload()}>
            上传
          </button>
        </div>
      </div>

      <div className="sftp-path-row">
        <div className="sftp-path sftp-crumbs" title={path}>
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className="crumb-wrap">
              {index > 0 && <span className="crumb-sep">/</span>}
              <button
                type="button"
                className="crumb"
                title={crumb.path}
                onClick={() => {
                  if (crumb.path !== path) navigate(crumb.path);
                }}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </div>
        <button
          type="button"
          className={`sftp-fav-star ${isFav ? "active" : ""}`}
          title={isFav ? "取消收藏当前目录" : "收藏当前目录"}
          aria-label={isFav ? "取消收藏当前目录" : "收藏当前目录"}
          aria-pressed={isFav}
          onClick={() => toggleFavorite(path)}
        >
          {isFav ? "★" : "☆"}
        </button>
        <select
          className="sftp-fav-select"
          aria-label="收藏目录"
          value=""
          title="收藏的目录"
          onChange={(event) => {
            const target = event.target.value;
            if (target) navigate(target);
          }}
        >
          <option value="">收藏夹</option>
          {favorites.map((fav) => (
            <option key={fav} value={fav}>
              {fav}
            </option>
          ))}
        </select>
      </div>

      <div className="sftp-tools">
        <button
          type="button"
          className="sftp-btn"
          title="在终端 cd 到当前目录（终端与 SFTP 双向同步）"
          onClick={() => cdInTerminal(path)}
        >
          cd 到这里
        </button>
        {selected.length > 1 && (
          <button
            type="button"
            className="sftp-btn danger sftp-batch"
            onClick={() =>
              openOp({
                kind: "delete",
                entries: visibleEntries.filter((entry) => selected.includes(entry.name)),
              })
            }
          >
            删除所选 ({selected.length})
          </button>
        )}
        {selected.length === 1 && (
          <button
            type="button"
            className="sftp-btn"
            title="复制选中项的完整路径"
            onClick={() => {
              const entry = visibleEntries.find((item) => item.name === selected[0]);
              if (entry) void copy(joinRemote(pathRef.current, entry.name), "路径");
            }}
          >
            复制路径
          </button>
        )}
      </div>

      {error && <div className="sftp-error">{error}</div>}
      {notice && <div className="sftp-notice">{notice}</div>}

      <div
        className="sftp-list remote-list"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setSelected([]);
            anchorRef.current = null;
          }
        }}
        onContextMenu={(event) => openMenu(event, null)}
      >
        {path !== "/" && (
          <div
            className="sftp-row dir"
            title="双击返回上级目录"
            onClick={() => {
              setSelected([]);
              anchorRef.current = null;
            }}
            onDoubleClick={() => navigate(parentOf(path))}
            onContextMenu={(event) => openMenu(event, null)}
          >
            <span className="sftp-kind">DIR</span>
            <span className="sftp-name">..</span>
          </div>
        )}

        {visibleEntries.map((entry, index) => (
          <div
            key={entry.name}
            className={`sftp-row ${entry.isDir ? "dir" : "file"} ${
              selected.includes(entry.name) ? "selected" : ""
            }`}
            title={`${entry.name}（单击选中，双击${entry.isDir ? "进入" : "下载"}，右键更多操作）`}
            onClick={(event) => handleRowClick(event, entry, index)}
            onDoubleClick={() => handleRowDoubleClick(entry)}
            onContextMenu={(event) => openMenu(event, entry)}
          >
            <span className="sftp-kind">{entry.isDir ? "DIR" : "FILE"}</span>
            <span className="sftp-name">{entry.name}</span>
            <span className="sftp-perm" title="权限">
              {formatMode(entry.mode, entry.isDir)}
            </span>
            <span className="sftp-time" title="修改时间">
              {formatTime(entry.modified)}
            </span>
            {!entry.isDir && <span className="sftp-size">{formatSize(entry.size)}</span>}
            {!entry.isDir && (
              <button
                className="sftp-dl"
                title="下载"
                onClick={(event) => {
                  event.stopPropagation();
                  void download(entry);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                ↓
              </button>
            )}
            <button
              className="sftp-dl"
              title="重命名"
              aria-label={`重命名 ${entry.name}`}
              onClick={(event) => {
                event.stopPropagation();
                openOp({ kind: "rename", entry });
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              ✎
            </button>
            <button
              className="sftp-dl danger"
              title={entry.isDir ? "删除目录（递归删除）" : "删除文件"}
              aria-label={`删除 ${entry.name}`}
              onClick={(event) => {
                event.stopPropagation();
                openOp({ kind: "delete", entries: [entry] });
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              ×
            </button>
          </div>
        ))}

        {!loading && visibleEntries.length === 0 && !error && (
          <div className="sftp-empty">
            {entries.length > 0 ? "仅包含隐藏文件（可在设置中开启显示隐藏文件）" : "空目录"}
          </div>
        )}
      </div>

      {progress && (
        <div className="sftp-progress">
          <div className="sftp-progress-label">
            <span>
              {progress.direction === "upload" ? "上传" : "下载"} {progress.name}
            </span>
            <span>{percent !== null ? `${percent}%` : formatSize(progress.done)}</span>
          </div>
          <div className="sftp-progress-track">
            <div className="sftp-progress-fill" style={{ width: `${percent ?? 100}%` }} />
          </div>
        </div>
      )}

      <div className="sftp-drop-hint">
        双击目录进入 · 双击文件下载 · 右键更多操作 · 可拖入本地文件上传
      </div>
    </section>
  );

  const renderLocal = () => (
    <section className="sftp-side local">
      <div className="sftp-header">
        <span className="sftp-title">本地文件</span>
        <div className="sftp-actions">
          <button
            className="sftp-btn"
            onClick={() => void loadLocal(localPathRef.current)}
            disabled={localLoading}
          >
            {localLoading ? "加载中" : "刷新"}
          </button>
          <button
            className="sftp-btn primary"
            disabled={!localSelected || localBusy}
            title={
              localSelected ? "上传选中的本地文件到远端当前目录" : "先在本地列表选中一个文件"
            }
            onClick={() => void uploadSelectedLocal()}
          >
            {localBusy ? "上传中…" : "上传"}
          </button>
        </div>
      </div>
      <div className="sftp-path local-path" title={localListing?.path ?? ""}>
        {localListing?.path ?? "…"}
      </div>
      {localError && <div className="sftp-error">{localError}</div>}
      <div className="sftp-list local-list">
        {localListing?.parent && (
          <div
            className="sftp-row dir"
            title="双击返回上级目录"
            onClick={() => setLocalSelected(null)}
            onDoubleClick={() => void loadLocal(localListing.parent)}
          >
            <span className="sftp-kind">DIR</span>
            <span className="sftp-name">..</span>
          </div>
        )}
        {visibleLocalEntries.map((entry) => (
          <div
            key={entry.name}
            className={`sftp-row ${entry.isDir ? "dir" : "file"} ${
              localSelected === entry.name ? "selected" : ""
            }`}
            title={`${entry.name}（双击${entry.isDir ? "进入目录" : "上传到远端当前目录"}）`}
            onClick={() => setLocalSelected(entry.name)}
            onDoubleClick={() => {
              if (entry.isDir) {
                const base = localListing?.path;
                if (base) void loadLocal(joinLocal(base, entry.name));
              } else {
                void uploadLocalEntry(entry);
              }
            }}
          >
            <span className="sftp-kind">{entry.isDir ? "DIR" : "FILE"}</span>
            <span className="sftp-name">{entry.name}</span>
            <span className="sftp-time">{formatTime(entry.modified)}</span>
            {!entry.isDir && <span className="sftp-size">{formatSize(entry.size)}</span>}
          </div>
        ))}
        {!localLoading && localListing && visibleLocalEntries.length === 0 && (
          <div className="sftp-empty">空目录</div>
        )}
      </div>
      <div className="sftp-drop-hint">双击本地文件上传到远端当前目录</div>
    </section>
  );

  return (
    <aside
      className={`sftp-panel ${dragging ? "dragging" : ""} ${settings.sftpDualPane ? "dual" : ""}`}
    >
      <div className="sftp-body">
        {settings.sftpDualPane && renderLocal()}
        {renderRemote()}
      </div>

      {renderMenu()}

      {op && (
        <div className="sftp-op-backdrop" onClick={closeOp}>
          {op.kind === "delete" ? (
            <div className="sftp-op" onClick={(e) => e.stopPropagation()}>
              <div className="sftp-op-title">
                {op.entries.length > 1
                  ? `删除 ${op.entries.length} 项`
                  : `删除${op.entries[0].isDir ? "目录" : "文件"}`}
              </div>
              <div className="sftp-op-text">
                {op.entries.length === 1 ? (
                  <>
                    确定删除 <span className="mono">{op.entries[0].name}</span> 吗？
                  </>
                ) : (
                  <>
                    确定删除选中的 {op.entries.length} 项（
                    <span className="mono">
                      {op.entries
                        .slice(0, 3)
                        .map((entry) => entry.name)
                        .join("、")}
                      {op.entries.length > 3 ? " 等" : ""}
                    </span>
                    ）吗？
                  </>
                )}
                {hasDirs
                  ? " 目录将被递归删除，其中所有内容都会一并删除且无法恢复。"
                  : " 删除后无法恢复。"}
              </div>
              {hasDirs && (
                <div className="sftp-op-count">
                  {deleteCounting
                    ? "正在统计目录中的条目数…"
                    : deleteCountFailed
                      ? "无法统计目录内容（仍可继续递归删除）"
                      : deleteCount
                        ? `将递归删除共 ${deleteCount.files + deleteCount.dirs} 项（${deleteCount.dirs} 个目录、${deleteCount.files} 个文件）${
                            deleteCount.truncated ? "（数量较多，统计已截断）" : ""
                          }`
                        : ""}
                </div>
              )}
              {opError && <div className="sftp-error">{opError}</div>}
              <div className="sftp-op-actions">
                <button className="sftp-btn" onClick={closeOp} disabled={opBusy}>
                  取消
                </button>
                <button
                  className="sftp-btn danger"
                  onClick={() => void submitOp()}
                  disabled={opBusy || (hasDirs && deleteCounting)}
                >
                  {opBusy ? "删除中…" : "删除"}
                </button>
              </div>
            </div>
          ) : (
            <form className="sftp-op" onClick={(e) => e.stopPropagation()} onSubmit={submitOp}>
              <div className="sftp-op-title">
                {op.kind === "mkdir" ? "新建目录" : `重命名 ${op.entry.name}`}
              </div>
              <input
                className="sftp-op-input"
                autoFocus
                value={opValue}
                placeholder="名称"
                onChange={(e) => setOpValue(e.target.value)}
              />
              {opError && <div className="sftp-error">{opError}</div>}
              <div className="sftp-op-actions">
                <button type="button" className="sftp-btn" onClick={closeOp} disabled={opBusy}>
                  取消
                </button>
                <button
                  type="submit"
                  className="sftp-btn primary"
                  disabled={opBusy || !opValue.trim()}
                >
                  {opBusy ? "处理中…" : "确定"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </aside>
  );
}
