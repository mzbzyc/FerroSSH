import { describe, expect, it } from "vitest";
import { collectUploadTree, type UploadTreeListing } from "./uploadTree";

const joinLocal = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
const joinRemote = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

function fakeIo(local: Record<string, UploadTreeListing>, remote: Record<string, string[]>) {
  return {
    joinLocal,
    joinRemote,
    targetDir: "/srv",
    listLocal: async (path: string) => local[path] ?? null,
    listRemote: async (path: string) => {
      const names = remote[path];
      return names ? { entries: names.map((name) => ({ name })) } : null;
    },
  };
}

describe("collectUploadTree", () => {
  it("普通文件直接生成上传项，并按目标目录已有文件标记冲突", async () => {
    const plan = await collectUploadTree({
      localPaths: ["/home/u/a.txt", "/home/u/b.txt"],
      ...fakeIo({}, { "/srv": ["a.txt"] }),
    });
    expect(plan.dirs).toEqual([]);
    expect(plan.items).toEqual([
      { local: "/home/u/a.txt", remote: "/srv/a.txt", name: "a.txt", conflict: true },
      { local: "/home/u/b.txt", remote: "/srv/b.txt", name: "b.txt", conflict: false },
    ]);
    expect(plan.existingNames).toEqual(["a.txt"]);
  });

  it("目录递归展开：父目录在前，空目录保留，子目录冲突按各自远端目录判断", async () => {
    const local: Record<string, UploadTreeListing> = {
      "/home/u/proj": {
        path: "/home/u/proj",
        entries: [
          { name: "readme.md", isDir: false },
          { name: "empty", isDir: true },
          { name: "src", isDir: true },
        ],
      },
      "/home/u/proj/empty": { path: "/home/u/proj/empty", entries: [] },
      "/home/u/proj/src": {
        path: "/home/u/proj/src",
        entries: [{ name: "main.rs", isDir: false }],
      },
    };
    const remote = {
      "/srv": ["proj"],
      "/srv/proj": ["readme.md"],
      "/srv/proj/src": ["main.rs", "lib.rs"],
    };
    const plan = await collectUploadTree({
      localPaths: ["/home/u/proj"],
      ...fakeIo(local, remote),
    });
    expect(plan.dirs).toEqual(["/srv/proj", "/srv/proj/empty", "/srv/proj/src"]);
    expect(plan.items).toEqual([
      {
        local: "/home/u/proj/readme.md",
        remote: "/srv/proj/readme.md",
        name: "readme.md",
        conflict: true,
      },
      {
        local: "/home/u/proj/src/main.rs",
        remote: "/srv/proj/src/main.rs",
        name: "main.rs",
        conflict: true,
      },
    ]);
    expect(plan.existingNames).toEqual(["proj", "readme.md", "main.rs", "lib.rs"]);
  });

  it("远端目录不存在时无冲突，仍会生成待创建目录", async () => {
    const local: Record<string, UploadTreeListing> = {
      "/home/u/dir": { path: "/home/u/dir", entries: [{ name: "x.txt", isDir: false }] },
    };
    const plan = await collectUploadTree({
      localPaths: ["/home/u/dir"],
      ...fakeIo(local, {}),
    });
    expect(plan.dirs).toEqual(["/srv/dir"]);
    expect(plan.items).toEqual([
      { local: "/home/u/dir/x.txt", remote: "/srv/dir/x.txt", name: "x.txt", conflict: false },
    ]);
  });

  it("超过最大深度后不再继续展开子目录", async () => {
    const local: Record<string, UploadTreeListing> = {
      "/root": { path: "/root", entries: [{ name: "sub", isDir: true }, { name: "top.txt", isDir: false }] },
      "/root/sub": { path: "/root/sub", entries: [{ name: "deep", isDir: true }, { name: "mid.txt", isDir: false }] },
      "/root/sub/deep": { path: "/root/sub/deep", entries: [{ name: "leaf.txt", isDir: false }] },
    };
    const plan = await collectUploadTree({
      localPaths: ["/root"],
      maxDepth: 1,
      ...fakeIo(local, {}),
    });
    expect(plan.dirs).toEqual(["/srv/root", "/srv/root/sub"]);
    expect(plan.items.map((item) => item.name)).toEqual(["mid.txt", "top.txt"]);
  });
});
