import { describe, expect, it } from "vitest";
import { normalizeRemotePath, parseOsc7, resolveCdTarget } from "./cwd";

describe("normalizeRemotePath", () => {
  it("折叠重复斜杠、. 与 ..", () => {
    expect(normalizeRemotePath("/a//b/./c/../d")).toBe("/a/b/d");
    expect(normalizeRemotePath("/home/user/")).toBe("/home/user");
    expect(normalizeRemotePath("/..")).toBe("/");
    expect(normalizeRemotePath("/")).toBe("/");
  });

  it("相对路径保持相对", () => {
    expect(normalizeRemotePath("a/../../b")).toBe("b");
    expect(normalizeRemotePath("")).toBe(".");
  });
});

describe("resolveCdTarget", () => {
  const cwd = "/home/u";
  const home = "/home/u";

  it("识别常见 cd 写法", () => {
    expect(resolveCdTarget("cd /tmp", cwd, home)).toBe("/tmp");
    expect(resolveCdTarget("cd ..", cwd, home)).toBe("/home");
    expect(resolveCdTarget("cd var/log", "/usr", home)).toBe("/usr/var/log");
    expect(resolveCdTarget("cd .", cwd, home)).toBe("/home/u");
    expect(resolveCdTarget('cd "/tmp/my dir"', cwd, home)).toBe("/tmp/my dir");
  });

  it("~ 展开依赖 home，未知时返回 null", () => {
    expect(resolveCdTarget("cd", cwd, home)).toBe("/home/u");
    expect(resolveCdTarget("cd ~", cwd, home)).toBe("/home/u");
    expect(resolveCdTarget("cd ~/proj", cwd, home)).toBe("/home/u/proj");
    expect(resolveCdTarget("cd", cwd, null)).toBeNull();
    expect(resolveCdTarget("cd ~", cwd, null)).toBeNull();
  });

  it("只取复合命令的第一条", () => {
    expect(resolveCdTarget("cd /tmp && ls", cwd, home)).toBe("/tmp");
    expect(resolveCdTarget("cd /tmp; pwd", cwd, home)).toBe("/tmp");
    expect(resolveCdTarget("cd /tmp | cat", cwd, home)).toBe("/tmp");
  });

  it("无法静态判定的写法返回 null", () => {
    expect(resolveCdTarget("cd -", cwd, home)).toBeNull();
    expect(resolveCdTarget("cd $HOME", cwd, home)).toBeNull();
    expect(resolveCdTarget("cd /tmp/*", cwd, home)).toBeNull();
    expect(resolveCdTarget("cd rel", null, home)).toBeNull();
    expect(resolveCdTarget("ls -la", cwd, home)).toBeNull();
    expect(resolveCdTarget("", cwd, home)).toBeNull();
  });
});

describe("parseOsc7", () => {
  it("解析 file:// 负载并做百分号解码", () => {
    expect(parseOsc7("file://demo-host/home/demo")).toBe("/home/demo");
    expect(parseOsc7("file://host/home/a%20b")).toBe("/home/a b");
    expect(parseOsc7("file:///home/demo")).toBe("/home/demo");
    expect(parseOsc7("file://host/%E4%B8%AD%E6%96%87")).toBe("/中文");
  });

  it("规范化路径并拒绝非法负载", () => {
    expect(parseOsc7("file://host/home/a/../b")).toBe("/home/b");
    expect(parseOsc7("file://host")).toBeNull();
    expect(parseOsc7("not-an-osc")).toBeNull();
  });
});
