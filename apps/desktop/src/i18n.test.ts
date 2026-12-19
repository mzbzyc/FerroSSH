import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getLanguage,
  normalizeLanguagePreference,
  resolveLanguage,
  setLanguage,
  subscribeLanguage,
  t,
} from "./i18n";
import { zhCN } from "./locales/zh-CN";
import { enUS } from "./locales/en-US";

afterEach(() => {
  setLanguage("zh-CN");
});

describe("i18n", () => {
  it("语言偏好归一化与系统语言解析", () => {
    expect(normalizeLanguagePreference("zh-CN")).toBe("zh-CN");
    expect(normalizeLanguagePreference("en-US")).toBe("en-US");
    expect(normalizeLanguagePreference("system")).toBe("system");
    expect(normalizeLanguagePreference("ja-JP")).toBe("system");
    expect(normalizeLanguagePreference(null)).toBe("system");

    expect(resolveLanguage("system", "zh-CN")).toBe("zh-CN");
    expect(resolveLanguage("system", "zh-TW")).toBe("zh-CN");
    expect(resolveLanguage("system", "en-GB")).toBe("en-US");
    expect(resolveLanguage("system", "fr-FR")).toBe("en-US");
    expect(resolveLanguage("en-US", "zh-CN")).toBe("en-US");
    expect(resolveLanguage("zh-CN", "en-US")).toBe("zh-CN");
  });

  it("中英文文案键完整一致且非空", () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();
    expect(enKeys).toEqual(zhKeys);
    for (const key of zhKeys) {
      expect((zhCN as Record<string, string>)[key].trim().length).toBeGreaterThan(0);
      expect((enUS as Record<string, string>)[key].trim().length).toBeGreaterThan(0);
    }
  });

  it("切换语言后返回对应文案并通知订阅者", () => {
    expect(getLanguage()).toBe("zh-CN");
    expect(t("common.cancel")).toBe("取消");
    const listener = vi.fn();
    const unsubscribe = subscribeLanguage(listener);

    setLanguage("en-US");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getLanguage()).toBe("en-US");
    expect(t("common.cancel")).toBe("Cancel");
    expect(t("topbar.broadcastCount", { count: 3 })).toBe("Broadcast (3)");

    // 重复设置同一语言不再通知
    setLanguage("en-US");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setLanguage("zh-CN");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(t("common.cancel")).toBe("取消");
  });

  it("占位符替换保留缺失变量", () => {
    expect(t("notice.workspaceSaved", { name: "生产巡检", count: 2 })).toBe(
      "已保存工作区「生产巡检」（2 个标签）",
    );
    expect(t("topbar.tabPendingTitle")).toContain("{target}");
  });
});
