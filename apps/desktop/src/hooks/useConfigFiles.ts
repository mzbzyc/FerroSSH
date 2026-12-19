import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as cfg from "../config";
import type {
  ConfigOpenKind,
  ConfigSnapshot,
  Keybinding,
  TaskDef,
  ThemeFile,
  WorkspaceSummary,
} from "../config";
import { normalizeBindings } from "../keybindings";
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from "../settings";
import {
  buildUiState,
  canonicalJson,
  isString,
  normalizeSnippets,
  normalizeTasks,
  parseRestoredTabs,
  type Tab,
} from "../appModel";
import type { Notification } from "../appTypes";
import type { Snippet } from "../types";
import { t } from "../i18n";

interface Options {
  tabs: Tab[];
  notify: (text: string, kind?: Notification["kind"]) => void;
  onRestoreTabs: (tabs: Tab[]) => void;
}

/**
 * 文件化配置（M9）：加载 / 热重载 / 防抖保存 settings、snippets、keybindings、tasks、
 * 界面状态，以及自定义主题的导入与删除。
 */
export function useConfigFiles({ tabs, notify, onRestoreTabs }: Options) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [configReady, setConfigReady] = useState(false);
  const [configDir, setConfigDir] = useState("");
  const [configPortable, setConfigPortable] = useState(false);
  const [themes, setThemes] = useState<ThemeFile[]>([]);
  const [tasks, setTasks] = useState<TaskDef[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [keybindings, setKeybindings] = useState<Keybinding[]>([]);
  const [profileOrder, setProfileOrder] = useState<string[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [sftpFollow, setSftpFollow] = useState(true);
  const [recentCommands, setRecentCommands] = useState<string[]>([]);
  const [snippets, setSnippets] = useState<Snippet[]>([]);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const themesRef = useRef(themes);
  themesRef.current = themes;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const keybindingsRef = useRef(keybindings);
  keybindingsRef.current = keybindings;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const profileOrderRef = useRef(profileOrder);
  profileOrderRef.current = profileOrder;

  // 文件持久化基准（与磁盘一致的内容；用于去重与热重载比较）
  const savedSettingsRef = useRef("");
  const savedSnippetsRef = useRef("");
  const savedBindingsRef = useRef("");
  const savedTasksRef = useRef("");
  const savedStateRef = useRef("");
  const reloadRef = useRef<(manual?: boolean) => void>(() => {});

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  /** 把配置快照应用到界面（启动加载与手动重新加载共用） */
  const applySnapshot = useCallback(
    (snap: ConfigSnapshot, initial: boolean) => {
      const nextSettings = normalizeSettings(snap.settings);
      const nextSnippets = normalizeSnippets(snap.snippets);
      const nextBindings = normalizeBindings(snap.keybindings);
      const nextTasks = normalizeTasks(snap.tasks);
      const state = snap.state ?? {};
      const nextOrder = Array.isArray(state.profileOrder)
        ? state.profileOrder.filter(isString)
        : [];
      const nextCollapsed = Array.isArray(state.collapsedGroups)
        ? state.collapsedGroups.filter(isString)
        : [];
      const nextFavorites = Array.isArray(state.sftpFavorites)
        ? state.sftpFavorites.filter(
            (item): item is string => typeof item === "string" && item.startsWith("/"),
          )
        : [];
      const nextFollow = state.sftpFollow !== false;
      const nextRecent = Array.isArray(state.recentCommands)
        ? state.recentCommands.filter(isString)
        : [];

      savedSettingsRef.current = canonicalJson(nextSettings);
      savedSnippetsRef.current = canonicalJson(nextSnippets);
      savedBindingsRef.current = canonicalJson(nextBindings);
      savedTasksRef.current = canonicalJson(nextTasks);

      setSettings(nextSettings);
      setSnippets(nextSnippets);
      setKeybindings(nextBindings);
      setTasks(nextTasks);
      setThemes(snap.themes ?? []);
      setWorkspaces(snap.workspaces ?? []);
      setConfigDir(snap.configDir);
      setConfigPortable(snap.portable);
      setProfileOrder(nextOrder);
      setCollapsedGroups(nextCollapsed);
      setFavorites(nextFavorites);
      setSftpFollow(nextFollow);
      setRecentCommands(nextRecent);

      if (initial) {
        const restored = parseRestoredTabs(state.tabs);
        onRestoreTabs(restored);
        savedStateRef.current = canonicalJson(
          buildUiState(restored, nextOrder, nextCollapsed, nextFavorites, nextFollow, nextRecent),
        );
      } else {
        savedStateRef.current = canonicalJson(
          buildUiState(
            tabsRef.current,
            nextOrder,
            nextCollapsed,
            nextFavorites,
            nextFollow,
            nextRecent,
          ),
        );
      }
    },
    [onRestoreTabs],
  );

  // 启动：加载文件化配置（首次运行时迁移旧版 localStorage 配置）
  useEffect(() => {
    let disposed = false;
    const legacy = cfg.readLegacyConfig();
    cfg
      .configLoad(legacy)
      .then((snap) => {
        if (disposed) return;
        applySnapshot(snap, true);
        if (legacy) cfg.clearLegacyConfig();
        setConfigReady(true);
        if (snap.errors.length > 0) {
          notify(
            t("notice.configProblemsFallback", { count: snap.errors.length, first: snap.errors[0] }),
            "warn",
          );
        }
      })
      .catch((err) => {
        if (disposed) return;
        setConfigReady(true);
        notify(t("notice.configLoadFailed", { error: String(err) }), "error");
      });
    return () => {
      disposed = true;
    };
  }, [applySnapshot, notify]);

  /** 重新从磁盘加载配置（外部编辑文件后热加载 / 命令面板手动触发） */
  const reloadConfigFromDisk = useCallback(
    async (manual = false) => {
      try {
        const snap = await cfg.configLoad(null);
        let changed = false;
        const nextSettings = normalizeSettings(snap.settings);
        const settingsJson = canonicalJson(nextSettings);
        if (settingsJson !== savedSettingsRef.current) {
          savedSettingsRef.current = settingsJson;
          setSettings(nextSettings);
          changed = true;
        }
        const nextSnippets = normalizeSnippets(snap.snippets);
        const snippetsJson = canonicalJson(nextSnippets);
        if (snippetsJson !== savedSnippetsRef.current) {
          savedSnippetsRef.current = snippetsJson;
          setSnippets(nextSnippets);
          changed = true;
        }
        const nextBindings = normalizeBindings(snap.keybindings);
        const bindingsJson = canonicalJson(nextBindings);
        if (bindingsJson !== savedBindingsRef.current) {
          savedBindingsRef.current = bindingsJson;
          setKeybindings(nextBindings);
          changed = true;
        }
        const nextTasks = normalizeTasks(snap.tasks);
        const tasksJson = canonicalJson(nextTasks);
        if (tasksJson !== savedTasksRef.current) {
          savedTasksRef.current = tasksJson;
          setTasks(nextTasks);
          changed = true;
        }
        const nextThemes = snap.themes ?? [];
        if (canonicalJson(nextThemes) !== canonicalJson(themesRef.current)) {
          setThemes(nextThemes);
          changed = true;
        }
        const nextWorkspaces = snap.workspaces ?? [];
        if (canonicalJson(nextWorkspaces) !== canonicalJson(workspacesRef.current)) {
          setWorkspaces(nextWorkspaces);
          changed = true;
        }
        if (snap.errors.length > 0) {
          notify(t("notice.configProblems", { count: snap.errors.length, first: snap.errors[0] }), "warn");
        }
        if (changed) notify(t("notice.configReloaded"), "info");
        else if (manual) notify(t("notice.configUpToDate"), "info");
      } catch (err) {
        notify(t("notice.configReloadFailed", { error: String(err) }), "error");
      }
    },
    [notify],
  );
  reloadRef.current = (manual?: boolean) => void reloadConfigFromDisk(manual);

  // 配置文件监视：外部修改后自动重新加载（忽略应用自身写入触发的变更）
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | null = null;
    cfg
      .onConfigChanged((files) => {
        const relevant = files.filter((file) => file !== "state.json");
        if (relevant.length === 0) return;
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = null;
          reloadRef.current(false);
        }, 150);
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  // 设置 / 片段 / 快捷键 / 任务 / 界面状态 -> 防抖写入配置文件
  useEffect(() => {
    if (!configReady) return;
    const json = canonicalJson(settings);
    if (json === savedSettingsRef.current) return;
    const timer = window.setTimeout(() => {
      savedSettingsRef.current = json;
      void cfg
        .configSaveSettings(settings)
        .catch((err) => notify(t("notice.saveSettingsFailed", { error: String(err) }), "error"));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [configReady, settings, notify]);

  useEffect(() => {
    if (!configReady) return;
    const json = canonicalJson(snippets);
    if (json === savedSnippetsRef.current) return;
    const timer = window.setTimeout(() => {
      savedSnippetsRef.current = json;
      void cfg
        .configSaveSnippets(snippets)
        .catch((err) => notify(t("notice.saveSnippetsFailed", { error: String(err) }), "error"));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [configReady, snippets, notify]);

  useEffect(() => {
    if (!configReady) return;
    const json = canonicalJson(keybindings);
    if (json === savedBindingsRef.current) return;
    const timer = window.setTimeout(() => {
      savedBindingsRef.current = json;
      void cfg
        .configSaveKeybindings(keybindings)
        .catch((err) => notify(t("notice.saveBindingsFailed", { error: String(err) }), "error"));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [configReady, keybindings, notify]);

  useEffect(() => {
    if (!configReady) return;
    const json = canonicalJson(tasks);
    if (json === savedTasksRef.current) return;
    const timer = window.setTimeout(() => {
      savedTasksRef.current = json;
      void cfg
        .configSaveTasks(tasks)
        .catch((err) => notify(t("notice.saveTasksFailed", { error: String(err) }), "error"));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [configReady, tasks, notify]);

  useEffect(() => {
    if (!configReady) return;
    const state = buildUiState(
      tabs,
      profileOrder,
      collapsedGroups,
      favorites,
      sftpFollow,
      recentCommands,
    );
    const json = canonicalJson(state);
    if (json === savedStateRef.current) return;
    const timer = window.setTimeout(() => {
      savedStateRef.current = json;
      void cfg.configSaveState(state).catch(() => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [configReady, tabs, profileOrder, collapsedGroups, favorites, sftpFollow, recentCommands]);

  const openConfig = (kind: ConfigOpenKind) => {
    void cfg.configOpen(kind).catch((err) => notify(t("notice.configOpenFailed", { error: String(err) }), "error"));
  };

  const importTheme = async () => {
    try {
      const picked = await open({
        multiple: false,
        title: t("notice.themePickedTitle"),
        filters: [
          { name: t("notice.themePickedFilter"), extensions: ["json"] },
          { name: t("notice.allFiles"), extensions: ["*"] },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const theme = await cfg.configImportThemeFile(picked);
      if (theme.error) {
        notify(t("notice.themeInvalid", { error: theme.error }), "error");
        return;
      }
      setThemes((prev) =>
        [...prev.filter((item) => item.id !== theme.id), theme].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
      );
      updateSettings({ customTheme: theme.id });
      notify(t("notice.themeImported", { name: theme.name }), "ok");
    } catch (err) {
      notify(t("notice.themeImportFailed", { error: String(err) }), "error");
    }
  };

  const deleteTheme = async (id: string) => {
    try {
      await cfg.configDeleteTheme(id);
      setThemes((prev) => prev.filter((theme) => theme.id !== id));
      if (settings.customTheme === id) updateSettings({ customTheme: "" });
      notify(t("notice.themeDeleted"), "info");
    } catch (err) {
      notify(t("notice.themeDeleteFailed", { error: String(err) }), "error");
    }
  };

  return {
    settings,
    setSettings,
    updateSettings,
    configReady,
    configDir,
    configPortable,
    themes,
    setThemes,
    tasks,
    setTasks,
    workspaces,
    setWorkspaces,
    keybindings,
    setKeybindings,
    profileOrder,
    setProfileOrder,
    collapsedGroups,
    setCollapsedGroups,
    favorites,
    setFavorites,
    sftpFollow,
    setSftpFollow,
    recentCommands,
    setRecentCommands,
    snippets,
    setSnippets,
    themesRef,
    tasksRef,
    keybindingsRef,
    workspacesRef,
    profileOrderRef,
    reloadConfigFromDisk,
    openConfig,
    importTheme,
    deleteTheme,
  };
}
