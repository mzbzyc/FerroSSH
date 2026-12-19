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
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconClose,
  IconDownload,
  IconEdit,
  IconFile,
  IconFolder,
  IconReset,
} from "./Icon";
import { Menu } from "./Menu";
import {
  sortSftpEntries,
  type SftpSortDir,
  type SftpSortKey,
} from "../sftpSort";
import {
  createTransferTask,
  nextQueuedTask,
  planTransfers,
  summarizeTransfers,
  type ConflictPolicy,
  type TransferDirection,
  type TransferPlanItem,
  type TransferTask,
} from "../transferQueue";
import { collectUploadTree } from "../uploadTree";
import { collectDownloadTree } from "../downloadTree";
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
  | { kind: "delete"; entries: SftpEntry[] }
  | { kind: "local-mkdir" }
  | { kind: "local-delete"; entries: LocalEntry[] };

interface DeleteCount {
  files: number;
  dirs: number;
  truncated: boolean;
}

function joinRemote(dir: string, name: string): string {
  if (dir.endsWith("/")) return dir + name;
  return `${dir}/${name}`;
}

/** 文件列表排序条：名称 / 大小 / 时间，点击同一项切换升序 / 降序 */
function SortBar({
  sortKey,
  sortDir,
  onChange,
}: {
  sortKey: SftpSortKey;
  sortDir: SftpSortDir;
  onChange: (key: SftpSortKey, dir: SftpSortDir) => void;
}) {
  const options: { key: SftpSortKey; label: string }[] = [
    { key: "name", label: "名称" },
    { key: "size", label: "大小" },
    { key: "modified", label: "时间" },
  ];
  return (
    <div className="sftp-sort-bar" role="group" aria-label="文件排序">
      {options.map((option) => {
        const active = sortKey === option.key;
        return (
          <button
            key={option.key}
            type="button"
            className={`sftp-sort-btn ${active ? "active" : ""}`}
            aria-pressed={active}
            title={
              active
                ? `按${option.label}${sortDir === "asc" ? "升序" : "降序"}，点击切换方向`
                : `按${option.label}排序`
            }
            onClick={() => {
              if (active) {
                onChange(option.key, sortDir === "asc" ? "desc" : "asc");
              } else {
                onChange(option.key, option.key === "name" ? "asc" : "desc");
              }
            }}
          >
            {option.label}
            {active && (sortDir === "asc" ? " ↑" : " ↓")}
          </button>
        );
      })}
    </div>
  );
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
  // U14：传输中心（队列 + 进度汇总）
  const [transfers, setTransfers] = useState<TransferTask[]>([]);
  const [queueOpen, setQueueOpen] = useState(true);
  /** 待用户确认的同名文件冲突批次（策略为「每次询问」时） */
  const [conflict, setConflict] = useState<{
    direction: TransferDirection;
    items: TransferPlanItem[];
    existing: string[];
    /** 传输前需要创建的目录数（上传为远端目录，下载为本地目录） */
    dirCount: number;
    /** 传输前准备动作（创建目录，已存在时忽略错误） */
    prepare?: () => Promise<void>;
    reload: () => Promise<void> | void;
  } | null>(null);
  const transfersRef = useRef<TransferTask[]>([]);
  const runningRef = useRef(false);
  const runningIdRef = useRef<string | null>(null);
  const resolversRef = useRef(new Map<string, (task: TransferTask) => void>());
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
  const [localSelected, setLocalSelected] = useState<string[]>([]);
  const [localBusy, setLocalBusy] = useState(false);
  const [localMenu, setLocalMenu] = useState<{
    x: number;
    y: number;
    entry: LocalEntry | null;
  } | null>(null);
  const localAnchorRef = useRef<number | null>(null);

  const pathRef = useRef(".");
  const anchorRef = useRef<number | null>(null);
  const localPathRef = useRef<string | null>(null);
  const requestedRef = useRef<string | null>(null);
  /** 远端家目录（用于路径输入框展开 `~`）；首次以 "." 打开时记录 */
  const homeRef = useRef<string | null>(null);
  const [editingPath, setEditingPath] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const [sortKey, setSortKey] = useState<SftpSortKey>("name");
  const [sortDir, setSortDir] = useState<SftpSortDir>("asc");
  const [localSortKey, setLocalSortKey] = useState<SftpSortKey>("name");
  const [localSortDir, setLocalSortDir] = useState<SftpSortDir>("asc");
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
          homeRef.current = listing.path;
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

  // U26：路径输入框（Ctrl+L / 编辑按钮），支持 `~` 展开与粘贴路径后回车直达
  const startEditPath = useCallback(() => {
    setPathInput(pathRef.current);
    setEditingPath(true);
    window.requestAnimationFrame(() => {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    });
  }, []);

  const submitPath = () => {
    const raw = pathInput.trim();
    setEditingPath(false);
    if (!raw) return;
    let target = raw;
    if (raw === "~" || raw.startsWith("~/")) {
      const home = homeRef.current;
      if (!home) {
        setError("无法解析 ~：尚未获取远端家目录，请使用绝对路径");
        return;
      }
      target = raw === "~" ? home : joinRemote(home, raw.slice(2));
    }
    navigate(target);
  };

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

  // ---------- 传输队列（串行执行，进度事件归属当前运行任务） ----------
  const updateTransfers = useCallback(
    (updater: (list: TransferTask[]) => TransferTask[]) => {
      const next = updater(transfersRef.current);
      transfersRef.current = next;
      setTransfers(next);
    },
    [],
  );

  const runQueue = useCallback(
    async function run(): Promise<void> {
      if (runningRef.current) return;
      runningRef.current = true;
      try {
        for (;;) {
          const next = nextQueuedTask(transfersRef.current);
          if (!next) break;
          runningIdRef.current = next.id;
          updateTransfers((list) =>
            list.map((task) =>
              task.id === next.id
                ? { ...task, status: "running", done: 0, total: 0, error: undefined }
                : task,
            ),
          );
          let finished: TransferTask;
          try {
            const options = {
              transferId: next.id,
              rateLimit:
                settings.sftpRateLimitKB > 0 ? settings.sftpRateLimitKB * 1024 : undefined,
            };
            if (next.direction === "upload") {
              await api.sftpUpload(sessionId, next.local, next.remote, options);
            } else {
              await api.sftpDownload(sessionId, next.remote, next.local, options);
            }
            finished = { ...next, status: "done" };
            updateTransfers((list) =>
              list.map((task) =>
                task.id === next.id
                  ? { ...task, status: "done", done: task.total || task.done }
                  : task,
              ),
            );
          } catch (err) {
            const message = String(err);
            const cancelled = message.includes("传输已取消");
            finished = cancelled
              ? { ...next, status: "cancelled", error: undefined }
              : { ...next, status: "error", error: message };
            updateTransfers((list) =>
              list.map((task) =>
                task.id === next.id
                  ? cancelled
                    ? { ...task, status: "cancelled", error: undefined }
                    : { ...task, status: "error", error: message }
                  : task,
              ),
            );
          }
          runningIdRef.current = null;
          const resolve = resolversRef.current.get(next.id);
          resolversRef.current.delete(next.id);
          resolve?.(finished);
        }
      } finally {
        runningRef.current = false;
        if (nextQueuedTask(transfersRef.current)) void run();
      }
    },
    [sessionId, settings.sftpRateLimitKB, updateTransfers],
  );

  /** 入队一条传输任务，返回在任务结束（成功 / 失败）时 resolve 的 Promise */
  const enqueueTransfer = useCallback(
    (
      direction: TransferDirection,
      local: string,
      remote: string,
      name?: string,
    ): Promise<TransferTask> => {
      const task = createTransferTask(direction, local, remote, name);
      return new Promise<TransferTask>((resolve) => {
        resolversRef.current.set(task.id, resolve);
        updateTransfers((list) => [...list, task]);
        void runQueue();
      });
    },
    [runQueue, updateTransfers],
  );

  const retryTask = useCallback(
    (id: string) => {
      updateTransfers((list) =>
        list.map((task) =>
          task.id === id
            ? { ...task, status: "queued", done: 0, total: 0, error: undefined }
            : task,
        ),
      );
      void runQueue();
    },
    [runQueue, updateTransfers],
  );

  const retryFailed = useCallback(() => {
    updateTransfers((list) =>
      list.map((task) =>
        task.status === "error"
          ? { ...task, status: "queued", done: 0, total: 0, error: undefined }
          : task,
      ),
    );
    void runQueue();
  }, [runQueue, updateTransfers]);

  const removeQueued = useCallback(
    (id: string) => {
      const task = transfersRef.current.find((item) => item.id === id);
      if (!task || task.status !== "queued") return;
      updateTransfers((list) => list.filter((item) => item.id !== id));
      const resolve = resolversRef.current.get(id);
      resolversRef.current.delete(id);
      resolve?.({ ...task, status: "error", error: "已从队列移除" });
    },
    [updateTransfers],
  );

  /** 取消运行中的传输（通知后端设置取消标志，任务在下一个分块边界结束为「已取消」） */
  const cancelTask = useCallback((id: string) => {
    const task = transfersRef.current.find((item) => item.id === id);
    if (!task || task.status !== "running") return;
    void api.sftpCancel(id).catch(() => {});
  }, []);

  const clearFinished = useCallback(() => {
    updateTransfers((list) =>
      list.filter((task) => task.status === "queued" || task.status === "running"),
    );
  }, [updateTransfers]);

  // 传输进度：更新底部进度条与当前运行任务的字节数
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .onSftpProgress((ev) => {
        if (ev.sessionId !== sessionId) return;
        setProgress(ev);
        const runningId = runningIdRef.current;
        if (runningId) {
          updateTransfers((list) =>
            list.map((task) =>
              task.id === runningId ? { ...task, done: ev.done, total: ev.total } : task,
            ),
          );
        }
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [sessionId, updateTransfers]);

  /** 按冲突策略执行一批传输并汇总结果（U23：覆盖 / 跳过 / 重命名） */
  const runTransferPlan = useCallback(
    async (
      direction: TransferDirection,
      items: TransferPlanItem[],
      policy: ConflictPolicy,
      existing: string[],
      reload: () => Promise<void> | void,
      prepare?: () => Promise<void>,
      dirCount = 0,
    ) => {
      // 整目录传输：先按父目录在前创建目标目录（已存在时忽略错误）
      if (prepare) await prepare();
      const { tasks, skipped } = planTransfers(direction, items, policy, existing);
      const pending = tasks.map((task) =>
        enqueueTransfer(direction, task.local, task.remote, task.name),
      );
      const results = await Promise.all(pending);
      const done = results.filter((task) => task.status === "done").length;
      const failed = results.find((task) => task.status === "error");
      if (failed) {
        setError(
          `${direction === "upload" ? "上传" : "下载"} ${failed.name} 失败：${
            failed.error ?? "未知错误"
          }`,
        );
      } else {
        setError(null);
      }
      const verb = direction === "upload" ? "上传" : "下载";
      if (skipped > 0) {
        showNotice(`已跳过 ${skipped} 个同名文件${done > 0 ? `，${verb} ${done} 个` : ""}`);
      } else if (done > 0) {
        showNotice(`已${verb} ${done} 个文件${dirCount > 0 ? `（${dirCount} 个目录）` : ""}`);
      } else if (dirCount > 0) {
        showNotice(`已在${direction === "upload" ? "远端" : "本地"}创建 ${dirCount} 个目录`);
      }
      await reload();
    },
    [enqueueTransfer, showNotice],
  );

  const chooseConflict = (policy: ConflictPolicy) => {
    const pending = conflict;
    if (!pending) return;
    setConflict(null);
    void runTransferPlan(
      pending.direction,
      pending.items,
      policy,
      pending.existing,
      pending.reload,
      pending.prepare,
      pending.dirCount,
    );
  };

  // 冲突弹窗支持 Esc 取消
  useEffect(() => {
    if (!conflict) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConflict(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [conflict]);

  const uploadPaths = useCallback(
    async (localPaths: string[], targetDir: string) => {
      const plan = await collectUploadTree({
        localPaths,
        targetDir,
        joinLocal,
        joinRemote,
        listLocal: (path) => api.localListDir(path),
        listRemote: (path) => api.sftpList(sessionId, path),
      }).catch((err) => {
        setError(`扫描本地文件失败：${String(err)}`);
        return null;
      });
      if (!plan) return;
      const items = plan.items;
      const reload = () => load(targetDir, { keepSelection: true });
      const prepare = async () => {
        for (const dir of plan.dirs) {
          await api.sftpMkdir(sessionId, dir).catch(() => {});
        }
      };
      if (items.some((item) => item.conflict) && settings.sftpConflictPolicy === "ask") {
        setConflict({
          direction: "upload",
          items,
          existing: plan.existingNames,
          dirCount: plan.dirs.length,
          prepare,
          reload,
        });
        return;
      }
      const policy: ConflictPolicy =
        settings.sftpConflictPolicy === "ask" ? "overwrite" : settings.sftpConflictPolicy;
      await runTransferPlan(
        "upload",
        items,
        policy,
        plan.existingNames,
        reload,
        prepare,
        plan.dirs.length,
      );
    },
    [sessionId, settings.sftpConflictPolicy, load, runTransferPlan],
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

  const pickAndUploadDir = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: true,
        title: "选择要上传的文件夹",
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      await uploadPaths(paths, pathRef.current);
    } catch (err) {
      setError(String(err));
    }
  };

  const resolveDownloadDir = async (): Promise<string> => {
    let dir = settings.downloadDir.trim();
    if (!dir) dir = await downloadDir();
    if (!dir) throw new Error("未找到下载目录，请在设置中指定下载目录");
    return dir;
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
      setLocalSelected([]);
      localAnchorRef.current = null;
    } catch (err) {
      setLocalError(String(err));
    } finally {
      setLocalLoading(false);
    }
  }, []);

  useEffect(() => {
    if (settings.sftpDualPane) void loadLocal(localPathRef.current);
  }, [settings.sftpDualPane, loadLocal]);

  const refreshLocalIfDualPane = async () => {
    if (settings.sftpDualPane) await loadLocal(localPathRef.current);
  };

  const download = async (entry: SftpEntry) => {
    try {
      const remote = joinRemote(pathRef.current, entry.name);
      if (settings.downloadMode === "dir") {
        const dir = await resolveDownloadDir();
        const target = joinLocal(dir, entry.name);
        const listing = await api.localListDir(dir).catch(() => null);
        const existing = (listing?.entries ?? []).map((item) => item.name);
        const item: TransferPlanItem = {
          local: target,
          remote,
          name: entry.name,
          conflict: existing.includes(entry.name),
        };
        if (item.conflict && settings.sftpConflictPolicy === "ask") {
          setConflict({
            direction: "download",
            items: [item],
            existing,
            dirCount: 0,
            reload: refreshLocalIfDualPane,
          });
          return;
        }
        const policy: ConflictPolicy =
          settings.sftpConflictPolicy === "ask" ? "overwrite" : settings.sftpConflictPolicy;
        await runTransferPlan("download", [item], policy, existing, refreshLocalIfDualPane);
        return;
      }
      const target = await save({ defaultPath: entry.name });
      if (!target) return;
      const task = await enqueueTransfer("download", target, remote, entry.name);
      if (task.status === "error") {
        setError(`下载 ${entry.name} 失败：${task.error ?? "未知错误"}`);
      } else {
        setError(null);
        showNotice(`已下载 ${entry.name} 到 ${target}`);
      }
    } catch (err) {
      setError(`下载 ${entry.name} 失败：${String(err)}`);
    }
  };

  /** 整目录下载：递归展开远端目录、创建本地目录并按冲突策略下载（U23） */
  const downloadRemoteDir = async (entry: SftpEntry) => {
    try {
      const dir = await resolveDownloadDir();
      const remote = joinRemote(pathRef.current, entry.name);
      const plan = await collectDownloadTree({
        remotePaths: [remote],
        targetDir: dir,
        joinLocal,
        joinRemote,
        listRemote: (path) => api.sftpList(sessionId, path),
        listLocal: (path) => api.localListDir(path),
      }).catch((err) => {
        setError(`扫描远端目录失败：${String(err)}`);
        return null;
      });
      if (!plan) return;
      const prepare = async () => {
        for (const item of plan.dirs) {
          await api.localMkdir(item.parent, item.name).catch(() => {});
        }
      };
      if (plan.items.some((item) => item.conflict) && settings.sftpConflictPolicy === "ask") {
        setConflict({
          direction: "download",
          items: plan.items,
          existing: plan.existingNames,
          dirCount: plan.dirs.length,
          prepare,
          reload: refreshLocalIfDualPane,
        });
        return;
      }
      const policy: ConflictPolicy =
        settings.sftpConflictPolicy === "ask" ? "overwrite" : settings.sftpConflictPolicy;
      await runTransferPlan(
        "download",
        plan.items,
        policy,
        plan.existingNames,
        refreshLocalIfDualPane,
        prepare,
        plan.dirs.length,
      );
    } catch (err) {
      setError(`下载目录 ${entry.name} 失败：${String(err)}`);
    }
  };

  const uploadLocalEntry = async (entry: LocalEntry) => {
    const base = localListing?.path;
    if (!base) return;
    setLocalBusy(true);
    try {
      await uploadPaths([joinLocal(base, entry.name)], pathRef.current);
    } finally {
      setLocalBusy(false);
    }
  };

  const uploadSelectedLocal = async () => {
    if (!localListing || localSelected.length === 0) return;
    const base = localListing.path;
    const entries = localListing.entries.filter((entry) => localSelected.includes(entry.name));
    if (entries.length === 0) return;
    setLocalBusy(true);
    try {
      await uploadPaths(
        entries.map((entry) => joinLocal(base, entry.name)),
        pathRef.current,
      );
    } finally {
      setLocalBusy(false);
    }
  };

  // ---------- 右键菜单：点击外部 / Esc 关闭 ----------
  useEffect(() => {
    if (!menu && !localMenu) return;
    const close = () => {
      setMenu(null);
      setLocalMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
        setLocalMenu(null);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [menu, localMenu]);

  const visibleEntries = useMemo(() => {
    const filtered = settings.sftpShowHidden
      ? entries
      : entries.filter((entry) => !entry.name.startsWith("."));
    return sortSftpEntries(filtered, sortKey, sortDir);
  }, [entries, settings.sftpShowHidden, sortKey, sortDir]);

  const visibleLocalEntries = useMemo(() => {
    const list = localListing?.entries ?? [];
    const filtered = settings.sftpShowHidden
      ? list
      : list.filter((entry) => !entry.name.startsWith("."));
    return sortSftpEntries(filtered, localSortKey, localSortDir);
  }, [localListing, settings.sftpShowHidden, localSortKey, localSortDir]);

  // ---------- 弹窗操作 ----------
  const openOp = (next: SftpOp) => {
    openedAtRef.current = Date.now();
    setMenu(null);
    setLocalMenu(null);
    setOp(next);
    setOpError(null);
    setOpBusy(false);
    setDeleteCount(null);
    setDeleteCounting(false);
    setDeleteCountFailed(false);
    if (next.kind === "rename") {
      setOpValue(next.entry.name);
    } else if (next.kind === "mkdir" || next.kind === "local-mkdir") {
      setOpValue("");
    } else if (next.kind === "delete") {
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

    if (op.kind === "delete" || op.kind === "local-delete") {
      setOpBusy(true);
      try {
        if (op.kind === "local-delete") {
          const base = localListing?.path;
          if (!base) throw new Error("本地目录尚未加载");
          const removed = await api.localDelete(
            op.entries.map((entry) => joinLocal(base, entry.name)),
          );
          setOp(null);
          setLocalError(null);
          showNotice(`已删除本地 ${removed} 项`);
          await loadLocal(base);
        } else {
          let removed = 0;
          for (const entry of op.entries) {
            const remote = joinRemote(pathRef.current, entry.name);
            removed += await api.sftpDeleteRecursive(sessionId, remote);
          }
          setOp(null);
          setError(null);
          showNotice(`已删除 ${removed} 项`);
          await load(pathRef.current, { keepSelection: true });
        }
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
      if (op.kind === "local-mkdir") {
        const base = localListing?.path;
        if (!base) throw new Error("本地目录尚未加载");
        await api.localMkdir(base, name);
        setOp(null);
        setLocalError(null);
        await loadLocal(base);
        return;
      }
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

  // U24：本地侧多选与右键菜单（与远端侧对齐）
  const handleLocalRowClick = (
    event: ReactMouseEvent,
    entry: LocalEntry,
    index: number,
  ) => {
    if (event.shiftKey && localAnchorRef.current !== null) {
      const start = Math.min(localAnchorRef.current, index);
      const end = Math.max(localAnchorRef.current, index);
      setLocalSelected(visibleLocalEntries.slice(start, end + 1).map((item) => item.name));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      setLocalSelected((prev) =>
        prev.includes(entry.name)
          ? prev.filter((name) => name !== entry.name)
          : [...prev, entry.name],
      );
      localAnchorRef.current = index;
      return;
    }
    setLocalSelected([entry.name]);
    localAnchorRef.current = index;
  };

  const openLocalMenu = (event: ReactMouseEvent, entry: LocalEntry | null) => {
    event.preventDefault();
    event.stopPropagation();
    if (entry && !localSelected.includes(entry.name)) {
      setLocalSelected([entry.name]);
      const index = visibleLocalEntries.findIndex((item) => item.name === entry.name);
      localAnchorRef.current = index >= 0 ? index : null;
    }
    const cx = Number.isFinite(event.clientX) ? event.clientX : 120;
    const cy = Number.isFinite(event.clientY) ? event.clientY : 160;
    const x = Math.min(cx, Math.max(4, window.innerWidth - 210));
    const y = Math.min(cy, Math.max(4, window.innerHeight - 320));
    setLocalMenu({ x: Math.max(4, x), y: Math.max(4, y), entry });
  };

  const cdInTerminal = (target: string) => {
    setPaused(false);
    onCdRef.current?.(target);
  };

  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : null;

  const transferSummary = summarizeTransfers(transfers);
  const finishedTransfers =
    transferSummary.done + transferSummary.failed + transferSummary.cancelled;

  // 状态栏显示传输中任务数（App 监听 ferrossh-transfer-count）
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("ferrossh-transfer-count", { detail: transferSummary.active }),
    );
  }, [transferSummary.active]);

  useEffect(
    () => () => {
      window.dispatchEvent(new CustomEvent("ferrossh-transfer-count", { detail: 0 }));
    },
    [],
  );

  const crumbs = crumbPaths(path);
  const isFav = favorites.includes(path);
  const deleteEntries: { name: string; isDir: boolean }[] =
    op && (op.kind === "delete" || op.kind === "local-delete") ? op.entries : [];
  const deleteLocal = op?.kind === "local-delete";
  const hasDirs = deleteEntries.some((entry) => entry.isDir);
  const conflictItems = conflict ? conflict.items.filter((item) => item.conflict) : [];

  const renderMenu = () => {
    if (!menu) return null;
    const entry = menu.entry;
    if (!entry) {
      return (
        <Menu
          className="sftp-menu"
          label="目录操作"
          style={{ left: menu.x, top: menu.y }}
          onClose={() => setMenu(null)}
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
        </Menu>
      );
    }

    const batch = selected.length > 1 && selected.includes(entry.name);
    const targetEntries = batch
      ? visibleEntries.filter((item) => selected.includes(item.name))
      : [entry];
    const remote = joinRemote(pathRef.current, entry.name);
    return (
      <Menu
        className="sftp-menu"
        label={entry.name}
        style={{ left: menu.x, top: menu.y }}
        onClose={() => setMenu(null)}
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
                void downloadRemoteDir(entry);
              }}
            >
              下载目录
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
      </Menu>
    );
  };

  const renderLocalMenu = () => {
    if (!localMenu) return null;
    const entry = localMenu.entry;
    const base = localListing?.path ?? "";
    const batch = !!entry && localSelected.length > 1 && localSelected.includes(entry.name);
    const selectedEntries = (localListing?.entries ?? []).filter((item) =>
      localSelected.includes(item.name),
    );
    return (
      <Menu
        className="sftp-menu"
        label="本地文件操作"
        style={{ left: localMenu.x, top: localMenu.y }}
        onClose={() => setLocalMenu(null)}
      >
        {entry?.isDir && (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setLocalMenu(null);
              if (base) void loadLocal(joinLocal(base, entry.name));
            }}
          >
            打开
          </button>
        )}
        <button
          className="sftp-menu-item"
          disabled={batch ? selectedEntries.length === 0 : !entry}
          onClick={() => {
            setLocalMenu(null);
            if (batch) void uploadSelectedLocal();
            else if (entry) void uploadLocalEntry(entry);
          }}
        >
          {batch ? `上传所选 (${selectedEntries.length})` : "上传到远端当前目录"}
        </button>
        {entry && (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setLocalMenu(null);
              void api
                .localReveal(joinLocal(base, entry.name))
                .catch((err) => setLocalError(String(err)));
            }}
          >
            在文件管理器中显示
          </button>
        )}
        {entry && (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setLocalMenu(null);
              void copy(joinLocal(base, entry.name), "本地路径");
            }}
          >
            复制路径
          </button>
        )}
        {entry && !entry.isDir && (
          <button
            className="sftp-menu-item"
            onClick={() => {
              setLocalMenu(null);
              void copy(entry.name, "文件名");
            }}
          >
            复制文件名
          </button>
        )}
        <div className="sftp-menu-sep" />
        <button
          className="sftp-menu-item"
          onClick={() => {
            setLocalMenu(null);
            openOp({ kind: "local-mkdir" });
          }}
        >
          新建文件夹
        </button>
        <button
          className="sftp-menu-item"
          onClick={() => {
            setLocalMenu(null);
            void loadLocal(localPathRef.current);
          }}
        >
          刷新
        </button>
        {entry && (
          <button
            className="sftp-menu-item danger"
            onClick={() => {
              setLocalMenu(null);
              openOp({ kind: "local-delete", entries: batch ? selectedEntries : [entry] });
            }}
          >
            {batch ? `删除所选 (${selectedEntries.length})` : "删除"}
          </button>
        )}
      </Menu>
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
          <button
            className="sftp-btn"
            title="选择本地文件夹，递归上传其中的全部文件并创建对应目录"
            onClick={() => void pickAndUploadDir()}
          >
            上传文件夹
          </button>
        </div>
      </div>

      <div className="sftp-path-row">
        {editingPath ? (
          <form
            className="sftp-path-edit"
            onSubmit={(event) => {
              event.preventDefault();
              submitPath();
            }}
          >
            <input
              ref={pathInputRef}
              className="sftp-path-input mono"
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onBlur={() => setEditingPath(false)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setEditingPath(false);
                }
              }}
              placeholder="输入远端路径，支持 ~ 与粘贴"
              aria-label="远端路径"
              spellCheck={false}
            />
          </form>
        ) : (
          <div className="sftp-path sftp-crumbs" title={`${path}（Ctrl+L 编辑路径）`}>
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
        )}
        {!editingPath && (
          <button
            type="button"
            className="sftp-icon-btn"
            title="编辑路径 (Ctrl+L)"
            aria-label="编辑路径"
            onClick={startEditPath}
          >
            <IconEdit size={12} />
          </button>
        )}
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
      <SortBar
        sortKey={sortKey}
        sortDir={sortDir}
        onChange={(key, dir) => {
          setSortKey(key);
          setSortDir(dir);
        }}
      />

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
            <span className="sftp-kind" aria-hidden="true">
              <IconFolder size={14} />
            </span>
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
            <span className="sftp-kind" aria-hidden="true">
              {entry.isDir ? <IconFolder size={14} /> : <IconFile size={14} />}
            </span>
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
                <IconDownload size={13} />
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
              <IconEdit size={12} />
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
              <IconClose size={12} />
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
        双击目录进入 · 双击文件下载 · 右键更多操作 · 可拖入本地文件 / 文件夹上传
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
            disabled={localSelected.length === 0 || localBusy}
            title={
              localSelected.length > 0
                ? `上传选中的 ${localSelected.length} 项到远端当前目录（目录会递归上传）`
                : "先在本地列表选中文件或目录（Ctrl / Shift 可多选）"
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
      <SortBar
        sortKey={localSortKey}
        sortDir={localSortDir}
        onChange={(key, dir) => {
          setLocalSortKey(key);
          setLocalSortDir(dir);
        }}
      />
      <div
        className="sftp-list local-list"
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            setLocalSelected([]);
            localAnchorRef.current = null;
          }
        }}
        onContextMenu={(event) => openLocalMenu(event, null)}
      >
        {localListing?.parent && (
          <div
            className="sftp-row dir"
            title="双击返回上级目录"
            onClick={() => {
              setLocalSelected([]);
              localAnchorRef.current = null;
            }}
            onDoubleClick={() => void loadLocal(localListing.parent)}
            onContextMenu={(event) => openLocalMenu(event, null)}
          >
            <span className="sftp-kind" aria-hidden="true">
              <IconFolder size={14} />
            </span>
            <span className="sftp-name">..</span>
          </div>
        )}
        {visibleLocalEntries.map((entry, index) => (
          <div
            key={entry.name}
            className={`sftp-row ${entry.isDir ? "dir" : "file"} ${
              localSelected.includes(entry.name) ? "selected" : ""
            }`}
            title={`${entry.name}（单击选中 / Ctrl、Shift 多选，双击${entry.isDir ? "进入目录" : "上传到远端当前目录"}，右键更多操作）`}
            onClick={(event) => handleLocalRowClick(event, entry, index)}
            onDoubleClick={() => {
              if (entry.isDir) {
                const base = localListing?.path;
                if (base) void loadLocal(joinLocal(base, entry.name));
              } else {
                void uploadLocalEntry(entry);
              }
            }}
            onContextMenu={(event) => openLocalMenu(event, entry)}
          >
            <span className="sftp-kind" aria-hidden="true">
              {entry.isDir ? <IconFolder size={14} /> : <IconFile size={14} />}
            </span>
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
      onKeyDown={(event) => {
        if (
          event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          event.key.toLowerCase() === "l"
        ) {
          event.preventDefault();
          event.stopPropagation();
          startEditPath();
        }
      }}
    >
      <div className="sftp-body">
        {settings.sftpDualPane && renderLocal()}
        {renderRemote()}
      </div>

      {renderMenu()}
      {renderLocalMenu()}

      <div className={`sftp-transfers ${queueOpen ? "open" : ""}`}>
        <div className="sftp-transfers-head">
          <button
            type="button"
            className="sftp-transfers-toggle"
            aria-expanded={queueOpen}
            title={queueOpen ? "收起传输中心" : "展开传输中心"}
            onClick={() => setQueueOpen((value) => !value)}
          >
            <IconChevronDown size={12} className={queueOpen ? "" : "collapsed"} />
            <span>传输中心</span>
          </button>
          <span className="sftp-transfers-summary">
            {transferSummary.active > 0
              ? `${transferSummary.active} 个进行中${
                  transferSummary.queued > 0 ? `（${transferSummary.queued} 个排队）` : ""
                }`
              : finishedTransfers > 0
                ? `${transferSummary.done} 完成${
                    transferSummary.failed > 0 ? ` · ${transferSummary.failed} 失败` : ""
                  }${transferSummary.cancelled > 0 ? ` · ${transferSummary.cancelled} 已取消` : ""}`
                : "暂无任务"}
          </span>
          {transferSummary.failed > 0 && (
            <button type="button" className="sftp-transfers-action" onClick={retryFailed}>
              重试失败
            </button>
          )}
          {finishedTransfers > 0 && (
            <button type="button" className="sftp-transfers-action" onClick={clearFinished}>
              清除已完成
            </button>
          )}
        </div>
        {queueOpen && (
          <div className="sftp-transfers-list">
            {transfers.length === 0 && (
              <div className="sftp-transfers-empty">暂无传输任务</div>
            )}
            {transfers.map((task) => {
              const taskPercent =
                task.total > 0
                  ? Math.min(100, Math.round((task.done / task.total) * 100))
                  : task.status === "done"
                    ? 100
                    : null;
              return (
                <div key={task.id} className={`sftp-transfer ${task.status}`}>
                  <span
                    className="sftp-transfer-dir"
                    title={task.direction === "upload" ? "上传" : "下载"}
                  >
                    {task.direction === "upload" ? (
                      <IconArrowUp size={12} />
                    ) : (
                      <IconArrowDown size={12} />
                    )}
                  </span>
                  <span
                    className="sftp-transfer-name"
                    title={`${task.local} → ${task.remote}`}
                  >
                    {task.name}
                  </span>
                  <span className="sftp-transfer-meta">
                    {task.status === "queued" && "等待中"}
                    {task.status === "running" &&
                      (taskPercent !== null ? `${taskPercent}%` : formatSize(task.done))}
                    {task.status === "done" && "完成"}
                    {task.status === "cancelled" && "已取消"}
                    {task.status === "error" && (task.error ?? "失败")}
                  </span>
                  {task.status === "running" && (
                    <span className="sftp-transfer-track">
                      <span
                        className="sftp-transfer-fill"
                        style={{ width: `${taskPercent ?? 100}%` }}
                      />
                    </span>
                  )}
                  {task.status === "queued" && (
                    <button
                      type="button"
                      className="sftp-transfer-btn"
                      title="移出队列"
                      aria-label={`移出队列 ${task.name}`}
                      onClick={() => removeQueued(task.id)}
                    >
                      <IconClose size={12} />
                    </button>
                  )}
                  {task.status === "running" && (
                    <button
                      type="button"
                      className="sftp-transfer-btn"
                      title="取消传输"
                      aria-label={`取消传输 ${task.name}`}
                      onClick={() => cancelTask(task.id)}
                    >
                      <IconClose size={12} />
                    </button>
                  )}
                  {(task.status === "error" ||
                    task.status === "done" ||
                    task.status === "cancelled") && (
                    <button
                      type="button"
                      className="sftp-transfer-btn"
                      title="重新执行"
                      aria-label={`重试 ${task.name}`}
                      onClick={() => retryTask(task.id)}
                    >
                      <IconReset size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {conflict && (
        <div className="sftp-op-backdrop" onClick={() => setConflict(null)}>
          <div
            className="sftp-op sftp-conflict"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sftp-conflict-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sftp-op-title" id="sftp-conflict-title">
              {conflict.direction === "upload" ? "上传" : "下载"}时发现 {conflictItems.length}{" "}
              个同名文件
            </div>
            <div className="sftp-op-text">
              {conflict.direction === "upload" ? "远程目录" : "本地目录"}
              中已存在以下文件，请选择处理方式：
            </div>
            <ul className="sftp-conflict-list">
              {conflictItems.slice(0, 6).map((item) => (
                <li key={item.remote} className="mono" title={item.remote}>
                  {item.name}
                </li>
              ))}
              {conflictItems.length > 6 && (
                <li className="sftp-conflict-more">… 还有 {conflictItems.length - 6} 个</li>
              )}
            </ul>
            <div className="sftp-op-actions sftp-conflict-actions">
              <button className="sftp-btn" onClick={() => setConflict(null)}>
                取消
              </button>
              <button className="sftp-btn" onClick={() => chooseConflict("skip")}>
                跳过同名
              </button>
              <button className="sftp-btn" onClick={() => chooseConflict("rename")}>
                自动重命名
              </button>
              <button className="sftp-btn primary" onClick={() => chooseConflict("overwrite")}>
                覆盖
              </button>
            </div>
          </div>
        </div>
      )}

      {op && (
        <div className="sftp-op-backdrop" onClick={closeOp}>
          {op.kind === "delete" || op.kind === "local-delete" ? (
            <div className="sftp-op" onClick={(e) => e.stopPropagation()}>
              <div className="sftp-op-title">
                {deleteLocal ? "删除本地" : "删除"}
                {deleteEntries.length > 1
                  ? ` ${deleteEntries.length} 项`
                  : deleteEntries[0]?.isDir
                    ? "目录"
                    : "文件"}
              </div>
              <div className="sftp-op-text">
                {deleteEntries.length === 1 ? (
                  <>
                    确定删除 <span className="mono">{deleteEntries[0].name}</span> 吗？
                  </>
                ) : (
                  <>
                    确定删除选中的 {deleteEntries.length} 项（
                    <span className="mono">
                      {deleteEntries
                        .slice(0, 3)
                        .map((entry) => entry.name)
                        .join("、")}
                      {deleteEntries.length > 3 ? " 等" : ""}
                    </span>
                    ）吗？
                  </>
                )}
                {hasDirs
                  ? " 目录将被递归删除，其中所有内容都会一并删除且无法恢复。"
                  : " 删除后无法恢复。"}
              </div>
              {hasDirs && !deleteLocal && (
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
                  disabled={opBusy || (!deleteLocal && hasDirs && deleteCounting)}
                >
                  {opBusy ? "删除中…" : "删除"}
                </button>
              </div>
            </div>
          ) : (
            <form className="sftp-op" onClick={(e) => e.stopPropagation()} onSubmit={submitOp}>
              <div className="sftp-op-title">
                {op.kind === "mkdir"
                  ? "新建目录"
                  : op.kind === "local-mkdir"
                    ? "新建本地文件夹"
                    : `重命名 ${op.entry.name}`}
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
