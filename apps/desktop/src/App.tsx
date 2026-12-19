import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ITheme } from "@xterm/xterm";
import * as api from "./api";
import * as cfg from "./config";
import type {
  ConfigOpenKind,
  ConfigSnapshot,
  Keybinding,
  TaskDef,
  ThemeFile,
  WorkspaceSummary,
} from "./config";
import {
  DEFAULT_SETTINGS,
  MAX_FONT_SIZE,
  MAX_SIDEBAR_WIDTH,
  MIN_FONT_SIZE,
  MIN_SIDEBAR_WIDTH,
  TERMINAL_SCHEME_DEFS,
  applyThemeToDocument,
  findCustomTheme,
  normalizeSettings,
  resolveTheme,
  terminalThemeFor,
  type ResolvedTheme,
  type Settings,
} from "./settings";
import {
  comboFromEvent,
  defaultBindingFor,
  displayCombo,
  getKeyContext,
  matchBinding,
  normalizeBindings,
} from "./keybindings";
import type {
  AuthRef,
  ConnectRequest,
  HostSummary,
  OpenTarget,
  SessionProfile,
  Snippet,
} from "./types";
import {
  ConnectDialog,
  EMPTY_CONNECT_FORM,
  type ConnectFormValues,
} from "./components/ConnectDialog";
import { CommandPalette, type PaletteCommand } from "./components/CommandPalette";
import { ExportDialog } from "./components/ExportDialog";
import { ForwardDialog } from "./components/ForwardDialog";
import { HostKeyDialog } from "./components/HostKeyDialog";
import { KeybindingsDialog } from "./components/KeybindingsDialog";
import { Menu } from "./components/Menu";
import { PromptDialog } from "./components/PromptDialog";
import { QuickOpen } from "./components/QuickOpen";
import { SessionSidebar } from "./components/SessionSidebar";
import { SettingsDialog } from "./components/SettingsDialog";
import { SftpPanel } from "./components/SftpPanel";
import { TerminalPane } from "./components/TerminalPane";
import { WorkspaceDialog } from "./components/WorkspaceDialog";
import { IconChevronDown, IconClose, IconSplit } from "./components/Icon";
import {
  buildUiState,
  canonicalJson,
  clampFontSize,
  clampSidebarWidth,
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  formatClock,
  isString,
  normalizeSnippets,
  normalizeTasks,
  parseRawTarget,
  parseRestoredTabs,
  profileNotice,
  profileToForm,
  sanitizeForm,
  sortProfiles,
  type Tab,
} from "./appModel";

interface PendingHostKey {
  values: ConnectFormValues;
  host: string;
  port: number;
  fingerprint: string;
}

type MenuKind = "split" | "snippets" | null;

type ConnectResult = "ok" | "hostkey" | "error";

interface Notification {
  id: number;
  time: number;
  kind: "info" | "ok" | "warn" | "error";
  text: string;
}

interface PromptState {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  onSubmit: (value: string) => void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export default function App() {
  const [hosts, setHosts] = useState<HostSummary[]>([]);
  const [hostsError, setHostsError] = useState<string | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [prefill, setPrefill] = useState<ConnectFormValues | null>(null);
  const [dialogNotice, setDialogNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [pendingHostKey, setPendingHostKey] = useState<PendingHostKey | null>(null);
  const [sftpOpen, setSftpOpen] = useState(false);

  // 主题 / 终端配色 / 下载与 SFTP 设置（持久化在 settings.json）
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() => {
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches;
    } catch {
      return false;
    }
  });

  // M9：文件化配置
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

  // M10 / M11：命令面板 / 快速打开 / 快捷键 / 工作区 / 通知
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [keybindingsOpen, setKeybindingsOpen] = useState(false);
  const [workspacesOpen, setWorkspacesOpen] = useState(false);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [toast, setToast] = useState<Notification | null>(null);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const sidebarDragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  /** 状态栏主机密钥指纹详情弹层 */
  const [fingerprintOpen, setFingerprintOpen] = useState(false);
  /** SFTP 传输中心进行中任务数（由 SftpPanel 通过 ferrossh-transfer-count 事件同步） */
  const [transferCount, setTransferCount] = useState(0);
  const [pendingWorkspaceName, setPendingWorkspaceName] = useState<string | null>(null);

  // 标签页交互
  const [renamingTab, setRenamingTab] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; sessionId: string } | null>(
    null,
  );
  const [tabListMenu, setTabListMenu] = useState<{ x: number; y: number } | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);

  // M4：分屏 / 广播输入 / 快捷片段 / 端口转发
  const [splitId, setSplitId] = useState<string | null>(null);
  /** 分屏比例（左侧面板占比），可拖动分隔条调整 */
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT_RATIO);
  const [resizingSplit, setResizingSplit] = useState(false);
  const splitDragRef = useRef<{ startX: number; startRatio: number; width: number } | null>(null);
  const terminalsRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<MenuKind>(null);
  const [broadcast, setBroadcast] = useState(false);
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [newName, setNewName] = useState("");
  const [newCmd, setNewCmd] = useState("");
  const [newEnter, setNewEnter] = useState(true);
  const [forwardOpen, setForwardOpen] = useState(false);

  // M5：FerroSSH 自己保存的会话 + MobaXterm 导入
  const [profiles, setProfiles] = useState<SessionProfile[]>([]);
  const [profilesError, setProfilesError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const activeTab = tabs.find((tab) => tab.sessionId === activeId) ?? null;

  // 最新值引用（供事件监听、异步流程读取，避免闭包拿到旧状态）
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const keybindingsRef = useRef(keybindings);
  keybindingsRef.current = keybindings;
  const themesRef = useRef(themes);
  themesRef.current = themes;
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const profileOrderRef = useRef(profileOrder);
  profileOrderRef.current = profileOrder;
  const splitIdRef = useRef(splitId);
  splitIdRef.current = splitId;

  // 文件持久化基准（与磁盘一致的内容；用于去重与热重载比较）
  const savedSettingsRef = useRef("");
  const savedSnippetsRef = useRef("");
  const savedBindingsRef = useRef("");
  const savedTasksRef = useRef("");
  const savedStateRef = useRef("");
  const toastTimerRef = useRef<number | null>(null);
  const notifSeqRef = useRef(1);
  const mruRef = useRef<string[]>([]);
  const tasksRanRef = useRef<Set<string>>(new Set());
  const commandsRef = useRef<PaletteCommand[]>([]);
  const runCommandRef = useRef<(id: string) => void>(() => {});
  const reloadRef = useRef<(manual?: boolean) => void>(() => {});

  const resolvedTheme = resolveTheme(settings.theme, systemPrefersLight);
  const customTheme = findCustomTheme(themes, settings.customTheme);
  const effectiveResolved: ResolvedTheme = customTheme
    ? customTheme.base === "light"
      ? "light"
      : "dark"
    : resolvedTheme;
  const terminalTheme: ITheme = useMemo(
    () => terminalThemeFor(settings.terminalScheme, effectiveResolved, customTheme),
    [settings.terminalScheme, effectiveResolved, customTheme],
  );

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  // 拖动侧栏右侧分隔线调整侧栏宽度（写入 settings.json 的 sidebarWidth）
  useEffect(() => {
    if (!resizingSidebar) return;
    const onMove = (event: PointerEvent) => {
      const drag = sidebarDragRef.current;
      if (!drag) return;
      updateSettings({
        sidebarWidth: clampSidebarWidth(drag.startWidth + (event.clientX - drag.startX)),
      });
    };
    const onUp = () => {
      sidebarDragRef.current = null;
      setResizingSidebar(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [resizingSidebar, updateSettings]);

  const startSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    sidebarDragRef.current = { startX: event.clientX, startWidth: settings.sidebarWidth };
    setResizingSidebar(true);
  };

  // 拖动分屏中间的分隔条调整左右比例（限制在 20%–80%，双击复位 50/50）
  useEffect(() => {
    if (!resizingSplit) return;
    const onMove = (event: PointerEvent) => {
      const drag = splitDragRef.current;
      if (!drag || drag.width <= 0) return;
      setSplitRatio(clampSplitRatio(drag.startRatio + (event.clientX - drag.startX) / drag.width));
    };
    const onUp = () => {
      splitDragRef.current = null;
      setResizingSplit(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [resizingSplit]);

  const startSplitResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const width = terminalsRef.current?.getBoundingClientRect().width ?? 0;
    if (width <= 0) return;
    splitDragRef.current = { startX: event.clientX, startRatio: splitRatio, width };
    setResizingSplit(true);
  };

  const notify = useCallback((text: string, kind: Notification["kind"] = "info") => {
    const item: Notification = { id: notifSeqRef.current++, time: Date.now(), kind, text };
    setNotifications((prev) => [item, ...prev].slice(0, 50));
    setToast(item);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 主题：深色 / 浅色 / 跟随系统（监听系统配色变化）
  useEffect(() => {
    let mq: MediaQueryList;
    try {
      mq = window.matchMedia("(prefers-color-scheme: light)");
    } catch {
      return;
    }
    const handler = (event: MediaQueryListEvent) => setSystemPrefersLight(event.matches);
    setSystemPrefersLight(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    applyThemeToDocument(resolvedTheme, customTheme);
  }, [resolvedTheme, customTheme]);

  // 自定义主题文件被删除后自动回退内置主题
  useEffect(() => {
    if (!configReady || !settings.customTheme) return;
    if (!themes.some((theme) => theme.id === settings.customTheme)) {
      updateSettings({ customTheme: "" });
    }
  }, [configReady, settings.customTheme, themes, updateSettings]);

  /** 把配置快照应用到界面（启动加载与手动重新加载共用） */
  const applySnapshot = useCallback((snap: ConfigSnapshot, initial: boolean) => {
    const nextSettings = normalizeSettings(snap.settings);
    const nextSnippets = normalizeSnippets(snap.snippets);
    const nextBindings = normalizeBindings(snap.keybindings);
    const nextTasks = normalizeTasks(snap.tasks);
    const state = snap.state ?? {};
    const nextOrder = Array.isArray(state.profileOrder) ? state.profileOrder.filter(isString) : [];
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
      setTabs(restored);
      setActiveId(restored[0]?.sessionId ?? null);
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
  }, []);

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
            `配置文件有 ${snap.errors.length} 处问题，已回退默认值：${snap.errors[0]}`,
            "warn",
          );
        }
      })
      .catch((err) => {
        if (disposed) return;
        setConfigReady(true);
        notify(`加载配置文件失败，使用默认设置：${String(err)}`, "error");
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
          notify(`配置文件有 ${snap.errors.length} 处问题：${snap.errors[0]}`, "warn");
        }
        if (changed) notify("配置文件已从磁盘重新加载", "info");
        else if (manual) notify("配置已是最新（与磁盘内容一致）", "info");
      } catch (err) {
        notify(`重新加载配置失败：${String(err)}`, "error");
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
        .catch((err) => notify(`保存 settings.json 失败：${String(err)}`, "error"));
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
        .catch((err) => notify(`保存 snippets.json 失败：${String(err)}`, "error"));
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
        .catch((err) => notify(`保存 keybindings.json 失败：${String(err)}`, "error"));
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
        .catch((err) => notify(`保存 tasks.json 失败：${String(err)}`, "error"));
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

  const refreshHosts = useCallback(async () => {
    try {
      const list = await api.listHosts();
      setHosts(list);
      setHostsError(null);
    } catch (err) {
      setHostsError(String(err));
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    try {
      const list = await api.listProfiles();
      setProfiles(sortProfiles(list, profileOrderRef.current));
      setProfilesError(null);
    } catch (err) {
      setProfilesError(String(err));
    }
  }, []);

  useEffect(() => {
    void refreshHosts();
    void refreshProfiles();
  }, [refreshHosts, refreshProfiles]);

  // 会话顺序变化（配置加载 / 拖拽）后重新排序
  useEffect(() => {
    setProfiles((prev) => (prev.length ? sortProfiles(prev, profileOrder) : prev));
  }, [profileOrder]);

  /** 命令行参数 / ssh:// URL 传入的连接目标：打开连接弹窗并预填 */
  const openTarget = (target: OpenTarget) => {
    setConnectError(null);
    setPendingHostKey(null);
    setPrefill({
      ...EMPTY_CONNECT_FORM,
      label: target.user ? `${target.user}@${target.host}` : target.host,
      host: target.host,
      port: String(target.port || 22),
      user: target.user ?? "",
    });
    setDialogNotice(null);
    setDialogOpen(true);
  };

  // 启动参数（首次启动）与单实例二次启动转发（cli://open / cli://workspace）
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .takeLaunchTarget()
      .then((target) => {
        if (!disposed && target) openTarget(target);
      })
      .catch(() => {});
    void api
      .onCliOpen((target) => openTarget(target))
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
    // 仅在挂载时注册一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --workspace 启动参数：等配置加载完成后再按名称查找工作区
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void cfg
      .takeLaunchWorkspace()
      .then((name) => {
        if (!disposed && name) setPendingWorkspaceName(name);
      })
      .catch(() => {});
    void cfg
      .onCliWorkspace((name) => setPendingWorkspaceName(name))
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const openDialog = (
    values?: ConnectFormValues,
    notice?: string | null,
    replaceTabId?: string,
  ) => {
    setConnectError(null);
    setPendingHostKey(null);
    setPrefill(
      values ? { ...values, replaceTabId: replaceTabId ?? values.replaceTabId ?? "" } : null,
    );
    setDialogNotice(notice ?? null);
    setDialogOpen(true);
  };

  /**
   * 建连主流程。
   * trustHostKey=false 为首次尝试：后端严格校验 known_hosts；
   * 收到 hostKeyUnknown 时弹出指纹确认框，用户确认后以 trustHostKey=true 重试。
   */
  const handleConnect = async (
    values: ConnectFormValues,
    trustHostKey = false,
    silentHostKey = false,
    onConnected?: (sessionId: string) => void,
  ): Promise<ConnectResult> => {
    setBusy(true);
    setConnectError(null);
    try {
      const req: ConnectRequest = {
        host: values.host.trim(),
        port: Number(values.port) || 22,
        user: values.user.trim(),
        password: values.password ? values.password : null,
        identityPath: values.identityPath.trim() ? values.identityPath.trim() : null,
        passphrase: values.passphrase ? values.passphrase : null,
        useAgent: values.useAgent,
        agentSock: values.agentSock.trim() ? values.agentSock.trim() : null,
        trustHostKey,
        savePassword: values.savePassword,
        jump: values.jump.trim() ? values.jump.trim() : null,
        profileId: values.profileId ? values.profileId : null,
      };
      const res = await api.connect(req);
      onConnected?.(res.sessionId);
      const tab: Tab = {
        sessionId: res.sessionId,
        title: values.label.trim() || `${req.user}@${req.host}`,
        fingerprint: res.fingerprint,
        status: "connected",
        pending: false,
        restore: sanitizeForm(values),
      };
      const replaceId = values.replaceTabId;
      setTabs((prev) =>
        replaceId && prev.some((t) => t.sessionId === replaceId)
          ? prev.map((t) => (t.sessionId === replaceId ? tab : t))
          : [...prev, tab],
      );
      setActiveId(res.sessionId);
      setDialogOpen(false);
      setPendingHostKey(null);
      setDialogNotice(null);

      // 连接成功后保存为会话（只保存认证方式引用，不落明文密码 / 口令）
      if (values.saveProfile && !values.profileId) {
        const auth: AuthRef = values.useAgent
          ? { kind: "agent" }
          : values.identityPath.trim()
            ? { kind: "privateKey", path: values.identityPath.trim() }
            : { kind: "keychain", entry: "" };
        const passwordRequired =
          !values.useAgent &&
          (values.identityPath.trim()
            ? values.passphrase !== ""
            : values.password !== "" && !values.savePassword);
        try {
          await api.saveProfile({
            id: "",
            name: values.label.trim() || `${req.user}@${req.host}`,
            host: req.host,
            port: req.port,
            user: req.user,
            auth,
            group: values.group.trim() ? values.group.trim() : null,
            colorTag: values.colorTag ? values.colorTag : null,
            jump: req.jump,
            passwordRequired,
            createdAt: 0,
          });
        } catch (err) {
          console.warn("保存会话失败", err);
        }
      }
      if (values.profileId || values.saveProfile) {
        void refreshProfiles();
      }
      return "ok";
    } catch (err) {
      const ce = api.normalizeConnectError(err);
      if (ce.kind === "hostKeyUnknown") {
        if (!silentHostKey) {
          setPendingHostKey({
            values,
            host: ce.host,
            port: ce.port,
            fingerprint: ce.fingerprint,
          });
        }
        return "hostkey";
      } else if (ce.kind === "hostKeyMismatch") {
        setPendingHostKey(null);
        setConnectError(
          `主机密钥与 known_hosts 记录不一致，连接已被阻断（可能是中间人攻击）。\n` +
            `期望：${ce.expected}\n实际：${ce.actual}\n` +
            `若确认服务器更换了密钥，请手动删除 ~/.ferrossh/known_hosts 中对应记录后重试。`,
        );
        return "error";
      } else {
        setConnectError(ce.message);
        return "error";
      }
    } finally {
      setBusy(false);
    }
  };

  /** 确认未知主机密钥后重试；失败时把连接弹窗打开以显示错误 */
  const trustPendingHostKey = async () => {
    if (!pendingHostKey) return;
    const values = pendingHostKey.values;
    const result = await handleConnect(values, true);
    if (result === "error") {
      setPendingHostKey(null);
      setPrefill({ ...values, replaceTabId: "" });
      setDialogNotice(null);
      setDialogOpen(true);
    }
  };

  const handleClosed = useCallback((sessionId: string, reason: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.sessionId === sessionId ? { ...tab, status: "closed", reason } : tab,
      ),
    );
  }, []);

  /** 终端上报当前目录（cd 命令或 OSC 7） */
  const setTabCwd = useCallback((sessionId: string, cwd: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.sessionId === sessionId && tab.cwd !== cwd ? { ...tab, cwd } : tab,
      ),
    );
  }, []);

  /** SFTP 首次解析出家目录：只在尚未记录时写入 */
  const setTabHome = useCallback((sessionId: string, home: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.sessionId === sessionId && !tab.home ? { ...tab, home } : tab,
      ),
    );
  }, []);

  const closeTab = (sessionId: string) => {
    const target = tabsRef.current.find((tab) => tab.sessionId === sessionId);
    if (target && !target.pending) {
      void api.disconnectSession(sessionId).catch(() => {});
    }
    const index = tabsRef.current.findIndex((tab) => tab.sessionId === sessionId);
    const next = tabsRef.current.filter((tab) => tab.sessionId !== sessionId);
    setTabs(next);

    if (renamingTab === sessionId) setRenamingTab(null);
    if (splitId === sessionId) setSplitId(null);
    if (activeId === sessionId) {
      if (splitId && splitId !== sessionId && next.some((tab) => tab.sessionId === splitId)) {
        // 关闭的是当前聚焦面板：把分屏的另一半提升为主面板
        setActiveId(splitId);
        setSplitId(null);
      } else {
        const fallback = next[index] ?? next[index - 1] ?? null;
        setActiveId(fallback ? fallback.sessionId : null);
      }
    }
  };

  /** 点击标签：若点的是分屏的另一半则交换主 / 副面板 */
  const activateTab = (sessionId: string) => {
    if (splitId && sessionId === splitId) {
      setSplitId(activeId);
      setActiveId(sessionId);
    } else {
      setActiveId(sessionId);
    }
  };

  const activatePane = useCallback(
    (sessionId: string) => {
      if (sessionId === activeId) return;
      if (splitId && sessionId === splitId) {
        // 点中分屏的另一半：交换主 / 副面板
        setSplitId(activeId);
        setActiveId(sessionId);
      } else {
        setActiveId(sessionId);
      }
    },
    [activeId, splitId],
  );

  // 标签最近使用顺序（Ctrl+Tab）
  useEffect(() => {
    if (!activeId) return;
    const valid = new Set(tabs.map((tab) => tab.sessionId));
    mruRef.current = [
      activeId,
      ...mruRef.current.filter((id) => id !== activeId && valid.has(id)),
    ];
  }, [activeId, tabs]);

  const startRename = (tab: Tab) => {
    setRenamingTab(tab.sessionId);
    setRenameValue(tab.title);
  };

  const commitRename = (sessionId: string) => {
    const title = renameValue.trim();
    if (title) {
      setTabs((prev) =>
        prev.map((tab) =>
          tab.sessionId === sessionId
            ? { ...tab, title, restore: { ...tab.restore, label: title } }
            : tab,
        ),
      );
    }
    setRenamingTab(null);
  };

  const togglePin = (sessionId: string) => {
    setTabs((prev) => {
      const target = prev.find((tab) => tab.sessionId === sessionId);
      if (!target) return prev;
      const pinned = !target.pinned;
      const updated = prev.map((tab) =>
        tab.sessionId === sessionId ? { ...tab, pinned } : tab,
      );
      return [...updated.filter((tab) => tab.pinned), ...updated.filter((tab) => !tab.pinned)];
    });
  };

  const closeOtherTabs = (keepId: string) => {
    const current = tabsRef.current;
    const keep = current.filter((tab) => tab.sessionId === keepId || tab.pinned);
    const remove = current.filter((tab) => !(tab.sessionId === keepId || tab.pinned));
    for (const tab of remove) {
      if (!tab.pending) void api.disconnectSession(tab.sessionId).catch(() => {});
    }
    setTabs(keep);
    if (!keep.some((tab) => tab.sessionId === activeIdRef.current)) {
      setActiveId(keep[0]?.sessionId ?? null);
    }
    if (splitId && !keep.some((tab) => tab.sessionId === splitId)) setSplitId(null);
  };

  const reorderTabs = (dragId: string, targetId: string) => {
    if (dragId === targetId) return;
    setTabs((prev) => {
      const drag = prev.find((tab) => tab.sessionId === dragId);
      if (!drag) return prev;
      const rest = prev.filter((tab) => tab.sessionId !== dragId);
      const index = rest.findIndex((tab) => tab.sessionId === targetId);
      if (index < 0) return prev;
      rest.splice(index, 0, drag);
      return rest;
    });
  };

  /** Ctrl+Tab / Ctrl+Shift+Tab：按最近使用顺序切换标签 */
  const cycleTab = (direction: 1 | -1) => {
    const list = tabsRef.current;
    if (list.length < 2) return;
    const ids = mruRef.current.filter((id) => list.some((tab) => tab.sessionId === id));
    for (const tab of list) {
      if (!ids.includes(tab.sessionId)) ids.push(tab.sessionId);
    }
    const current = activeIdRef.current;
    const index = ids.indexOf(current ?? "");
    const next = ids[(index + direction + ids.length) % ids.length];
    if (next && next !== current) activateTab(next);
  };

  /** 广播目标：广播开启时，除当前会话外的所有已连接会话 */
  const broadcastTargets = useMemo(() => {
    if (!broadcast || !activeId) return [];
    return tabs
      .filter((tab) => tab.status === "connected" && tab.sessionId !== activeId)
      .map((tab) => tab.sessionId);
  }, [broadcast, activeId, tabs]);

  const sendSnippet = (snippet: Snippet) => {
    if (!activeTab || activeTab.pending) return;
    const text = snippet.enter ? `${snippet.command}\r` : snippet.command;
    void api.writeSession(activeTab.sessionId, text).catch(() => {});
    for (const target of broadcastTargets) {
      void api.writeSession(target, text).catch(() => {});
    }
    window.dispatchEvent(new Event("ferrossh-focus-terminal"));
  };

  const addSnippet = (event: FormEvent) => {
    event.preventDefault();
    const command = newCmd.trim();
    if (!command) return;
    const snippet: Snippet = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: newName.trim() || command,
      command,
      enter: newEnter,
    };
    setSnippets((prev) => [...prev, snippet]);
    setNewName("");
    setNewCmd("");
  };

  const removeSnippet = (id: string) => {
    setSnippets((prev) => prev.filter((item) => item.id !== id));
  };

  /** 只保存会话配置（编辑已有会话），不发起连接 */
  const handleSaveProfile = async (values: ConnectFormValues) => {
    if (!values.profileId) return;
    const host = values.host.trim();
    const user = values.user.trim();
    const port = Number(values.port) || 22;
    if (!host || !user) {
      setConnectError("主机和用户名不能为空");
      return;
    }
    const existing = profiles.find((p) => p.id === values.profileId);
    setSavingProfile(true);
    setConnectError(null);
    try {
      const auth: AuthRef = values.useAgent
        ? { kind: "agent" }
        : values.identityPath.trim()
          ? { kind: "privateKey", path: values.identityPath.trim() }
          : { kind: "keychain", entry: "" };
      const authChanged = !existing || existing.auth.kind !== auth.kind;
      await api.saveProfile({
        id: values.profileId,
        name: values.label.trim() || `${user}@${host}`,
        host,
        port,
        user,
        auth,
        group: values.group.trim() ? values.group.trim() : null,
        jump: values.jump.trim() ? values.jump.trim() : null,
        source: existing?.source ?? null,
        colorTag: values.colorTag ? values.colorTag : null,
        passwordRequired: authChanged ? false : (existing?.passwordRequired ?? false),
        createdAt: existing?.createdAt ?? 0,
      });
      await refreshProfiles();
      setDialogOpen(false);
      setDialogNotice(null);
    } catch (err) {
      setConnectError(String(err));
    } finally {
      setSavingProfile(false);
    }
  };

  /** 重新连接恢复标签时，若来自保存的会话则带上对应提示 */
  const restoreNotice = (restore: ConnectFormValues): string | null => {
    if (!restore.profileId) return null;
    const profile = profiles.find((p) => p.id === restore.profileId);
    return profile ? profileNotice(profile) : null;
  };

  const pickProfile = (profile: SessionProfile) => {
    openDialog(profileToForm(profile), profileNotice(profile));
  };

  /** 侧栏双击 / 快速打开选中会话：跳过弹窗直接用已保存的凭据连接；失败时回退到弹窗 */
  const quickConnect = async (profile: SessionProfile) => {
    const values = profileToForm(profile);
    if (profile.passwordRequired) {
      openDialog(values, profileNotice(profile));
      return;
    }
    const result = await handleConnect(values);
    if (result === "error") {
      setPrefill({ ...values, replaceTabId: "" });
      setDialogNotice(profileNotice(profile));
      setDialogOpen(true);
    }
  };

  /** 侧栏拖拽排序：把 dragId 放到 targetId 前面，并归入目标会话所在分组 */
  const reorderProfile = async (
    dragId: string,
    targetId: string,
    targetGroup: string | null,
  ) => {
    const drag = profiles.find((profile) => profile.id === dragId);
    const target = profiles.find((profile) => profile.id === targetId);
    if (!drag || !target || dragId === targetId) return;
    const ids = profiles.map((profile) => profile.id).filter((id) => id !== dragId);
    const targetIndex = ids.indexOf(targetId);
    if (targetIndex < 0) ids.push(dragId);
    else ids.splice(targetIndex, 0, dragId);
    setProfileOrder(ids);

    const dragGroup = drag.group ?? "";
    const nextGroup = targetGroup ?? "";
    if (dragGroup !== nextGroup) {
      try {
        const updated = await api.saveProfile({ ...drag, group: nextGroup || null });
        setProfiles((prev) =>
          sortProfiles(
            prev.map((profile) => (profile.id === dragId ? updated : profile)),
            ids,
          ),
        );
      } catch (err) {
        setProfilesError(String(err));
        setProfiles((prev) => sortProfiles(prev, ids));
      }
    } else {
      setProfiles((prev) => sortProfiles(prev, ids));
    }
  };

  /** SFTP「cd 到这里」：把 cd 命令发到终端并聚焦终端（目录监视器随后上报新 cwd） */
  const cdInTerminal = (sessionId: string, target: string) => {
    const escaped = target.replace(/'/g, `'\\''`);
    void api.writeSession(sessionId, `cd '${escaped}'\n`).catch(() => {});
    window.dispatchEvent(new Event("ferrossh-focus-terminal"));
  };

  const deleteProfile = async (id: string) => {
    try {
      await api.deleteProfile(id);
      await refreshProfiles();
    } catch (err) {
      setProfilesError(String(err));
    }
  };

  const importMobaxterm = async () => {
    try {
      const picked = await open({
        multiple: false,
        title: "选择 MobaXterm.ini",
        filters: [
          { name: "MobaXterm 配置 (*.ini)", extensions: ["ini"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      setImporting(true);
      setImportMessage(null);
      const summary = await api.importMobaxterm(picked);
      await refreshProfiles();
      if (summary.imported > 0) {
        setImportMessage(
          `已导入 ${summary.imported} 个会话` +
            (summary.skipped ? `，跳过重复 ${summary.skipped} 个` : "") +
            (summary.passwordRequired
              ? `；其中 ${summary.passwordRequired} 个需要补录密码 / 口令`
              : ""),
        );
      } else if (summary.total === 0) {
        setImportMessage("未在文件中找到 MobaXterm 书签（[Bookmarks*] 段）。");
      } else {
        setImportMessage(`没有新增会话（${summary.skipped} 个与现有会话重复）。`);
      }
    } catch (err) {
      setImportMessage(`导入失败：${String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  // ---------- M9：配置文件与主题操作 ----------

  const openConfig = (kind: ConfigOpenKind) => {
    void cfg.configOpen(kind).catch((err) => notify(`打开失败：${String(err)}`, "error"));
  };

  const importTheme = async () => {
    try {
      const picked = await open({
        multiple: false,
        title: "选择主题文件（JSON）",
        filters: [
          { name: "主题文件 (*.json)", extensions: ["json"] },
          { name: "所有文件", extensions: ["*"] },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      const theme = await cfg.configImportThemeFile(picked);
      if (theme.error) {
        notify(`主题文件无效：${theme.error}`, "error");
        return;
      }
      setThemes((prev) =>
        [...prev.filter((item) => item.id !== theme.id), theme].sort((a, b) =>
          a.id.localeCompare(b.id),
        ),
      );
      updateSettings({ customTheme: theme.id });
      notify(`已导入主题「${theme.name}」并应用`, "ok");
    } catch (err) {
      notify(`导入主题失败：${String(err)}`, "error");
    }
  };

  const deleteTheme = async (id: string) => {
    try {
      await cfg.configDeleteTheme(id);
      setThemes((prev) => prev.filter((theme) => theme.id !== id));
      if (settings.customTheme === id) updateSettings({ customTheme: "" });
      notify("已删除自定义主题", "info");
    } catch (err) {
      notify(`删除主题失败：${String(err)}`, "error");
    }
  };

  // ---------- M11：登录后任务 ----------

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
      if (force) notify("当前会话没有匹配的登录任务（见 tasks.json）", "info");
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
        `已执行登录任务「${task.name || task.id || "未命名"}」（${commands.length} 条命令）`,
        "ok",
      );
    }
  };

  // ---------- M11：工作区 ----------

  const saveCurrentWorkspace = async (name: string) => {
    const payload = tabsRef.current
      .filter((tab) => tab.restore.host.trim() && tab.restore.user.trim())
      .map((tab) => ({
        id: tab.sessionId,
        title: tab.title,
        restore: sanitizeForm(tab.restore) as unknown as Record<string, unknown>,
      }));
    if (payload.length === 0) {
      notify("当前没有可保存的标签页（请先连接一个会话）", "warn");
      return;
    }
    try {
      const summary = await cfg.configSaveWorkspace(name, payload);
      setWorkspaces((prev) => {
        const rest = prev.filter((item) => item.file !== summary.file);
        return [summary, ...rest].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      });
      notify(`已保存工作区「${summary.name}」（${summary.tabCount} 个标签）`, "ok");
    } catch (err) {
      notify(`保存工作区失败：${String(err)}`, "error");
    }
  };

  /** 工作区中的标签：已保存会话且无需补录密码时自动连接，其余保留为待连接标签 */
  const autoConnectWorkspaceTabs = async (list: Tab[]) => {
    let firstConnectedId: string | null = null;
    for (const tab of list) {
      const values: ConnectFormValues = { ...tab.restore, replaceTabId: tab.sessionId };
      const profile = values.profileId
        ? profilesRef.current.find((item) => item.id === values.profileId)
        : undefined;
      if (!profile || profile.passwordRequired) continue;
      const result = await handleConnect(values, false, true, (sessionId) => {
        if (!firstConnectedId) firstConnectedId = sessionId;
      });
      if (result === "hostkey") {
        notify(`「${tab.title}」需要确认主机密钥，请点击该标签页重新连接`, "warn");
      } else if (result === "error") {
        notify(`自动连接「${tab.title}」失败，请点击该标签页重新连接`, "warn");
      }
    }
    // 自动连接会逐个切换 activeId，渲染完成后把焦点交还给第一个标签
    const targetId = firstConnectedId;
    if (targetId) {
      window.setTimeout(() => setActiveId(targetId), 0);
    }
  };

  const openWorkspace = async (file: string) => {
    try {
      const doc = await cfg.configLoadWorkspace(file);
      const saved = Array.isArray(doc.tabs) ? doc.tabs : [];
      if (saved.length === 0) {
        notify(`工作区「${doc.name}」没有标签页`, "warn");
        return;
      }
      for (const tab of tabsRef.current) {
        if (!tab.pending) void api.disconnectSession(tab.sessionId).catch(() => {});
      }
      const pendingTabs: Tab[] = [];
      for (const item of saved) {
        const restore = sanitizeForm({
          ...EMPTY_CONNECT_FORM,
          ...(item.restore as Partial<ConnectFormValues>),
          password: "",
          passphrase: "",
          savePassword: false,
          saveProfile: false,
          replaceTabId: "",
        });
        if (!restore.host.trim() || !restore.user.trim()) continue;
        const baseId = String(item.id || Math.random().toString(36).slice(2, 8)).replace(
          /^pending-/,
          "",
        );
        pendingTabs.push({
          sessionId: `pending-${baseId}-${Math.random().toString(36).slice(2, 5)}`,
          title: item.title || `${restore.user}@${restore.host}`,
          fingerprint: "",
          status: "closed",
          pending: true,
          restore,
        });
      }
      if (pendingTabs.length === 0) {
        notify(`工作区「${doc.name}」没有有效的标签页`, "warn");
        return;
      }
      setTabs(pendingTabs);
      setActiveId(pendingTabs[0].sessionId);
      setSplitId(null);
      setSftpOpen(false);
      setWorkspacesOpen(false);
      notify(`已打开工作区「${doc.name}」：${pendingTabs.length} 个标签`, "ok");
      void autoConnectWorkspaceTabs(pendingTabs);
    } catch (err) {
      notify(`打开工作区失败：${String(err)}`, "error");
    }
  };

  const deleteWorkspace = async (file: string) => {
    try {
      await cfg.configDeleteWorkspace(file);
      setWorkspaces((prev) => prev.filter((item) => item.file !== file));
      notify("已删除工作区", "info");
    } catch (err) {
      notify(`删除工作区失败：${String(err)}`, "error");
    }
  };

  // 启动参数 --workspace：配置与工作区列表就绪后打开
  useEffect(() => {
    if (!configReady || !pendingWorkspaceName) return;
    const name = pendingWorkspaceName;
    setPendingWorkspaceName(null);
    const target = workspacesRef.current.find(
      (item) =>
        item.name === name ||
        item.file === name ||
        item.file === `${name}.json` ||
        item.name.toLowerCase() === name.toLowerCase(),
    );
    if (target) void openWorkspace(target.file);
    else notify(`未找到工作区「${name}」（可在命令面板「工作区：打开工作区」中查看）`, "warn");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configReady, pendingWorkspaceName, workspaces]);

  // ---------- M10 / M11：命令注册表 ----------

  const effectiveBindingFor = (commandId: string): Keybinding | null => {
    const user = keybindings.find((binding) => binding.command === commandId);
    if (user) return user;
    return defaultBindingFor(commandId);
  };
  const keyFor = (commandId: string): string | undefined => {
    const binding = effectiveBindingFor(commandId);
    return binding ? displayCombo(binding.key) : undefined;
  };

  const activeConnected = !!activeTab && !activeTab.pending && activeTab.status === "connected";
  const themeLabel = customTheme
    ? customTheme.name
    : effectiveResolved === "light"
      ? "浅色"
      : "深色";
  const schemeLabel =
    settings.terminalScheme === "auto"
      ? "跟随主题"
      : TERMINAL_SCHEME_DEFS[settings.terminalScheme].label;

  const zoomFont = (delta: number) => {
    setSettings((prev) => ({
      ...prev,
      terminalFontSize: clampFontSize(prev.terminalFontSize + delta),
    }));
  };

  const commands: PaletteCommand[] = [
    {
      id: "view.commandPalette",
      title: "显示所有命令",
      category: "视图",
      key: keyFor("view.commandPalette"),
      run: () => setPaletteOpen(true),
    },
    {
      id: "session.quickOpen",
      title: "快速打开会话…",
      category: "会话",
      key: keyFor("session.quickOpen"),
      run: () => setQuickOpenOpen(true),
    },
    {
      id: "session.new",
      title: "新建连接…",
      category: "会话",
      run: () => openDialog(),
    },
    {
      id: "session.disconnect",
      title: "断开当前会话",
      category: "会话",
      enabled: activeConnected,
      run: () => {
        if (!activeTab) return;
        void api.disconnectSession(activeTab.sessionId).catch(() => {});
        notify(`已断开「${activeTab.title}」`, "info");
      },
    },
    {
      id: "session.reconnect",
      title: "重新连接当前标签",
      category: "会话",
      enabled: !!activeTab && (!!activeTab.pending || activeTab.status === "closed"),
      run: () => {
        if (!activeTab) return;
        openDialog(activeTab.restore, restoreNotice(activeTab.restore), activeTab.sessionId);
      },
    },
    {
      id: "view.toggleSftp",
      title: "切换 SFTP 面板",
      category: "视图",
      enabled: activeConnected,
      run: () => setSftpOpen((value) => !value),
    },
    {
      id: "view.toggleSftpDual",
      title: "切换 SFTP 双栏视图（本地 / 远端）",
      category: "视图",
      run: () => updateSettings({ sftpDualPane: !settings.sftpDualPane }),
    },
    {
      id: "view.toggleSftpHidden",
      title: "切换 SFTP 显示隐藏文件",
      category: "视图",
      run: () => updateSettings({ sftpShowHidden: !settings.sftpShowHidden }),
    },
    {
      id: "sftp.toggleFollow",
      title: "切换 SFTP 跟随终端目录",
      category: "SFTP",
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-sftp-toggle-follow")),
    },
    {
      id: "terminal.split",
      title: "分屏显示…",
      category: "终端",
      enabled: activeConnected,
      run: () => setMenu("split"),
    },
    {
      id: "terminal.broadcast",
      title: "切换广播输入",
      category: "终端",
      enabled: activeConnected,
      run: () => setBroadcast((value) => !value),
    },
    {
      id: "terminal.snippets",
      title: "打开快捷片段",
      category: "终端",
      enabled: activeConnected,
      run: () => setMenu("snippets"),
    },
    {
      id: "terminal.renameTab",
      title: "重命名当前标签",
      category: "标签页",
      enabled: !!activeTab,
      run: () => {
        if (activeTab) startRename(activeTab);
      },
    },
    {
      id: "terminal.togglePin",
      title: "固定 / 取消固定当前标签",
      category: "标签页",
      enabled: !!activeTab,
      run: () => {
        if (activeTab) togglePin(activeTab.sessionId);
      },
    },
    {
      id: "terminal.closeTab",
      title: "关闭当前标签",
      category: "标签页",
      key: keyFor("terminal.closeTab"),
      enabled: !!activeTab,
      run: () => {
        if (activeTab) closeTab(activeTab.sessionId);
      },
    },
    {
      id: "terminal.closeOthers",
      title: "关闭其他标签",
      category: "标签页",
      enabled: tabs.length > 1,
      run: () => {
        if (activeTab) closeOtherTabs(activeTab.sessionId);
      },
    },
    {
      id: "terminal.nextTab",
      title: "下一个标签（最近使用）",
      category: "标签页",
      key: keyFor("terminal.nextTab"),
      enabled: tabs.length > 1,
      run: () => cycleTab(1),
    },
    {
      id: "terminal.prevTab",
      title: "上一个标签",
      category: "标签页",
      key: keyFor("terminal.prevTab"),
      enabled: tabs.length > 1,
      run: () => cycleTab(-1),
    },
    {
      id: "terminal.copy",
      title: "复制终端选中文本",
      category: "终端",
      key: keyFor("terminal.copy"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-copy")),
    },
    {
      id: "terminal.paste",
      title: "粘贴到终端",
      category: "终端",
      key: keyFor("terminal.paste"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-paste")),
    },
    {
      id: "terminal.find",
      title: "在终端中查找",
      category: "终端",
      key: keyFor("terminal.find"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-find")),
    },
    {
      id: "terminal.fontIncrease",
      title: "增大终端字体",
      category: "终端",
      key: keyFor("terminal.fontIncrease"),
      run: () => zoomFont(1),
    },
    {
      id: "terminal.fontDecrease",
      title: "减小终端字体",
      category: "终端",
      key: keyFor("terminal.fontDecrease"),
      run: () => zoomFont(-1),
    },
    {
      id: "terminal.fontReset",
      title: "重置终端字体大小",
      category: "终端",
      key: keyFor("terminal.fontReset"),
      run: () => updateSettings({ terminalFontSize: DEFAULT_SETTINGS.terminalFontSize }),
    },
    {
      id: "forward.open",
      title: "端口转发…",
      category: "终端",
      enabled: activeConnected,
      run: () => setForwardOpen(true),
    },
    {
      id: "view.toggleTheme",
      title: "切换深色 / 浅色主题",
      category: "外观",
      run: () =>
        updateSettings({
          theme: effectiveResolved === "dark" ? "light" : "dark",
          customTheme: "",
        }),
    },
    {
      id: "theme.import",
      title: "导入自定义主题…",
      category: "外观",
      run: () => void importTheme(),
    },
    {
      id: "view.openSettings",
      title: "打开设置",
      category: "设置",
      key: keyFor("view.openSettings"),
      run: () => setSettingsOpen(true),
    },
    {
      id: "view.openSettingsJson",
      title: "打开 settings.json",
      category: "设置",
      run: () => openConfig("settings"),
    },
    {
      id: "view.openKeybindings",
      title: "打开键盘快捷方式",
      category: "设置",
      run: () => setKeybindingsOpen(true),
    },
    {
      id: "view.openKeybindingsJson",
      title: "打开 keybindings.json",
      category: "设置",
      run: () => openConfig("keybindings"),
    },
    {
      id: "view.openTasksJson",
      title: "打开 tasks.json（登录任务）",
      category: "设置",
      run: () => openConfig("tasks"),
    },
    {
      id: "view.openThemesDir",
      title: "打开主题文件夹",
      category: "设置",
      run: () => openConfig("themes"),
    },
    {
      id: "view.openConfigDir",
      title: "打开配置目录",
      category: "设置",
      run: () => openConfig("dir"),
    },
    {
      id: "view.reloadConfig",
      title: "重新加载配置文件",
      category: "设置",
      run: () => reloadConfigFromDisk(true),
    },
    {
      id: "workspace.save",
      title: "保存当前标签为工作区…",
      category: "工作区",
      enabled: tabs.length > 0,
      run: () =>
        setPrompt({
          title: "保存工作区",
          label: "工作区名称（保存在 workspaces/<名称>.json）",
          initial: activeTab?.title ?? "",
          placeholder: "例如：生产巡检",
          confirmText: "保存",
          onSubmit: (name) => void saveCurrentWorkspace(name),
        }),
    },
    {
      id: "workspace.open",
      title: "打开工作区…",
      category: "工作区",
      run: () => setWorkspacesOpen(true),
    },
    {
      id: "tasks.run",
      title: "运行当前会话的登录任务",
      category: "任务",
      enabled: activeConnected,
      run: () => {
        if (activeTab) void runTasksForSession(activeTab.sessionId, true);
      },
    },
  ];
  commandsRef.current = commands;

  const runCommand = (id: string) => {
    const command = commandsRef.current.find((item) => item.id === id);
    if (!command || command.enabled === false) return;
    setRecentCommands((prev) => [id, ...prev.filter((item) => item !== id)].slice(0, 12));
    command.run();
  };
  runCommandRef.current = runCommand;

  // 全局快捷键：捕获阶段匹配 keybindings.json + 默认键位（弹窗打开时不拦截）
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (document.querySelector(".modal-backdrop")) return;
      const combo = comboFromEvent(event);
      if (!combo) return;
      const connected =
        !!activeTabRef.current &&
        !activeTabRef.current.pending &&
        activeTabRef.current.status === "connected";
      const context = getKeyContext(connected);
      const binding = matchBinding(combo, context, keybindingsRef.current);
      if (!binding) return;
      const command = commandsRef.current.find((item) => item.id === binding.command);
      if (!command || command.enabled === false) return;
      event.preventDefault();
      event.stopPropagation();
      runCommandRef.current(binding.command);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  // 标签菜单 / 通知弹层点击别处关闭
  useEffect(() => {
    if (!tabMenu && !tabListMenu) return;
    const close = () => {
      setTabMenu(null);
      setTabListMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [tabMenu, tabListMenu]);

  useEffect(() => {
    if (!notifOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === "function" && target.closest(".notif-wrap")) return;
      setNotifOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [notifOpen]);

  useEffect(() => {
    if (!fingerprintOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && typeof target.closest === "function" && target.closest(".status-host-wrap")) return;
      setFingerprintOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFingerprintOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [fingerprintOpen]);

  useEffect(() => {
    const onCount = (event: Event) => {
      const detail = (event as CustomEvent<number>).detail;
      setTransferCount(
        typeof detail === "number" && Number.isFinite(detail) && detail > 0 ? detail : 0,
      );
    };
    window.addEventListener("ferrossh-transfer-count", onCount);
    return () => window.removeEventListener("ferrossh-transfer-count", onCount);
  }, []);

  const splitActive = !!splitId && !!activeId && splitId !== activeId;
  const firstVisibleId = splitActive
    ? (tabs.find((tab) => tab.sessionId === activeId || tab.sessionId === splitId)?.sessionId ??
      null)
    : null;
  const splitGrowFor = (sessionId: string): number | undefined => {
    if (!splitActive) return undefined;
    return sessionId === firstVisibleId ? splitRatio : 1 - splitRatio;
  };

  return (
    <div
      className={`app ${resizingSidebar ? "sidebar-resizing" : ""}`}
      style={{ "--sidebar-width": `${settings.sidebarWidth}px` } as CSSProperties}
    >
      <SessionSidebar
        hosts={hosts}
        error={hostsError}
        onRefresh={() => void refreshHosts()}
        onNew={() => openDialog()}
        onPick={(host) =>
          openDialog({
            ...EMPTY_CONNECT_FORM,
            label: host.alias,
            host: host.hostname,
            port: String(host.port),
            user: host.user ?? "",
            jump: host.proxyJump ?? "",
          })
        }
        profiles={profiles}
        profilesError={profilesError}
        onPickProfile={pickProfile}
        onQuickConnect={(profile) => void quickConnect(profile)}
        onDeleteProfile={(id) => void deleteProfile(id)}
        onReorderProfile={(dragId, targetId, targetGroup) =>
          void reorderProfile(dragId, targetId, targetGroup)
        }
        onImportMobaxterm={() => void importMobaxterm()}
        onExport={() => setExportOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        importing={importing}
        importMessage={importMessage}
        collapsed={collapsedGroups}
        onCollapsedChange={setCollapsedGroups}
      />

      <div
        className={`sidebar-resizer ${resizingSidebar ? "dragging" : ""}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧栏宽度"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={settings.sidebarWidth}
        title="拖动调整侧栏宽度（双击恢复默认）"
        tabIndex={0}
        onPointerDown={startSidebarResize}
        onDoubleClick={() => updateSettings({ sidebarWidth: DEFAULT_SETTINGS.sidebarWidth })}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            const delta = event.key === "ArrowLeft" ? -16 : 16;
            updateSettings({
              sidebarWidth: clampSidebarWidth(settings.sidebarWidth + delta),
            });
          } else if (event.key === "Home") {
            event.preventDefault();
            updateSettings({ sidebarWidth: DEFAULT_SETTINGS.sidebarWidth });
          }
        }}
      />

      <main className="workspace">
        <div className="tabbar">
          {tabs.map((tab) => (
            <div
              key={tab.sessionId}
              className={`tab ${tab.sessionId === activeId ? "active" : ""} ${
                tab.pending ? "pending" : tab.status
              } ${tab.pinned ? "pinned" : ""} ${dragOverTabId === tab.sessionId ? "drag-over" : ""}`}
              draggable={renamingTab !== tab.sessionId}
              onDragStart={(event) => {
                setDragTabId(tab.sessionId);
                try {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", tab.sessionId);
                } catch {
                  /* ignore */
                }
              }}
              onDragOver={(event) => {
                if (dragTabId && dragTabId !== tab.sessionId) {
                  event.preventDefault();
                  setDragOverTabId(tab.sessionId);
                }
              }}
              onDragLeave={() =>
                setDragOverTabId((prev) => (prev === tab.sessionId ? null : prev))
              }
              onDrop={(event) => {
                event.preventDefault();
                if (dragTabId) reorderTabs(dragTabId, tab.sessionId);
                setDragTabId(null);
                setDragOverTabId(null);
              }}
              onDragEnd={() => {
                setDragTabId(null);
                setDragOverTabId(null);
              }}
              onClick={() => activateTab(tab.sessionId)}
              onDoubleClick={(event) => {
                event.stopPropagation();
                startRename(tab);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                const x = Number.isFinite(event.clientX) ? event.clientX : 120;
                const y = Number.isFinite(event.clientY) ? event.clientY : 60;
                setTabMenu({
                  x: Math.max(4, Math.min(x, window.innerWidth - 190)),
                  y: Math.max(4, Math.min(y, window.innerHeight - 200)),
                  sessionId: tab.sessionId,
                });
              }}
              title={
                tab.pending
                  ? `上次会话（未连接）：${tab.restore.user}@${tab.restore.host}:${tab.restore.port || 22}`
                  : `主机密钥指纹：${tab.fingerprint}（双击重命名，右键更多操作）`
              }
            >
              <span className="tab-dot" />
              {tab.pinned && (
                <span className="tab-pin" title="已固定">
                  ◆
                </span>
              )}
              {renamingTab === tab.sessionId ? (
                <input
                  className="tab-rename"
                  value={renameValue}
                  autoFocus
                  onChange={(e) => setRenameValue(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onBlur={() => commitRename(tab.sessionId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitRename(tab.sessionId);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenamingTab(null);
                    }
                  }}
                />
              ) : (
                <span className="tab-title">{tab.title}</span>
              )}
              {splitId === tab.sessionId && (
                <span className="tab-split" title="在分屏中显示">
                  <IconSplit size={12} />
                </span>
              )}
              <button
                className="tab-close"
                aria-label="关闭标签"
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(tab.sessionId);
                }}
              >
                <IconClose size={13} />
              </button>
            </div>
          ))}
          <button className="tab-new" title="新建连接" onClick={() => openDialog()}>
            +
          </button>
          {tabs.length > 1 && (
            <button
              className="tab-overflow-btn"
              title="全部标签页"
              onClick={(event) => {
                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                setTabListMenu({ x: rect.left, y: rect.bottom + 4 });
              }}
            >
              <IconChevronDown size={12} />
            </button>
          )}
          <div className="tabbar-spacer" />
          <div className="tabbar-group" role="group" aria-label="视图">
            <button
              className={`tabbar-toggle ${splitId ? "active" : ""}`}
              disabled={!activeTab || activeTab.pending}
              aria-pressed={!!splitId}
              aria-haspopup="menu"
              aria-expanded={menu === "split"}
              title="分屏：并排显示两个会话"
              onClick={() => setMenu(menu === "split" ? null : "split")}
            >
              分屏
            </button>
            <button
              className={`tabbar-toggle ${sftpOpen ? "active" : ""}`}
              disabled={!activeTab || activeTab.pending}
              aria-pressed={sftpOpen}
              title="显示 / 隐藏 SFTP 文件面板"
              onClick={() => setSftpOpen((v) => !v)}
            >
              SFTP
            </button>
          </div>
          <div className="tabbar-group" role="group" aria-label="会话工具">
            <button
              className={`tabbar-toggle ${broadcast ? "active" : ""}`}
              disabled={!activeTab || activeTab.pending}
              aria-pressed={broadcast}
              title="广播输入：把键盘输入同时发送到所有已连接会话"
              onClick={() => setBroadcast((value) => !value)}
            >
              {broadcast ? `广播(${broadcastTargets.length + 1})` : "广播"}
            </button>
            <button
              className={`tabbar-toggle ${menu === "snippets" ? "active" : ""}`}
              disabled={!activeTab || activeTab.pending}
              aria-haspopup="menu"
              aria-expanded={menu === "snippets"}
              title="快捷片段：一键向当前会话发送常用命令"
              onClick={() => setMenu(menu === "snippets" ? null : "snippets")}
            >
              片段
            </button>
            <button
              className={`tabbar-toggle ${forwardOpen ? "active" : ""}`}
              disabled={!activeTab || activeTab.pending}
              aria-haspopup="dialog"
              title="端口转发（-L 本地 / -R 远程 / -D 动态 SOCKS5）"
              onClick={() => {
                setMenu(null);
                setForwardOpen(true);
              }}
            >
              转发
            </button>
          </div>
          <div className="tabbar-group" role="group" aria-label="全局">
            <button
              className="tabbar-toggle"
              title="命令面板（Ctrl+Shift+P / F1）"
              onClick={() => setPaletteOpen(true)}
            >
              命令
            </button>
          </div>
        </div>

        {menu === "split" && activeTab && (
          <Menu className="toolbar-menu" label="分屏显示" onClose={() => setMenu(null)}>
            <div className="menu-title">分屏显示</div>
            {splitId && (
              <button
                className="menu-item"
                onClick={() => {
                  setSplitId(null);
                  setMenu(null);
                }}
              >
                取消分屏
              </button>
            )}
            {tabs
              .filter((tab) => tab.sessionId !== activeId)
              .map((tab) => (
                <button
                  key={tab.sessionId}
                  className={`menu-item ${splitId === tab.sessionId ? "selected" : ""}`}
                  onClick={() => {
                    setSplitId(tab.sessionId);
                    setMenu(null);
                  }}
                >
                  {tab.title}
                  <span className="muted">
                    {tab.pending
                      ? " · 未连接"
                      : tab.status === "connected"
                        ? " · 已连接"
                        : " · 已断开"}
                  </span>
                </button>
              ))}
            {tabs.length < 2 && (
              <div className="menu-empty">再打开一个会话后即可并排分屏。</div>
            )}
          </Menu>
        )}

        {menu === "snippets" && (
          <Menu
            className="toolbar-menu snippets-menu"
            label="快捷片段"
            closeOnTab={false}
            onClose={() => setMenu(null)}
          >
            <div className="menu-title">
              快捷片段
              <span className="muted"> 点击发送到当前会话（snippets.json）</span>
            </div>
            <div className="snippet-list">
              {snippets.length === 0 && (
                <div className="menu-empty">还没有片段，在下面添加一条。</div>
              )}
              {snippets.map((snippet) => (
                <div key={snippet.id} className="snippet-row">
                  <button
                    className="snippet-send"
                    title={snippet.command}
                    onClick={() => sendSnippet(snippet)}
                  >
                    <span className="snippet-name">{snippet.name}</span>
                    <span className="snippet-cmd">
                      {snippet.command}
                      {snippet.enter ? " ⏎" : ""}
                    </span>
                  </button>
                  <button
                    className="snippet-del"
                    title="删除片段"
                    onClick={() => removeSnippet(snippet.id)}
                  >
                    <IconClose size={12} />
                  </button>
                </div>
              ))}
            </div>
            <form className="snippet-form" onSubmit={addSnippet}>
              <input
                placeholder="名称，如：看磁盘"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <input
                placeholder="命令，如：df -h"
                value={newCmd}
                onChange={(e) => setNewCmd(e.target.value)}
              />
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={newEnter}
                  onChange={(e) => setNewEnter(e.target.checked)}
                />
                <span>追加回车</span>
              </label>
              <button className="btn-primary small" type="submit" disabled={!newCmd.trim()}>
                添加
              </button>
            </form>
          </Menu>
        )}

        <div className="workspace-body" onMouseDown={() => menu && setMenu(null)}>
          <div
            ref={terminalsRef}
            className={`terminals ${splitId ? "split" : ""} ${resizingSplit ? "split-resizing" : ""}`}
          >
            {tabs.map((tab) => {
              const visible = tab.sessionId === activeId || tab.sessionId === splitId;
              const focused = tab.sessionId === activeId;
              const paneTitle = splitId
                ? `${tab.title}${
                    tab.pending
                      ? "（未连接）"
                      : tab.status === "closed"
                        ? "（已断开）"
                        : ""
                  }`
                : undefined;
              if (tab.pending) {
                return (
                  <div
                    key={tab.sessionId}
                    className={`terminal-pane restored-pane ${
                      visible ? "active" : "hidden"
                    } ${focused ? "focused" : ""}`}
                    style={
                      visible && splitActive
                        ? { flexGrow: splitGrowFor(tab.sessionId) }
                        : undefined
                    }
                    onMouseDown={() => activatePane(tab.sessionId)}
                  >
                    {paneTitle && <div className="pane-header">{paneTitle}</div>}
                    <div className="restored-body">
                      <div className="restored-title">上次会话：{tab.title}</div>
                      <div className="restored-meta">
                        {tab.restore.user}@{tab.restore.host}:{tab.restore.port || 22}
                      </div>
                      <div className="restored-hint">
                        会话已恢复但尚未连接（密码与私钥口令不会保存，重新连接时如需再输入）。
                      </div>
                      <button
                        className="btn-primary"
                        onClick={() =>
                          openDialog(
                            tab.restore,
                            restoreNotice(tab.restore),
                            tab.sessionId,
                          )
                        }
                      >
                        重新连接
                      </button>
                    </div>
                  </div>
                );
              }
              return (
                <TerminalPane
                  key={tab.sessionId}
                  sessionId={tab.sessionId}
                  visible={visible}
                  focused={focused}
                  title={paneTitle}
                  splitGrow={visible ? splitGrowFor(tab.sessionId) : undefined}
                  broadcastTargets={focused ? broadcastTargets : []}
                  homeDir={tab.home}
                  cwd={tab.cwd}
                  terminalTheme={terminalTheme}
                  fontSize={settings.terminalFontSize}
                  fontFamily={settings.terminalFontFamily}
                  lineHeight={settings.terminalLineHeight}
                  onFontZoom={zoomFont}
                  onFontReset={() =>
                    updateSettings({ terminalFontSize: DEFAULT_SETTINGS.terminalFontSize })
                  }
                  onShellReady={(sid) => void runTasksForSession(sid)}
                  onCwd={(next) => setTabCwd(tab.sessionId, next)}
                  onActivate={activatePane}
                  onClosed={handleClosed}
                  onReconnect={() =>
                    openDialog(tab.restore, restoreNotice(tab.restore), tab.sessionId)
                  }
                />
              );
            })}
            {splitActive && (
              <div
                className={`split-divider ${resizingSplit ? "dragging" : ""}`}
                style={{ left: `${splitRatio * 100}%` }}
                role="separator"
                aria-orientation="vertical"
                aria-label="调整分屏比例"
                aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
                aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
                aria-valuenow={Math.round(splitRatio * 100)}
                tabIndex={0}
                title="拖动调整分屏比例，双击复位 50/50"
                onPointerDown={startSplitResize}
                onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    setSplitRatio((ratio) => clampSplitRatio(ratio - 0.05));
                  } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    setSplitRatio((ratio) => clampSplitRatio(ratio + 0.05));
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    setSplitRatio(DEFAULT_SPLIT_RATIO);
                  }
                }}
              />
            )}
            {tabs.length === 0 && (
              <div className="empty-state">
                <h1>FerroSSH</h1>
                <p>从左侧选择一台主机，或点击「新建连接」开始。</p>
                <div className="empty-actions">
                  <button className="btn-primary" onClick={() => openDialog()}>
                    新建连接
                  </button>
                  <button
                    className="btn-ghost"
                    disabled={importing}
                    onClick={() => void importMobaxterm()}
                  >
                    {importing ? "导入中…" : "导入 MobaXterm"}
                  </button>
                  <button className="btn-ghost" onClick={() => setKeybindingsOpen(true)}>
                    查看快捷键
                  </button>
                </div>
                <p className="empty-hint">
                  {hosts.length > 0
                    ? `左侧「SSH 配置」已读取 ${hosts.length} 台主机，点击即可连接；`
                    : "也可以编辑 ~/.ssh/config，左侧会自动列出主机；"}
                  按 <kbd>Ctrl+Shift+P</kbd> 打开命令面板，<kbd>Ctrl+K</kbd> 快速打开会话。
                </p>
              </div>
            )}
          </div>

          {sftpOpen && activeTab && !activeTab.pending && (
            <SftpPanel
              key={activeTab.sessionId}
              sessionId={activeTab.sessionId}
              followPath={activeTab.cwd}
              onHome={(home) => setTabHome(activeTab.sessionId, home)}
              onCdInTerminal={(target) => cdInTerminal(activeTab.sessionId, target)}
              settings={settings}
              favorites={favorites}
              onFavoritesChange={setFavorites}
              defaultFollow={sftpFollow}
              onFollowChange={setSftpFollow}
            />
          )}
        </div>

        <footer className="statusbar">
          <div className="statusbar-left">
            {activeTab ? (
              <>
                <span
                  className={`badge ${activeTab.pending ? "closed" : activeTab.status}`}
                >
                  {activeTab.pending
                    ? "未连接"
                    : activeTab.status === "connected"
                      ? "已连接"
                      : "已断开"}
                </span>
                <span className="status-host-wrap">
                  <button
                    type="button"
                    className="mono status-host"
                    title="点击查看 / 复制主机密钥指纹"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={() => setFingerprintOpen((v) => !v)}
                  >
                    {activeTab.restore.user}@{activeTab.restore.host}:{activeTab.restore.port || 22}
                  </button>
                  {fingerprintOpen && activeTab.fingerprint && (
                    <div
                      className="fp-popover"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="fp-title">主机密钥指纹（SHA256）</div>
                      <code className="fp-value">{activeTab.fingerprint}</code>
                      <div className="fp-actions">
                        <button
                          type="button"
                          className="btn-ghost small"
                          onClick={() => {
                            void navigator.clipboard
                              .writeText(activeTab.fingerprint)
                              .then(() => notify("已复制主机密钥指纹", "ok"))
                              .catch(() => notify("复制失败", "error"));
                            setFingerprintOpen(false);
                          }}
                        >
                          复制指纹
                        </button>
                        <button
                          type="button"
                          className="btn-ghost small"
                          onClick={() => setFingerprintOpen(false)}
                        >
                          关闭
                        </button>
                      </div>
                      <div className="fp-hint">
                        已信任的主机记录在 ~/.ferrossh/known_hosts；此后指纹变化会被直接拒绝。
                      </div>
                    </div>
                  )}
                </span>
                {activeTab.pending ? (
                  <span className="muted">上次会话已恢复，点击「重新连接」继续</span>
                ) : activeTab.cwd ? (
                  <span className="mono status-cwd" title={`远端当前目录：${activeTab.cwd}`}>
                    {activeTab.cwd}
                  </span>
                ) : null}
                {broadcast && (
                  <span className="badge broadcast">
                    广播输入：{broadcastTargets.length + 1} 个会话
                  </span>
                )}
                {splitId && <span className="badge split">分屏中</span>}
                {transferCount > 0 && (
                  <span className="badge transfer" title="SFTP 传输中心中有进行中的任务">
                    传输中 {transferCount}
                  </span>
                )}
                {activeTab.reason && <span className="muted">{activeTab.reason}</span>}
              </>
            ) : (
              <span className="muted">未连接</span>
            )}
          </div>
          <div className="statusbar-right">
            <button
              type="button"
              className="status-item"
              title="主题与终端配色（打开设置）"
              onClick={() => setSettingsOpen(true)}
            >
              主题：{themeLabel} · 终端：{schemeLabel}
            </button>
            <button
              type="button"
              className="status-item"
              title={configDir ? `配置目录：${configDir}` : "打开配置目录"}
              onClick={() => openConfig("dir")}
            >
              配置{configPortable ? "（便携）" : ""}
            </button>
            <div className="notif-wrap">
              <button
                type="button"
                className={`status-item ${notifOpen ? "active" : ""}`}
                title="通知中心"
                onClick={() => setNotifOpen((value) => !value)}
              >
                通知{notifications.length > 0 ? ` (${notifications.length})` : ""}
              </button>
              {notifOpen && (
                <div className="notif-popover" onMouseDown={(e) => e.stopPropagation()}>
                  <div className="notif-head">
                    <span>通知</span>
                    <button
                      type="button"
                      className="btn-ghost small"
                      onClick={() => setNotifications([])}
                    >
                      清空
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <div className="notif-empty">暂无通知</div>
                  ) : (
                    <div className="notif-list">
                      {notifications.map((item) => (
                        <div key={item.id} className={`notif-item ${item.kind}`}>
                          <span className="notif-time">{formatClock(item.time)}</span>
                          <span className="notif-text">{item.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </footer>
      </main>

      {dialogOpen && (
        <ConnectDialog
          initial={prefill}
          busy={busy}
          savingProfile={savingProfile}
          error={connectError}
          notice={dialogNotice}
          onCancel={() => {
            setDialogOpen(false);
            setPendingHostKey(null);
            setDialogNotice(null);
          }}
          onSubmit={(values) => void handleConnect(values)}
          onSaveProfile={(values) => void handleSaveProfile(values)}
        />
      )}

      {pendingHostKey && (
        <HostKeyDialog
          host={pendingHostKey.host}
          port={pendingHostKey.port}
          fingerprint={pendingHostKey.fingerprint}
          busy={busy}
          onCancel={() => setPendingHostKey(null)}
          onTrust={() => void trustPendingHostKey()}
        />
      )}

      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
          themes={themes}
          configDir={configDir}
          portable={configPortable}
          onImportTheme={() => void importTheme()}
          onDeleteTheme={(id) => void deleteTheme(id)}
          onOpenConfig={openConfig}
          onOpenKeybindings={() => {
            setSettingsOpen(false);
            setKeybindingsOpen(true);
          }}
          onReloadConfig={() => void reloadConfigFromDisk(true)}
        />
      )}

      {keybindingsOpen && (
        <KeybindingsDialog
          commands={commands.map(({ id, title, category }) => ({ id, title, category }))}
          userBindings={keybindings}
          onChange={(next) => setKeybindings(next)}
          onOpenJson={() => openConfig("keybindings")}
          onClose={() => setKeybindingsOpen(false)}
        />
      )}

      {workspacesOpen && (
        <WorkspaceDialog
          workspaces={workspaces}
          onOpen={(workspace) => void openWorkspace(workspace.file)}
          onDelete={(workspace) => void deleteWorkspace(workspace.file)}
          onSaveCurrent={() => {
            setWorkspacesOpen(false);
            setPrompt({
              title: "保存工作区",
              label: "工作区名称（保存在 workspaces/<名称>.json）",
              initial: activeTab?.title ?? "",
              placeholder: "例如：生产巡检",
              confirmText: "保存",
              onSubmit: (name) => void saveCurrentWorkspace(name),
            });
          }}
          onClose={() => setWorkspacesOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          commands={commands}
          recent={recentCommands}
          onRun={runCommand}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {quickOpenOpen && (
        <QuickOpen
          profiles={profiles}
          hosts={hosts}
          onPickProfile={(profile) => void quickConnect(profile)}
          onPickHost={(host) =>
            openDialog({
              ...EMPTY_CONNECT_FORM,
              label: host.alias,
              host: host.hostname,
              port: String(host.port),
              user: host.user ?? "",
              jump: host.proxyJump ?? "",
            })
          }
          onConnectRaw={(raw) => {
            const parsed = parseRawTarget(raw);
            openDialog({
              ...EMPTY_CONNECT_FORM,
              label: raw,
              host: parsed.host,
              port: parsed.port,
              user: parsed.user,
            });
          }}
          onClose={() => setQuickOpenOpen(false)}
        />
      )}

      {prompt && (
        <PromptDialog
          title={prompt.title}
          label={prompt.label}
          initial={prompt.initial}
          placeholder={prompt.placeholder}
          confirmText={prompt.confirmText}
          onSubmit={(value) => {
            const current = prompt;
            setPrompt(null);
            current.onSubmit(value);
          }}
          onClose={() => setPrompt(null)}
        />
      )}

      {forwardOpen && activeTab && !activeTab.pending && (
        <ForwardDialog
          sessionId={activeTab.sessionId}
          sessionTitle={activeTab.title}
          onClose={() => setForwardOpen(false)}
        />
      )}

      {exportOpen && (
        <ExportDialog
          count={profiles.length}
          onClose={() => setExportOpen(false)}
          onDone={(message) => setImportMessage(message)}
        />
      )}

      {tabMenu && (
        <Menu
          className="tab-menu"
          label="标签页操作"
          style={{ left: tabMenu.x, top: tabMenu.y }}
          onClose={() => setTabMenu(null)}
        >
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              const target = tabsRef.current.find((tab) => tab.sessionId === tabMenu.sessionId);
              if (target) startRename(target);
              setTabMenu(null);
            }}
          >
            重命名
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              togglePin(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            {tabs.find((tab) => tab.sessionId === tabMenu.sessionId)?.pinned
              ? "取消固定"
              : "固定标签"}
          </button>
          <div className="sftp-menu-sep" />
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              closeTab(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            关闭
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              closeOtherTabs(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            关闭其他标签
          </button>
        </Menu>
      )}

      {tabListMenu && (
        <Menu
          className="tab-menu tab-list-menu"
          label="全部标签页"
          style={{ left: tabListMenu.x, top: tabListMenu.y }}
          onClose={() => setTabListMenu(null)}
        >
          {tabs.map((tab) => (
            <button
              key={tab.sessionId}
              type="button"
              className={`sftp-menu-item tab-list-item ${
                tab.sessionId === activeId ? "active" : ""
              }`}
              onClick={() => {
                activateTab(tab.sessionId);
                setTabListMenu(null);
              }}
            >
              <span className={`tab-list-dot ${tab.pending ? "pending" : tab.status}`} />
              <span className="tab-list-title">{tab.title}</span>
              {tab.pinned && <span className="tab-list-pin">固定</span>}
            </button>
          ))}
        </Menu>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </div>
  );
}
