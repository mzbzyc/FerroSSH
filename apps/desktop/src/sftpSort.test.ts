import { describe, expect, it } from "vitest";
import { sortSftpEntries, type SortableEntry } from "./sftpSort";

const e = (name: string, over: Partial<SortableEntry> = {}): SortableEntry => ({
  name,
  isDir: false,
  size: 0,
  modified: 0,
  ...over,
});

describe("sortSftpEntries", () => {
  const entries = [
    e("file10.txt", { size: 30, modified: 100 }),
    e("file2.txt", { size: 10, modified: 300 }),
    e("zeta", { isDir: true, size: 0, modified: 50 }),
    e("alpha", { isDir: true, size: 0, modified: 200 }),
    e("File1.txt", { size: 20, modified: 200 }),
  ];

  it("按名称自然序升序，目录始终在前", () => {
    const sorted = sortSftpEntries(entries, "name", "asc");
    expect(sorted.map((x) => x.name)).toEqual([
      "alpha",
      "zeta",
      "File1.txt",
      "file2.txt",
      "file10.txt",
    ]);
  });

  it("按名称降序时目录仍在前", () => {
    const sorted = sortSftpEntries(entries, "name", "desc");
    expect(sorted.map((x) => x.name)).toEqual([
      "zeta",
      "alpha",
      "file10.txt",
      "file2.txt",
      "File1.txt",
    ]);
  });

  it("按大小 / 时间排序，目录始终在前", () => {
    const bySize = sortSftpEntries(entries, "size", "desc");
    expect(bySize.map((x) => x.name)).toEqual([
      "alpha",
      "zeta",
      "file10.txt",
      "File1.txt",
      "file2.txt",
    ]);
    const byTime = sortSftpEntries(entries, "modified", "asc");
    expect(byTime.map((x) => x.name)).toEqual([
      "zeta",
      "alpha",
      "file10.txt",
      "File1.txt",
      "file2.txt",
    ]);
  });

  it("不修改原数组，缺省时间按 0 处理", () => {
    const source = [e("b", { modified: null }), e("a", { modified: 5 })];
    const sorted = sortSftpEntries(source, "modified", "asc");
    expect(source.map((x) => x.name)).toEqual(["b", "a"]);
    expect(sorted.map((x) => x.name)).toEqual(["b", "a"]);
  });
});
