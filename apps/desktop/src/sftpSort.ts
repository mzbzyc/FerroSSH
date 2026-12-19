/**
 * SFTP 文件列表排序（纯函数，便于单测）。
 *
 * 规则：目录始终排在文件之前；同组内按所选列排序；值相同时按名称自然序兜底，
 * 保证排序结果稳定且与文件管理器习惯一致。
 */
export type SftpSortKey = "name" | "size" | "modified";
export type SftpSortDir = "asc" | "desc";

export interface SortableEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified?: number | null;
}

function byName(a: SortableEntry, b: SortableEntry): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

export function sortSftpEntries<T extends SortableEntry>(
  entries: T[],
  key: SftpSortKey,
  dir: SftpSortDir,
): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let diff = 0;
    if (key === "name") diff = byName(a, b);
    else if (key === "size") diff = a.size - b.size;
    else diff = (a.modified ?? 0) - (b.modified ?? 0);
    if (diff !== 0) return diff * sign;
    return byName(a, b);
  });
}
