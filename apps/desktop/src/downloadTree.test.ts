import { describe, expect, it } from "vitest";
import { collectDownloadTree, type DownloadTreeListing } from "./downloadTree";

const joinLocal = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
const joinRemote = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

function fakeIo(remote: Record<string, DownloadTreeListing>, local: Record<string, string[]>) {
  return {
    joinLocal,
    joinRemote,
    targetDir: "/home/u/dl",
    listRemote: async (path: string) => remote[path] ?? null,
    listLocal: async (path: string) => {
      const names = local[path];
      return names ? { entries: names.map((name) => ({ name })) } : null;
    },
  };
}

describe("collectDownloadTree", () => {
  it("普通文件直接生成下载项，并按目标目录已有文件标记冲突", async () => {
    const plan = await collectDownloadTree({
      remotePaths: ["/srv/a.txt", "/srv/b.txt"],
      ...fakeIo({}, { "/home/u/dl": ["a.txt"] }),
    });
    expect(plan.dirs).toEqual([]);
    expect(plan.items).toEqual([
      {
        local: "/home/u/dl/a.txt",
        remote: "/srv/a.txt",
        name: "a.txt",
        conflict: true,
      },
      {
        local: "/home/u/dl/b.txt",
        remote: "/srv/b.txt",
        name: "b.txt",
        conflict: false,
      },
    ]);
    expect(plan.existingNames).toEqual(["a.txt"]);
  });

  it("目录递归展开：父目录在前、空目录保留、子目录冲突按各自本地目录判断", async () => {
    const remote: Record<string, DownloadTreeListing> = {
      "/srv/proj": {
        path: "/srv/proj",
        entries: [
          { name: "readme.md", isDir: false },
          { name: "empty", isDir: true },
          { name: "src", isDir: true },
        ],
      },
      "/srv/proj/empty": { path: "/srv/proj/empty", entries: [] },
      "/srv/proj/src": {
        path: "/srv/proj/src",
        entries: [{ name: "main.rs", isDir: false }],
      },
    };
    const local = {
      "/home/u/dl": ["proj"],
      "/home/u/dl/proj": ["readme.md"],
      "/home/u/dl/proj/src": ["main.rs", "lib.rs"],
    };
    const plan = await collectDownloadTree({
      remotePaths: ["/srv/proj"],
      ...fakeIo(remote, local),
    });
    expect(plan.dirs).toEqual([
      { parent: "/home/u/dl", name: "proj" },
      { parent: "/home/u/dl/proj", name: "empty" },
      { parent: "/home/u/dl/proj", name: "src" },
    ]);
    expect(plan.items).toEqual([
      {
        local: "/home/u/dl/proj/readme.md",
        remote: "/srv/proj/readme.md",
        name: "readme.md",
        conflict: true,
      },
      {
        local: "/home/u/dl/proj/src/main.rs",
        remote: "/srv/proj/src/main.rs",
        name: "main.rs",
        conflict: true,
      },
    ]);
    expect(plan.existingNames).toEqual(["proj", "readme.md", "main.rs", "lib.rs"]);
  });

  it("远端目录不存在时按文件处理，子目录列表失败时仍创建空目录", async () => {
    const remote: Record<string, DownloadTreeListing> = {
      "/srv/dir": {
        path: "/srv/dir",
        entries: [
          { name: "x.txt", isDir: false },
          { name: "broken", isDir: true },
        ],
      },
    };
    const plan = await collectDownloadTree({
      remotePaths: ["/srv/dir", "/srv/missing.txt"],
      ...fakeIo(remote, {}),
    });
    expect(plan.dirs).toEqual([
      { parent: "/home/u/dl", name: "dir" },
      { parent: "/home/u/dl/dir", name: "broken" },
    ]);
    expect(plan.items.map((item) => item.name)).toEqual(["x.txt", "missing.txt"]);
    expect(plan.items.every((item) => !item.conflict)).toBe(true);
  });

  it("超过最大深度后不再继续展开子目录", async () => {
    const remote: Record<string, DownloadTreeListing> = {
      "/root": { path: "/root", entries: [{ name: "sub", isDir: true }, { name: "top.txt", isDir: false }] },
      "/root/sub": { path: "/root/sub", entries: [{ name: "deep", isDir: true }, { name: "mid.txt", isDir: false }] },
      "/root/sub/deep": { path: "/root/sub/deep", entries: [{ name: "leaf.txt", isDir: false }] },
    };
    const plan = await collectDownloadTree({
      remotePaths: ["/root"],
      maxDepth: 1,
      ...fakeIo(remote, {}),
    });
    expect(plan.dirs).toEqual([
      { parent: "/home/u/dl", name: "root" },
      { parent: "/home/u/dl/root", name: "sub" },
    ]);
    expect(plan.items.map((item) => item.name)).toEqual(["mid.txt", "top.txt"]);
  });
});
