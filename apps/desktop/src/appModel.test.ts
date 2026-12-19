import { describe, expect, it } from "vitest";
import { EMPTY_CONNECT_FORM } from "./components/ConnectDialog";
import {
  buildUiState,
  canonicalJson,
  clampFontSize,
  clampSidebarWidth,
  clampSplitRatio,
  formatClock,
  normalizeSnippets,
  normalizeTasks,
  parseRawTarget,
  parseRestoredTabs,
  profileNotice,
  profileToForm,
  sanitizeForm,
  sortProfiles,
  toSavedTabs,
  type Tab,
} from "./appModel";
import type { SessionProfile } from "./types";

const profile = (over: Partial<SessionProfile> = {}): SessionProfile => ({
  id: "p1",
  name: "web",
  host: "10.0.0.1",
  port: 22,
  user: "root",
  auth: { kind: "keychain", entry: "" },
  passwordRequired: false,
  createdAt: 0,
  ...over,
});

describe("sanitizeForm", () => {
  it("清空密码 / 口令与一次性字段，保留连接参数", () => {
    const form = {
      ...EMPTY_CONNECT_FORM,
      host: "10.0.0.1",
      user: "root",
      password: "secret",
      passphrase: "pp",
      savePassword: true,
      saveProfile: true,
      replaceTabId: "old-id",
    };
    const clean = sanitizeForm(form);
    expect(clean.password).toBe("");
    expect(clean.passphrase).toBe("");
    expect(clean.savePassword).toBe(false);
    expect(clean.saveProfile).toBe(false);
    expect(clean.replaceTabId).toBe("");
    expect(clean.host).toBe("10.0.0.1");
    expect(clean.user).toBe("root");
  });
});

describe("sortProfiles", () => {
  const a = profile({ id: "a", name: "b", lastUsedAt: 10 });
  const b = profile({ id: "b", name: "a", lastUsedAt: 10 });
  const c = profile({ id: "c", name: "c", lastUsedAt: 20 });

  it("最近连接优先，其次按名称排序", () => {
    expect(sortProfiles([a, b, c]).map((p) => p.id)).toEqual(["c", "b", "a"]);
  });

  it("手动顺序优先于最近连接时间", () => {
    expect(sortProfiles([a, b, c], ["a", "c"]).map((p) => p.id)).toEqual(["a", "c", "b"]);
  });
});

describe("parseRestoredTabs / toSavedTabs", () => {
  const validRestore = {
    ...EMPTY_CONNECT_FORM,
    host: "10.0.0.1",
    user: "root",
    password: "secret",
    passphrase: "pp",
    savePassword: true,
    saveProfile: true,
    replaceTabId: "old",
  };

  it("恢复合法标签并清空敏感字段，跳过非法项", () => {
    const tabs = parseRestoredTabs([
      { id: "pending-abc", title: "Web", restore: validRestore },
      { id: "no-host", title: "bad", restore: { ...EMPTY_CONNECT_FORM, host: "", user: "root" } },
      { id: "no-restore" },
      { title: "", restore: { ...EMPTY_CONNECT_FORM, host: "h", user: "u" } },
    ]);
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toMatchObject({
      sessionId: "pending-abc",
      title: "Web",
      status: "closed",
      pending: true,
    });
    expect(tabs[0].restore.password).toBe("");
    expect(tabs[0].restore.passphrase).toBe("");
    expect(tabs[0].restore.savePassword).toBe(false);
    expect(tabs[0].restore.replaceTabId).toBe("");
    expect(tabs[0].restore.host).toBe("10.0.0.1");
    expect(tabs[1].sessionId.startsWith("pending-")).toBe(true);
    expect(tabs[1].title).toBe("u@h");
  });

  it("非数组返回空，且最多恢复 20 个", () => {
    expect(parseRestoredTabs(null)).toEqual([]);
    expect(parseRestoredTabs("bad")).toEqual([]);
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: `t${i}`,
      title: `t${i}`,
      restore: validRestore,
    }));
    expect(parseRestoredTabs(many)).toHaveLength(20);
  });

  it("toSavedTabs 过滤缺 host/user 的标签并脱敏", () => {
    const tab: Tab = {
      sessionId: "s1",
      title: "Web",
      fingerprint: "SHA256:x",
      status: "connected",
      restore: validRestore,
    };
    const invalid: Tab = {
      ...tab,
      sessionId: "s2",
      restore: { ...EMPTY_CONNECT_FORM, host: " ", user: "root" },
    };
    const saved = toSavedTabs([tab, invalid]);
    expect(saved).toEqual([
      { id: "s1", title: "Web", restore: sanitizeForm(validRestore) },
    ]);
    const ui = buildUiState([tab, invalid], ["p1"], ["g"], ["/tmp"], true, ["ls"]);
    expect(ui.version).toBe(1);
    expect(ui.tabs).toHaveLength(1);
    expect(ui.sftpFollow).toBe(true);
  });
});

describe("profileToForm / profileNotice", () => {
  it("按认证方式映射表单字段", () => {
    expect(profileToForm(profile({ auth: { kind: "keychain", entry: "" } }))).toMatchObject({
      host: "10.0.0.1",
      port: "22",
      user: "root",
      identityPath: "",
      useAgent: false,
      profileId: "p1",
    });
    expect(
      profileToForm(profile({ auth: { kind: "privateKey", path: "/k" } })).identityPath,
    ).toBe("/k");
    expect(profileToForm(profile({ auth: { kind: "agent" } })).useAgent).toBe(true);
  });

  it("按状态与认证方式给出提示文案", () => {
    expect(profileNotice(profile({ passwordRequired: true }))).toContain("未从其他客户端迁移");
    expect(
      profileNotice(profile({ passwordRequired: true, auth: { kind: "privateKey", path: "/k" } })),
    ).toContain("口令未迁移");
    expect(profileNotice(profile())).toContain("钥匙串");
    expect(profileNotice(profile({ auth: { kind: "privateKey", path: "/k" } }))).toContain(
      "私钥认证",
    );
    expect(profileNotice(profile({ auth: { kind: "agent" } }))).toBeNull();
  });
});

describe("normalizeSnippets / normalizeTasks", () => {
  it("片段：过滤空命令，缺省名称回退命令，enter 默认 true", () => {
    const snippets = normalizeSnippets([
      { command: "ls -la" },
      { command: "   " },
      { id: "x", name: "pwd", command: "pwd", enter: false },
      null,
    ]);
    expect(snippets).toHaveLength(2);
    expect(snippets[0].name).toBe("ls -la");
    expect(snippets[0].enter).toBe(true);
    expect(snippets[0].id).toBeTruthy();
    expect(snippets[1]).toEqual({ id: "x", name: "pwd", command: "pwd", enter: false });
  });

  it("任务：过滤空命令，保留合法字段", () => {
    const tasks = normalizeTasks([
      { commands: ["a", " ", "b"], id: "t1", name: "T", profiles: ["p", "x", 3], delayMs: 500 },
      { commands: [] },
      { commands: ["x"], delayMs: "fast" },
    ]);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toEqual({
      commands: ["a", "b"],
      id: "t1",
      name: "T",
      profiles: ["p", "x"],
      delayMs: 500,
    });
    expect(tasks[1].delayMs).toBeUndefined();
  });
});

describe("parseRawTarget", () => {
  it("解析 user@host:port", () => {
    expect(parseRawTarget("user@host:2222")).toEqual({ host: "host", user: "user", port: "2222" });
    expect(parseRawTarget("host")).toEqual({ host: "host", user: "", port: "22" });
    expect(parseRawTarget("user@host")).toEqual({ host: "host", user: "user", port: "22" });
    expect(parseRawTarget("host:abc")).toEqual({ host: "host:abc", user: "", port: "22" });
    expect(parseRawTarget("host:70000")).toEqual({ host: "host:70000", user: "", port: "22" });
  });
});

describe("clamp / formatClock / canonicalJson", () => {
  it("侧栏宽度与字号钳制", () => {
    expect(clampSidebarWidth(100)).toBe(180);
    expect(clampSidebarWidth(9999)).toBe(520);
    expect(clampSidebarWidth(Number.NaN)).toBe(280);
    expect(clampSidebarWidth(300.6)).toBe(301);
    expect(clampFontSize(100)).toBe(32);
    expect(clampFontSize(1)).toBe(8);
    expect(clampFontSize(14.4)).toBe(14);
  });

  it("分屏比例钳制在 20%–80%，非法值回退 50%", () => {
    expect(clampSplitRatio(0.1)).toBe(0.2);
    expect(clampSplitRatio(0.95)).toBe(0.8);
    expect(clampSplitRatio(0.35)).toBe(0.35);
    expect(clampSplitRatio(Number.NaN)).toBe(0.5);
  });

  it("时间格式化为 HH:MM:SS", () => {
    expect(formatClock(new Date(2026, 0, 1, 9, 5, 7).getTime())).toBe("09:05:07");
  });

  it("canonicalJson 忽略对象键顺序", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe(
      canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
    );
  });
});
