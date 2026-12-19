import { useSyncExternalStore } from "react";
import { zhCN, type MessageKey } from "./locales/zh-CN";
import { enUS } from "./locales/en-US";

/** 界面语言偏好：跟随系统 / 简体中文 / English */
export type LanguagePreference = "system" | "zh-CN" | "en-US";
/** 实际生效的界面语言 */
export type ResolvedLanguage = "zh-CN" | "en-US";

export const LANGUAGE_PREFERENCES: LanguagePreference[] = ["system", "zh-CN", "en-US"];

const DICTIONARIES: Record<ResolvedLanguage, Record<MessageKey, string>> = {
  "zh-CN": zhCN,
  "en-US": enUS,
};

/** 把任意输入归一化为合法的语言偏好（非法值回退 system） */
export function normalizeLanguagePreference(raw: unknown): LanguagePreference {
  return LANGUAGE_PREFERENCES.includes(raw as LanguagePreference)
    ? (raw as LanguagePreference)
    : "system";
}

/** 根据偏好与系统语言解析实际语言：中文系统（zh*）用简体中文，其余用英文 */
export function resolveLanguage(
  preference: LanguagePreference,
  systemLanguage?: string,
): ResolvedLanguage {
  if (preference === "zh-CN" || preference === "en-US") return preference;
  const detected =
    systemLanguage ??
    (typeof navigator !== "undefined" ? navigator.language : "zh-CN") ??
    "zh-CN";
  return detected.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

let current: ResolvedLanguage = "zh-CN";
const listeners = new Set<() => void>();

export function getLanguage(): ResolvedLanguage {
  return current;
}

export function setLanguage(language: ResolvedLanguage): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = language;
  }
  if (language === current) return;
  current = language;
  for (const listener of listeners) listener();
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 取当前语言的文案，支持 {name} 占位符替换；缺失的变量原样保留 */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  const table = DICTIONARIES[current] ?? zhCN;
  const template = table[key] ?? zhCN[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/** 订阅语言变化并在语言切换时重新渲染组件 */
export function useI18n(): { t: typeof t; language: ResolvedLanguage } {
  const language = useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
  return { t, language };
}
