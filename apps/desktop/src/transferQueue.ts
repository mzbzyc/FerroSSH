/**
 * SFTP 传输队列的纯数据模型（不依赖 React / Tauri，便于单测）。
 *
 * 任务按入队顺序串行执行：后端 `sftp://progress` 事件只带 sessionId，
 * 串行可以保证进度始终归属到当前正在运行的那一条任务。
 */
export type TransferDirection = "upload" | "download";
export type TransferStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface TransferTask {
  id: string;
  direction: TransferDirection;
  name: string;
  /** 本地绝对路径（上传为源，下载为目标） */
  local: string;
  /** 远端绝对路径（上传为目标，下载为源） */
  remote: string;
  status: TransferStatus;
  done: number;
  total: number;
  error?: string;
}

let seq = 0;

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function createTransferTask(
  direction: TransferDirection,
  local: string,
  remote: string,
  name?: string,
): TransferTask {
  seq += 1;
  return {
    id: `t${Date.now().toString(36)}-${seq}`,
    direction,
    name: name ?? basename(direction === "upload" ? local : remote),
    local,
    remote,
    status: "queued",
    done: 0,
    total: 0,
  };
}

/** 队列中下一条待执行的任务（按入队顺序） */
export function nextQueuedTask(tasks: TransferTask[]): TransferTask | null {
  return tasks.find((task) => task.status === "queued") ?? null;
}

export interface TransferSummary {
  /** 进行中（排队 + 运行） */
  active: number;
  queued: number;
  running: number;
  done: number;
  failed: number;
  /** 用户取消的任务数 */
  cancelled: number;
  /** 已完成的字节数 / 总字节数（仅统计已开始的任务） */
  doneBytes: number;
  totalBytes: number;
}

/** 同名文件处理策略（ask 由调用方先弹窗确认后再传具体策略） */
export type ConflictPolicy = "overwrite" | "skip" | "rename";

export interface TransferPlanItem {
  local: string;
  remote: string;
  name: string;
  conflict: boolean;
}

export interface PlannedTransfer {
  local: string;
  remote: string;
  name: string;
}

/** 在已占用名称集合中生成不冲突的名称：`a.txt` → `a (1).txt`、`a` → `a (1)` */
export function uniqueTransferName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 1; i < 10000; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${name} (${Date.now()})`;
}

/**
 * 按冲突策略把待传输项转换为最终任务列表。
 *
 * - overwrite：保持原名（覆盖已有文件）
 * - skip：跳过冲突项并计数
 * - rename：按 `name (1).ext` 依次重命名（同一批内重名也互相避让）
 */
export function planTransfers(
  direction: TransferDirection,
  items: TransferPlanItem[],
  policy: ConflictPolicy,
  existingNames: Iterable<string>,
): { tasks: PlannedTransfer[]; skipped: number } {
  const taken = new Set(existingNames);
  const tasks: PlannedTransfer[] = [];
  let skipped = 0;
  for (const item of items) {
    if (!item.conflict) {
      tasks.push({ local: item.local, remote: item.remote, name: item.name });
      continue;
    }
    if (policy === "skip") {
      skipped += 1;
      continue;
    }
    if (policy === "overwrite") {
      tasks.push({ local: item.local, remote: item.remote, name: item.name });
      continue;
    }
    const nextName = uniqueTransferName(item.name, taken);
    taken.add(nextName);
    if (direction === "upload") {
      const prefix = item.remote.slice(0, item.remote.length - item.name.length);
      tasks.push({ local: item.local, remote: `${prefix}${nextName}`, name: nextName });
    } else {
      const prefix = item.local.slice(0, item.local.length - item.name.length);
      tasks.push({ local: `${prefix}${nextName}`, remote: item.remote, name: nextName });
    }
  }
  return { tasks, skipped };
}

export function summarizeTransfers(tasks: TransferTask[]): TransferSummary {
  const summary: TransferSummary = {
    active: 0,
    queued: 0,
    running: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
    doneBytes: 0,
    totalBytes: 0,
  };
  for (const task of tasks) {
    if (task.status === "queued") {
      summary.queued += 1;
      summary.active += 1;
    } else if (task.status === "running") {
      summary.running += 1;
      summary.active += 1;
    } else if (task.status === "done") {
      summary.done += 1;
    } else if (task.status === "cancelled") {
      summary.cancelled += 1;
    } else {
      summary.failed += 1;
    }
    if (task.status === "running" || task.status === "done") {
      summary.doneBytes += task.done;
      summary.totalBytes += task.total;
    }
  }
  return summary;
}
