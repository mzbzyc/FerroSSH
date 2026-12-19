import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ITheme } from "@xterm/xterm";
import * as api from "./api";
import * as cfg from "./config";
import {
  DEFAULT_SETTINGS,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  TERMINAL_SCHEME_DEFS,
  applyThemeToDocument,
  findCustomTheme,
  resolveTheme,
  terminalThemeFor,
  type ResolvedTheme,
} from "./settings";
import {
  comboFromEvent,
  defaultBindingFor,
  displayCombo,
  getKeyContext,
  matchBinding,
} from "./keybindings";
import type { AuthRef, ConnectRequest, OpenTarget, SessionProfile } from "./types";
import {
  ConnectDialog,
  EMPTY_CONNECT_FORM,
  type ConnectFormValues,
} from "./components/ConnectDialog";
import { CommandPalette } from "./components/CommandPalette";
import { ExportDialog } from "./components/ExportDialog";
import { ForwardDialog } from "./components/ForwardDialog";
import { HostKeyDialog } from "./components/HostKeyDialog";
import { KeybindingsDialog } from "./components/KeybindingsDialog";
import { PromptDialog } from "./components/PromptDialog";
import { QuickOpen } from "./components/QuickOpen";
import { SessionSidebar } from "./components/SessionSidebar";
import { SettingsDialog } from "./components/SettingsDialog";
import { SftpPanel } from "./components/SftpPanel";
import { StatusBar } from "./components/StatusBar";
import { TerminalArea } from "./components/TerminalArea";
import { TopBar } from "./components/TopBar";
import { WorkspaceDialog } from "./components/WorkspaceDialog";
import {
  clampFontSize,
  clampSidebarWidth,
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  parseRawTarget,
  profileNotice,
  profileToForm,
  sanitizeForm,
  type Tab,
} from "./appModel";
import { buildCommands, buildSaveWorkspacePrompt } from "./appCommands";
import type {
  ConnectResult,
  MenuKind,
  Notification,
  PendingHostKey,
  PromptState,
} from "./appTypes";
import { useConfigFiles } from "./hooks/useConfigFiles";
import { useProfiles } from "./hooks/useProfiles";
import { useTasks } from "./hooks/useTasks";
import { useWorkspaces } from "./hooks/useWorkspaces";
import { resolveLanguage, setLanguage, useI18n } from "./i18n";
import { checkForUpdate } from "./updater";

export default function App() {
  const { t } = useI18n();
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [systemPrefersLight, setSystemPrefersLight] = useState<boolean>(() => {
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches;
    } catch {
      return false;
    }
  });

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
  const [pendingWorkspaceName, setPendingWorkspaceName] = useState<string | null>(null);

  // M4：分屏 / 广播输入 / 端口转发
  const [splitId, setSplitId] = useState<string | null>(null);
  /** 分屏比例（左侧面板占比），可拖动分隔条调整 */
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT_RATIO);
  const [resizingSplit, setResizingSplit] = useState(false);
  const splitDragRef = useRef<{ startX: number; startRatio: number; width: number } | null>(null);
  const terminalsRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuKind>(null);
  const [broadcast, setBroadcast] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const activeTab = tabs.find((tab) => tab.sessionId === activeId) ?? null;

  // 最新值引用（供事件监听、异步流程读取，避免闭包拿到旧状态）
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const toastTimerRef = useRef<number | null>(null);
  const notifSeqRef = useRef(1);
  const mruRef = useRef<string[]>([]);
  const commandsRef = useRef<ReturnType<typeof buildCommands>>([]);
  const runCommandRef = useRef<(id: string) => void>(() => {});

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

  // ---------- 文件化配置（settings / snippets / keybindings / tasks / 主题 / 工作区） ----------
  const onRestoreTabs = useCallback((restored: Tab[]) => {
    setTabs(restored);
    setActiveId(restored[0]?.sessionId ?? null);
  }, []);
  const {
    settings,
    setSettings,
    updateSettings,
    configReady,
    configDir,
    configPortable,
    themes,
    setThemes,
    keybindings,
    setKeybindings,
    workspaces,
    setWorkspaces,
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
    tasksRef,
    keybindingsRef,
    workspacesRef,
    profileOrderRef,
    reloadConfigFromDisk,
    openConfig,
    importTheme,
    deleteTheme,
  } = useConfigFiles({ tabs, notify, onRestoreTabs });

  // ---------- SSH 配置主机 + 「我的会话」 ----------
  const {
    hosts,
    hostsError,
    profiles,
    profilesRef,
    profilesError,
    importing,
    importMessage,
    setImportMessage,
    refreshHosts,
    refreshProfiles,
    reorderProfile,
    deleteProfile,
    importMobaxterm,
  } = useProfiles(profileOrder, profileOrderRef, setProfileOrder);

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

  useEffect(() => {
    applyThemeToDocument(resolvedTheme, customTheme);
  }, [resolvedTheme, customTheme]);

  // 界面语言：跟随系统时按 navigator.language 解析（中文系统用简体中文，其余英文）
  useEffect(() => {
    setLanguage(resolveLanguage(settings.language));
  }, [settings.language]);

  // 启动后静默检查一次更新：仅在发现新版本时提示（失败不打扰用户）
  useEffect(() => {
    if (!configReady) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void checkForUpdate()
        .then((result) => {
          if (!disposed && result.update) {
            notify(t("notice.updateAvailable", { version: result.update.version }), "info");
          }
        })
        .catch(() => {});
    }, 4000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [configReady, notify]);

  // 自定义主题文件被删除后自动回退内置主题
  useEffect(() => {
    if (!configReady || !settings.customTheme) return;
    if (!themes.some((theme) => theme.id === settings.customTheme)) {
      updateSettings({ customTheme: "" });
    }
  }, [configReady, settings.customTheme, themes, updateSettings]);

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
          t("app.error.hostKeyMismatch", { expected: ce.expected, actual: ce.actual }),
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

  // ---------- M11：登录后任务 / 工作区 ----------
  const { runTasksForSession } = useTasks({ tabsRef, profilesRef, tasksRef, notify });
  const { saveCurrentWorkspace, openWorkspace, deleteWorkspace } = useWorkspaces({
    configReady,
    workspaces,
    workspacesRef,
    tabsRef,
    profilesRef,
    setTabs,
    setActiveId,
    setSplitId,
    setSftpOpen,
    setWorkspacesOpen,
    setWorkspaces,
    notify,
    handleConnect,
    pendingWorkspaceName,
    setPendingWorkspaceName,
  });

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

  const renameTab = useCallback((sessionId: string, title: string) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.sessionId === sessionId
          ? { ...tab, title, restore: { ...tab.restore, label: title } }
          : tab,
      ),
    );
  }, []);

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

  /** 只保存会话配置（编辑已有会话），不发起连接 */
  const handleSaveProfile = async (values: ConnectFormValues) => {
    if (!values.profileId) return;
    const host = values.host.trim();
    const user = values.user.trim();
    const port = Number(values.port) || 22;
    if (!host || !user) {
      setConnectError(t("app.error.hostUserRequired"));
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

  /** SFTP「cd 到这里」：把 cd 命令发到终端并聚焦终端（目录监视器随后上报新 cwd） */
  const cdInTerminal = (sessionId: string, target: string) => {
    const escaped = target.replace(/'/g, `'\\''`);
    void api.writeSession(sessionId, `cd '${escaped}'\n`).catch(() => {});
    window.dispatchEvent(new Event("ferrossh-focus-terminal"));
  };

  // ---------- M10 / M11：命令注册表与全局快捷键 ----------

  const effectiveBindingFor = (commandId: string) => {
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
      ? t("status.themeLight")
      : t("status.themeDark");
  const schemeLabel =
    settings.terminalScheme === "auto"
      ? t("status.schemeAuto")
      : TERMINAL_SCHEME_DEFS[settings.terminalScheme].label;

  const zoomFont = (delta: number) => {
    setSettings((prev) => ({
      ...prev,
      terminalFontSize: clampFontSize(prev.terminalFontSize + delta),
    }));
  };

  const commands = buildCommands({
    keyFor,
    activeTab,
    activeConnected,
    tabs,
    settings,
    effectiveResolved,
    openDialog,
    notify,
    restoreNotice,
    setPaletteOpen,
    setQuickOpenOpen,
    setSftpOpen,
    updateSettings,
    setMenu,
    setBroadcast,
    togglePin,
    closeTab,
    closeOtherTabs,
    cycleTab,
    zoomFont,
    setForwardOpen,
    importTheme,
    setSettingsOpen,
    setKeybindingsOpen,
    openConfig,
    reloadConfigFromDisk,
    setPrompt,
    saveCurrentWorkspace,
    setWorkspacesOpen,
    runTasksForSession,
  });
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

  const splitActive = !!splitId && !!activeId && splitId !== activeId;
  const firstVisibleId = splitActive
    ? (tabs.find((tab) => tab.sessionId === activeId || tab.sessionId === splitId)?.sessionId ??
      null)
    : null;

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
        aria-label={t("sidebar.resizeLabel")}
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={MAX_SIDEBAR_WIDTH}
        aria-valuenow={settings.sidebarWidth}
        title={t("sidebar.resizeTitle")}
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
        <TopBar
          tabs={tabs}
          activeId={activeId}
          splitId={splitId}
          sftpOpen={sftpOpen}
          broadcast={broadcast}
          broadcastTargets={broadcastTargets}
          forwardOpen={forwardOpen}
          menu={menu}
          snippets={snippets}
          onMenuChange={setMenu}
          onActivate={activateTab}
          onCloseTab={closeTab}
          onCloseOtherTabs={closeOtherTabs}
          onTogglePin={togglePin}
          onRenameTab={renameTab}
          onReorderTabs={reorderTabs}
          onNewConnection={() => openDialog()}
          onOpenPalette={() => setPaletteOpen(true)}
          onSetSplit={setSplitId}
          onToggleSftp={() => setSftpOpen((value) => !value)}
          onToggleBroadcast={() => setBroadcast((value) => !value)}
          onOpenForward={() => setForwardOpen(true)}
          onAddSnippet={(snippet) => setSnippets((prev) => [...prev, snippet])}
          onRemoveSnippet={(id) => setSnippets((prev) => prev.filter((item) => item.id !== id))}
        />

        <div className="workspace-body">
          <TerminalArea
            tabs={tabs}
            activeId={activeId}
            splitId={splitId}
            splitRatio={splitRatio}
            resizingSplit={resizingSplit}
            terminalsRef={terminalsRef}
            splitActive={splitActive}
            firstVisibleId={firstVisibleId}
            broadcastTargets={broadcastTargets}
            terminalTheme={terminalTheme}
            settings={settings}
            importing={importing}
            hostCount={hosts.length}
            onFontZoom={zoomFont}
            onFontReset={() =>
              updateSettings({ terminalFontSize: DEFAULT_SETTINGS.terminalFontSize })
            }
            onShellReady={(sid) => void runTasksForSession(sid)}
            onCwd={setTabCwd}
            onActivatePane={activatePane}
            onClosed={handleClosed}
            onReconnectTab={(tab) =>
              openDialog(tab.restore, restoreNotice(tab.restore), tab.sessionId)
            }
            onStartSplitResize={startSplitResize}
            onSetSplitRatio={setSplitRatio}
            onNewConnection={() => openDialog()}
            onImportMobaxterm={() => void importMobaxterm()}
            onOpenKeybindings={() => setKeybindingsOpen(true)}
          />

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

        <StatusBar
          activeTab={activeTab}
          broadcast={broadcast}
          broadcastTargets={broadcastTargets}
          splitId={splitId}
          themeLabel={themeLabel}
          schemeLabel={schemeLabel}
          configDir={configDir}
          configPortable={configPortable}
          notifications={notifications}
          onClearNotifications={() => setNotifications([])}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenConfig={openConfig}
          notify={notify}
        />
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
            setPrompt(buildSaveWorkspacePrompt(activeTab?.title ?? "", (name) => void saveCurrentWorkspace(name)));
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

      {toast && (
        <div className={`toast ${toast.kind}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </div>
  );
}
