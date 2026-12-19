/**
 * 整目录递归下载的纯逻辑：把远端路径（文件或目录）展开为本地目录创建列表 + 文件列表，
 * 并按目标目录的本地已有文件标记冲突。IO 通过回调注入，便于单测。
 */
export interface DownloadTreeListing {
  path: string;
  entries: { name: string; isDir: boolean }[];
}

export interface DownloadTreeDir {
  /** 父目录本地路径（父目录在前创建） */
  parent: string;
  name: string;
}

export interface DownloadTreeItem {
  local: string;
  remote: string;
  name: string;
  conflict: boolean;
}

export interface DownloadTreePlan {
  /** 需要在本地创建的目录（父目录在前，含空目录） */
  dirs: DownloadTreeDir[];
  /** 待下载文件（冲突项已按所在本地目录标记） */
  items: DownloadTreeItem[];
  /** 涉及到的本地目录中已存在的文件名（供重命名避让） */
  existingNames: string[];
}

export interface CollectDownloadTreeOptions {
  remotePaths: string[];
  /** 本地目标目录 */
  targetDir: string;
  joinLocal: (dir: string, name: string) => string;
  joinRemote: (dir: string, name: string) => string;
  /** 列出远端目录；对文件返回 null（或抛错，内部按文件处理） */
  listRemote: (path: string) => Promise<DownloadTreeListing | null>;
  /** 列出本地目录；目录不存在时返回 null */
  listLocal: (path: string) => Promise<{ entries: { name: string }[] } | null>;
  /** 最大递归深度（防止异常目录结构），默认 16 */
  maxDepth?: number;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export async function collectDownloadTree(
  options: CollectDownloadTreeOptions,
): Promise<DownloadTreePlan> {
  const { remotePaths, targetDir, joinLocal, joinRemote, listRemote, listLocal } = options;
  const maxDepth = options.maxDepth ?? 16;
  const dirs: DownloadTreeDir[] = [];
  const items: DownloadTreeItem[] = [];
  const existing = new Set<string>();

  const rootLocal = await listLocal(targetDir).catch(() => null);
  const rootExisting = new Set((rootLocal?.entries ?? []).map((entry) => entry.name));
  for (const name of rootExisting) existing.add(name);

  const walk = async (
    remoteDir: string,
    remoteName: string,
    listing: DownloadTreeListing,
    localParent: string,
    depth: number,
  ): Promise<void> => {
    dirs.push({ parent: localParent, name: remoteName });
    const localDir = joinLocal(localParent, remoteName);
    const local = await listLocal(localDir).catch(() => null);
    const existingHere = new Set((local?.entries ?? []).map((entry) => entry.name));
    for (const name of existingHere) existing.add(name);
    for (const entry of listing.entries) {
      if (entry.isDir) {
        if (depth >= maxDepth) continue;
        const childRemote = joinRemote(remoteDir, entry.name);
        const childListing = await listRemote(childRemote).catch(() => null);
        await walk(
          childRemote,
          entry.name,
          childListing ?? { path: childRemote, entries: [] },
          localDir,
          depth + 1,
        );
      } else {
        items.push({
          local: joinLocal(localDir, entry.name),
          remote: joinRemote(remoteDir, entry.name),
          name: entry.name,
          conflict: existingHere.has(entry.name),
        });
      }
    }
  };

  for (const remotePath of remotePaths) {
    const name = baseName(remotePath);
    const asDir = await listRemote(remotePath).catch(() => null);
    if (asDir) {
      await walk(remotePath, name, asDir, targetDir, 0);
    } else {
      items.push({
        local: joinLocal(targetDir, name),
        remote: remotePath,
        name,
        conflict: rootExisting.has(name),
      });
    }
  }

  return { dirs, items, existingNames: [...existing] };
}
