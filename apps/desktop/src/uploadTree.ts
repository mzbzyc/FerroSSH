/**
 * 整目录递归上传的纯逻辑：把本地路径（文件或目录）展开为远端目录列表 + 文件列表，
 * 并按目标目录的远端已有文件标记冲突。IO 通过回调注入，便于单测。
 */
export interface UploadTreeListing {
  path: string;
  entries: { name: string; isDir: boolean }[];
}

export interface UploadTreeItem {
  local: string;
  remote: string;
  name: string;
  conflict: boolean;
}

export interface UploadTreePlan {
  /** 需要在远端创建的目录（父目录在前，含空目录） */
  dirs: string[];
  /** 待上传文件（冲突项已按所在远端目录标记） */
  items: UploadTreeItem[];
  /** 涉及到的远端目录中已存在的文件名（供重命名避让） */
  existingNames: string[];
}

export interface CollectUploadTreeOptions {
  localPaths: string[];
  targetDir: string;
  joinLocal: (dir: string, name: string) => string;
  joinRemote: (dir: string, name: string) => string;
  /** 列出本地目录；对文件返回 null（或抛错，内部按文件处理） */
  listLocal: (path: string) => Promise<UploadTreeListing | null>;
  /** 列出远端目录；目录不存在时返回 null */
  listRemote: (path: string) => Promise<{ entries: { name: string }[] } | null>;
  /** 最大递归深度（防止符号链接成环），默认 16 */
  maxDepth?: number;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export async function collectUploadTree(
  options: CollectUploadTreeOptions,
): Promise<UploadTreePlan> {
  const { localPaths, targetDir, joinLocal, joinRemote, listLocal, listRemote } = options;
  const maxDepth = options.maxDepth ?? 16;
  const dirs: string[] = [];
  const items: UploadTreeItem[] = [];
  const existing = new Set<string>();

  const rootRemote = await listRemote(targetDir).catch(() => null);
  const rootExisting = new Set((rootRemote?.entries ?? []).map((entry) => entry.name));
  for (const name of rootExisting) existing.add(name);

  const walk = async (localDir: string, remoteDir: string, depth: number): Promise<void> => {
    dirs.push(remoteDir);
    const listing = await listLocal(localDir);
    if (!listing) return;
    const remote = await listRemote(remoteDir).catch(() => null);
    const existingHere = new Set((remote?.entries ?? []).map((entry) => entry.name));
    for (const name of existingHere) existing.add(name);
    for (const entry of listing.entries) {
      if (entry.isDir) {
        if (depth >= maxDepth) continue;
        await walk(
          joinLocal(listing.path, entry.name),
          joinRemote(remoteDir, entry.name),
          depth + 1,
        );
      } else {
        items.push({
          local: joinLocal(listing.path, entry.name),
          remote: joinRemote(remoteDir, entry.name),
          name: entry.name,
          conflict: existingHere.has(entry.name),
        });
      }
    }
  };

  for (const localPath of localPaths) {
    const name = baseName(localPath);
    const asDir = await listLocal(localPath).catch(() => null);
    if (asDir) {
      await walk(localPath, joinRemote(targetDir, name), 0);
    } else {
      items.push({
        local: localPath,
        remote: joinRemote(targetDir, name),
        name,
        conflict: rootExisting.has(name),
      });
    }
  }

  return { dirs, items, existingNames: [...existing] };
}
