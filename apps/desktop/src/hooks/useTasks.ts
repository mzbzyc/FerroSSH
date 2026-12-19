import { useRef, type MutableRefObject } from "react";
import * as api from "../api";
import type { Tab } from "../appModel";
import type { Notification } from "../appTypes";
import type { TaskDef } from "../config";
import type { SessionProfile } from "../types";
import { t } from "../i18n";

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

interface Options {
  tabsRef: MutableRefObject<Tab[]>;
  profilesRef: MutableRefObject<SessionProfile[]>;
  tasksRef: MutableRefObject<TaskDef[]>;
  notify: (text: string, kind?: Notification["kind"]) => void;
}

/** M11 登录后任务：Shell 就绪后按 tasks.json 匹配当前会话并依次发送命令。 */
export function useTasks({ tabsRef, profilesRef, tasksRef, notify }: Options) {
  const tasksRanRef = useRef<Set<string>>(new Set());

  /** 在 Shell 就绪后执行匹配 tasks.json 的任务（force=true 时忽略“已执行过”标记） */
  const runTasksForSession = async (sessionId: string, force = false) => {
    if (!force && tasksRanRef.current.has(sessionId)) return;
    const tab = tabsRef.current.find((item) => item.sessionId === sessionId);
    if (!tab) return;
    const profile = tab.restore.profileId
      ? profilesRef.current.find((item) => item.id === tab.restore.profileId)
      : undefined;
    const targets = [
      tab.restore.profileId,
      profile?.name,
      tab.restore.host,
      `${tab.restore.user}@${tab.restore.host}`,
      tab.title,
    ]
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .map((item) => item.trim());
    const matched = tasksRef.current.filter((task) => {
      const list = Array.isArray(task.profiles)
        ? task.profiles.map((item) => item.trim()).filter(Boolean)
        : [];
      if (list.length === 0) return true;
      return list.some((item) => targets.includes(item));
    });
    if (matched.length === 0) {
      if (force) notify(t("notice.taskNoMatch"), "info");
      return;
    }
    tasksRanRef.current.add(sessionId);
    for (const task of matched) {
      const delay = typeof task.delayMs === "number" && task.delayMs >= 0 ? task.delayMs : 500;
      await sleep(delay);
      const commands = task.commands.filter((command) => command.trim().length > 0);
      for (const command of commands) {
        await api.writeSession(sessionId, `${command}\n`).catch(() => {});
        await sleep(120);
      }
      notify(
        t("notice.taskExecuted", {
          name: task.name || task.id || "unnamed",
          count: commands.length,
        }),
        "ok",
      );
    }
  };

  return { runTasksForSession };
}
