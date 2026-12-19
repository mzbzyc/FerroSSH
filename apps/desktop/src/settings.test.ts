import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  TERMINAL_SCHEME_OPTIONS,
  findCustomTheme,
  normalizeSettings,
  resolveTerminalFontFamily,
  resolveTheme,
  terminalThemeFor,
} from "./settings";
import type { ThemeFile } from "./config";

describe("normalizeSettings", () => {
  it("缺失或非对象时回退默认值", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings("bad")).toEqual(DEFAULT_SETTINGS);
  });

  it("合法字段保留，数值钳制到允许范围", () => {
    const s = normalizeSettings({
      theme: "light",
      customTheme: "ocean",
      terminalScheme: "dracula",
      terminalFontSize: 100,
      sidebarWidth: 10,
      downloadMode: "dir",
      downloadDir: "/tmp/dl",
      sftpShowHidden: true,
      sftpDualPane: true,
    });
    expect(s.theme).toBe("light");
    expect(s.customTheme).toBe("ocean");
    expect(s.terminalScheme).toBe("dracula");
    expect(s.terminalFontSize).toBe(32);
    expect(s.sidebarWidth).toBe(180);
    expect(s.downloadMode).toBe("dir");
    expect(s.downloadDir).toBe("/tmp/dl");
    expect(s.sftpShowHidden).toBe(true);
    expect(s.sftpDualPane).toBe(true);
  });

  it("终端字体与行高：裁剪空白、钳制范围、非法值回退", () => {
    const s = normalizeSettings({
      terminalFontFamily: "  JetBrains Mono  ",
      terminalLineHeight: 9,
    });
    expect(s.terminalFontFamily).toBe("JetBrains Mono");
    expect(s.terminalLineHeight).toBe(1.8);
    const low = normalizeSettings({ terminalLineHeight: 0.2, terminalFontFamily: 42 });
    expect(low.terminalLineHeight).toBe(1);
    expect(low.terminalFontFamily).toBe("");
    const bad = normalizeSettings({ terminalLineHeight: "tall" });
    expect(bad.terminalLineHeight).toBe(DEFAULT_SETTINGS.terminalLineHeight);
  });

  it("非法枚举值回退默认值", () => {
    const s = normalizeSettings({
      theme: "neon",
      terminalScheme: "neon",
      terminalFontSize: "big",
      sidebarWidth: null,
      downloadMode: "nope",
    });
    expect(s.theme).toBe(DEFAULT_SETTINGS.theme);
    expect(s.terminalScheme).toBe(DEFAULT_SETTINGS.terminalScheme);
    expect(s.terminalFontSize).toBe(DEFAULT_SETTINGS.terminalFontSize);
    expect(s.sidebarWidth).toBe(DEFAULT_SETTINGS.sidebarWidth);
    expect(s.downloadMode).toBe(DEFAULT_SETTINGS.downloadMode);
  });

  it("同名文件冲突策略：合法值保留，非法值回退 ask", () => {
    expect(normalizeSettings({ sftpConflictPolicy: "overwrite" }).sftpConflictPolicy).toBe(
      "overwrite",
    );
    expect(normalizeSettings({ sftpConflictPolicy: "skip" }).sftpConflictPolicy).toBe("skip");
    expect(normalizeSettings({ sftpConflictPolicy: "rename" }).sftpConflictPolicy).toBe("rename");
    expect(normalizeSettings({ sftpConflictPolicy: "ask" }).sftpConflictPolicy).toBe("ask");
    expect(normalizeSettings({ sftpConflictPolicy: "merge" }).sftpConflictPolicy).toBe(
      DEFAULT_SETTINGS.sftpConflictPolicy,
    );
    expect(normalizeSettings({}).sftpConflictPolicy).toBe("ask");
  });

  it("传输限速：取整并钳制到 0–102400 KB/s，非法值回退 0", () => {
    expect(normalizeSettings({ sftpRateLimitKB: 512 }).sftpRateLimitKB).toBe(512);
    expect(normalizeSettings({ sftpRateLimitKB: 12.6 }).sftpRateLimitKB).toBe(13);
    expect(normalizeSettings({ sftpRateLimitKB: -5 }).sftpRateLimitKB).toBe(0);
    expect(normalizeSettings({ sftpRateLimitKB: 999999 }).sftpRateLimitKB).toBe(102400);
    expect(normalizeSettings({ sftpRateLimitKB: "fast" }).sftpRateLimitKB).toBe(0);
    expect(normalizeSettings({}).sftpRateLimitKB).toBe(0);
  });
});

describe("resolveTheme", () => {
  it("system 按系统偏好解析，其余原样返回", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
});

describe("resolveTerminalFontFamily", () => {
  it("空串回退内置字体链，单字体追加回退，完整列表原样使用", () => {
    expect(resolveTerminalFontFamily("  ")).toContain("Cascadia Mono");
    expect(resolveTerminalFontFamily("Consolas")).toMatch(/^Consolas, .*monospace$/);
    expect(resolveTerminalFontFamily('"Fira Code", monospace')).toBe('"Fira Code", monospace');
  });
});

describe("terminalThemeFor", () => {
  it("auto 跟随解析后的主题", () => {
    expect(terminalThemeFor("auto", "dark").background).toBe("#0f172a");
    expect(terminalThemeFor("auto", "light").background).toBe("#f8fafc");
  });

  it("显式配色不随应用主题变化", () => {
    expect(terminalThemeFor("monokai", "light").background).toBe("#272822");
    expect(terminalThemeFor("dracula", "dark").background).toBe("#282a36");
  });

  it("自定义主题的 terminal 字段覆盖基础配色（空值忽略）", () => {
    const custom: ThemeFile = {
      id: "ocean",
      name: "Ocean",
      terminal: { background: "#123456", cursor: "   " },
    };
    const theme = terminalThemeFor("auto", "dark", custom);
    expect(theme.background).toBe("#123456");
    expect(theme.cursor).toBe("#38bdf8");
    expect(theme.foreground).toBe("#e2e8f0");
  });
});

describe("findCustomTheme / 选项列表", () => {
  it("按 id 查找可用主题，跳过损坏项", () => {
    const themes: ThemeFile[] = [
      { id: "a", name: "A", error: "broken" },
      { id: "b", name: "B" },
    ];
    expect(findCustomTheme(themes, "a")).toBeNull();
    expect(findCustomTheme(themes, "b")?.name).toBe("B");
    expect(findCustomTheme(themes, "")).toBeNull();
    expect(findCustomTheme(themes, "missing")).toBeNull();
  });

  it("配色选项包含 auto 与全部内置配色", () => {
    expect(TERMINAL_SCHEME_OPTIONS[0].id).toBe("auto");
    expect(TERMINAL_SCHEME_OPTIONS.map((o) => o.id)).toContain("monokai");
    expect(TERMINAL_SCHEME_OPTIONS.map((o) => o.id)).toContain("solarized-light");
  });
});

describe("界面语言设置", () => {
  it("默认跟随系统，合法值保留，非法值回退", () => {
    expect(DEFAULT_SETTINGS.language).toBe("system");
    expect(normalizeSettings({ language: "zh-CN" }).language).toBe("zh-CN");
    expect(normalizeSettings({ language: "en-US" }).language).toBe("en-US");
    expect(normalizeSettings({ language: "fr-FR" }).language).toBe("system");
    expect(normalizeSettings({}).language).toBe("system");
  });
});
