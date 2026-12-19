import { describe, expect, it } from "vitest";
import {
  createTransferTask,
  nextQueuedTask,
  planTransfers,
  summarizeTransfers,
  uniqueTransferName,
  type TransferPlanItem,
  type TransferTask,
} from "./transferQueue";

describe("transferQueue", () => {
  it("创建任务时按方向取文件名，默认排队状态", () => {
    const up = createTransferTask("upload", "/tmp/a/file.txt", "/home/u/file.txt");
    expect(up.direction).toBe("upload");
    expect(up.name).toBe("file.txt");
    expect(up.status).toBe("queued");
    expect(up.done).toBe(0);
    expect(up.total).toBe(0);
    const down = createTransferTask("download", "/home/u/data.bin", "C:\\dl\\data.bin");
    expect(down.name).toBe("data.bin");
    expect(up.id).not.toBe(down.id);
  });

  it("按入队顺序取下一项，跳过运行中与已完成", () => {
    const a = { ...createTransferTask("upload", "/a", "/r/a"), status: "done" as const };
    const b = createTransferTask("upload", "/b", "/r/b");
    const c = { ...createTransferTask("upload", "/c", "/r/c"), status: "running" as const };
    const d = createTransferTask("download", "/r/d", "/d");
    expect(nextQueuedTask([a, b, c, d])?.id).toBe(b.id);
    expect(nextQueuedTask([a, c])).toBeNull();
  });

  it("汇总进行中 / 完成 / 失败 / 已取消数量与字节进度", () => {
    const tasks: TransferTask[] = [
      { ...createTransferTask("upload", "/a", "/r/a"), status: "done", done: 100, total: 100 },
      { ...createTransferTask("upload", "/b", "/r/b"), status: "running", done: 40, total: 80 },
      { ...createTransferTask("upload", "/c", "/r/c"), status: "queued" },
      { ...createTransferTask("upload", "/d", "/r/d"), status: "error", error: "boom" },
      { ...createTransferTask("upload", "/e", "/r/e"), status: "cancelled", done: 10, total: 50 },
    ];
    const s = summarizeTransfers(tasks);
    expect(s).toEqual({
      active: 2,
      queued: 1,
      running: 1,
      done: 1,
      failed: 1,
      cancelled: 1,
      doneBytes: 140,
      totalBytes: 180,
    });
    expect(summarizeTransfers([])).toMatchObject({ active: 0, done: 0, failed: 0, cancelled: 0 });
  });

  it("重名生成保留扩展名并避开已占用名称", () => {
    const taken = new Set(["a.txt", "a (1).txt"]);
    expect(uniqueTransferName("b.txt", taken)).toBe("b.txt");
    expect(uniqueTransferName("a.txt", taken)).toBe("a (2).txt");
    expect(uniqueTransferName("README", taken)).toBe("README");
    expect(uniqueTransferName("README", new Set(["README"]))).toBe("README (1)");
  });

  const items: TransferPlanItem[] = [
    { local: "/tmp/a.txt", remote: "/r/a.txt", name: "a.txt", conflict: false },
    { local: "/tmp/b.txt", remote: "/r/b.txt", name: "b.txt", conflict: true },
    { local: "/tmp/c.txt", remote: "/r/c.txt", name: "c.txt", conflict: true },
  ];

  it("覆盖策略保留原名，跳过策略丢弃冲突项", () => {
    const overwrite = planTransfers("upload", items, "overwrite", ["b.txt"]);
    expect(overwrite.tasks.map((t) => t.name)).toEqual(["a.txt", "b.txt", "c.txt"]);
    expect(overwrite.skipped).toBe(0);
    const skip = planTransfers("upload", items, "skip", ["b.txt"]);
    expect(skip.tasks.map((t) => t.name)).toEqual(["a.txt"]);
    expect(skip.skipped).toBe(2);
  });

  it("重命名策略分别改写上传远端路径与下载本地路径，并互相避让", () => {
    const up = planTransfers("upload", items, "rename", ["b.txt", "b (1).txt"]);
    expect(up.tasks.map((t) => t.name)).toEqual(["a.txt", "b (2).txt", "c.txt"]);
    expect(up.tasks[1].remote).toBe("/r/b (2).txt");
    expect(up.tasks[1].local).toBe("/tmp/b.txt");

    const downItems: TransferPlanItem[] = [
      { local: "C:\\dl\\b.txt", remote: "/r/b.txt", name: "b.txt", conflict: true },
    ];
    const down = planTransfers("download", downItems, "rename", ["b.txt"]);
    expect(down.tasks[0].local).toBe("C:\\dl\\b (1).txt");
    expect(down.tasks[0].remote).toBe("/r/b.txt");
    expect(down.skipped).toBe(0);
  });
});
