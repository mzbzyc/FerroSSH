import type { Dispatch, SetStateAction } from "react";
import * as api from "./api";
import type { Tab } from "./appModel";
import type { MenuKind, Notification, PromptState } from "./appTypes";
import type { ConfigOpenKind } from "./config";
import type { PaletteCommand } from "./components/CommandPalette";
import type { ConnectFormValues } from "./components/ConnectDialog";
import { DEFAULT_SETTINGS, type ResolvedTheme, type Settings } from "./settings";
import { t } from "./i18n";

export interface CommandContext {
  keyFor: (commandId: string) => string | undefined;
  activeTab: Tab | null;
  activeConnected: boolean;
  tabs: Tab[];
  settings: Settings;
  effectiveResolved: ResolvedTheme;
  openDialog: (
    values?: ConnectFormValues,
    notice?: string | null,
    replaceTabId?: string,
  ) => void;
  notify: (text: string, kind?: Notification["kind"]) => void;
  restoreNotice: (restore: ConnectFormValues) => string | null;
  setPaletteOpen: (open: boolean) => void;
  setQuickOpenOpen: (open: boolean) => void;
  setSftpOpen: Dispatch<SetStateAction<boolean>>;
  updateSettings: (patch: Partial<Settings>) => void;
  setMenu: (menu: MenuKind) => void;
  setBroadcast: Dispatch<SetStateAction<boolean>>;
  togglePin: (sessionId: string) => void;
  closeTab: (sessionId: string) => void;
  closeOtherTabs: (sessionId: string) => void;
  cycleTab: (direction: 1 | -1) => void;
  zoomFont: (delta: number) => void;
  setForwardOpen: (open: boolean) => void;
  importTheme: () => void;
  setSettingsOpen: (open: boolean) => void;
  setKeybindingsOpen: (open: boolean) => void;
  openConfig: (kind: ConfigOpenKind) => void;
  reloadConfigFromDisk: (manual?: boolean) => Promise<void> | void;
  setPrompt: (prompt: PromptState | null) => void;
  saveCurrentWorkspace: (name: string) => void;
  setWorkspacesOpen: (open: boolean) => void;
  runTasksForSession: (sessionId: string, force?: boolean) => void;
}

/** 命令面板 / 快捷键对话框共用的命令注册表。 */
export function buildCommands(ctx: CommandContext): PaletteCommand[] {
  const {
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
  } = ctx;

  return [
    {
      id: "view.commandPalette",
      title: t("cmd.view.commandPalette"),
      category: t("category.view"),
      key: keyFor("view.commandPalette"),
      run: () => setPaletteOpen(true),
    },
    {
      id: "session.quickOpen",
      title: t("cmd.session.quickOpen"),
      category: t("category.session"),
      key: keyFor("session.quickOpen"),
      run: () => setQuickOpenOpen(true),
    },
    {
      id: "session.new",
      title: t("cmd.session.new"),
      category: t("category.session"),
      run: () => openDialog(),
    },
    {
      id: "session.disconnect",
      title: t("cmd.session.disconnect"),
      category: t("category.session"),
      enabled: activeConnected,
      run: () => {
        if (!activeTab) return;
        void api.disconnectSession(activeTab.sessionId).catch(() => {});
        notify(t("notice.disconnected", { title: activeTab.title }), "info");
      },
    },
    {
      id: "session.reconnect",
      title: t("cmd.session.reconnect"),
      category: t("category.session"),
      enabled: !!activeTab && (!!activeTab.pending || activeTab.status === "closed"),
      run: () => {
        if (!activeTab) return;
        openDialog(activeTab.restore, restoreNotice(activeTab.restore), activeTab.sessionId);
      },
    },
    {
      id: "view.toggleSftp",
      title: t("cmd.view.toggleSftp"),
      category: t("category.view"),
      enabled: activeConnected,
      run: () => setSftpOpen((value) => !value),
    },
    {
      id: "view.toggleSftpDual",
      title: t("cmd.view.toggleSftpDual"),
      category: t("category.view"),
      run: () => updateSettings({ sftpDualPane: !settings.sftpDualPane }),
    },
    {
      id: "view.toggleSftpHidden",
      title: t("cmd.view.toggleSftpHidden"),
      category: t("category.view"),
      run: () => updateSettings({ sftpShowHidden: !settings.sftpShowHidden }),
    },
    {
      id: "sftp.toggleFollow",
      title: t("cmd.sftp.toggleFollow"),
      category: t("category.sftp"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-sftp-toggle-follow")),
    },
    {
      id: "terminal.split",
      title: t("cmd.terminal.split"),
      category: t("category.terminal"),
      enabled: activeConnected,
      run: () => setMenu("split"),
    },
    {
      id: "terminal.broadcast",
      title: t("cmd.terminal.broadcast"),
      category: t("category.terminal"),
      enabled: activeConnected,
      run: () => setBroadcast((value) => !value),
    },
    {
      id: "terminal.snippets",
      title: t("cmd.terminal.snippets"),
      category: t("category.terminal"),
      enabled: activeConnected,
      run: () => setMenu("snippets"),
    },
    {
      id: "terminal.renameTab",
      title: t("cmd.terminal.renameTab"),
      category: t("category.tabs"),
      enabled: !!activeTab,
      run: () => window.dispatchEvent(new Event("ferrossh-rename-active-tab")),
    },
    {
      id: "terminal.togglePin",
      title: t("cmd.terminal.togglePin"),
      category: t("category.tabs"),
      enabled: !!activeTab,
      run: () => {
        if (activeTab) togglePin(activeTab.sessionId);
      },
    },
    {
      id: "terminal.closeTab",
      title: t("cmd.terminal.closeTab"),
      category: t("category.tabs"),
      key: keyFor("terminal.closeTab"),
      enabled: !!activeTab,
      run: () => {
        if (activeTab) closeTab(activeTab.sessionId);
      },
    },
    {
      id: "terminal.closeOthers",
      title: t("cmd.terminal.closeOthers"),
      category: t("category.tabs"),
      enabled: tabs.length > 1,
      run: () => {
        if (activeTab) closeOtherTabs(activeTab.sessionId);
      },
    },
    {
      id: "terminal.nextTab",
      title: t("cmd.terminal.nextTab"),
      category: t("category.tabs"),
      key: keyFor("terminal.nextTab"),
      enabled: tabs.length > 1,
      run: () => cycleTab(1),
    },
    {
      id: "terminal.prevTab",
      title: t("cmd.terminal.prevTab"),
      category: t("category.tabs"),
      key: keyFor("terminal.prevTab"),
      enabled: tabs.length > 1,
      run: () => cycleTab(-1),
    },
    {
      id: "terminal.copy",
      title: t("cmd.terminal.copy"),
      category: t("category.terminal"),
      key: keyFor("terminal.copy"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-copy")),
    },
    {
      id: "terminal.paste",
      title: t("cmd.terminal.paste"),
      category: t("category.terminal"),
      key: keyFor("terminal.paste"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-paste")),
    },
    {
      id: "terminal.find",
      title: t("cmd.terminal.find"),
      category: t("category.terminal"),
      key: keyFor("terminal.find"),
      enabled: activeConnected,
      run: () => window.dispatchEvent(new Event("ferrossh-term-find")),
    },
    {
      id: "terminal.fontIncrease",
      title: t("cmd.terminal.fontIncrease"),
      category: t("category.terminal"),
      key: keyFor("terminal.fontIncrease"),
      run: () => zoomFont(1),
    },
    {
      id: "terminal.fontDecrease",
      title: t("cmd.terminal.fontDecrease"),
      category: t("category.terminal"),
      key: keyFor("terminal.fontDecrease"),
      run: () => zoomFont(-1),
    },
    {
      id: "terminal.fontReset",
      title: t("cmd.terminal.fontReset"),
      category: t("category.terminal"),
      key: keyFor("terminal.fontReset"),
      run: () => updateSettings({ terminalFontSize: DEFAULT_SETTINGS.terminalFontSize }),
    },
    {
      id: "forward.open",
      title: t("cmd.forward.open"),
      category: t("category.terminal"),
      enabled: activeConnected,
      run: () => setForwardOpen(true),
    },
    {
      id: "view.toggleTheme",
      title: t("cmd.view.toggleTheme"),
      category: t("category.appearance"),
      run: () =>
        updateSettings({
          theme: effectiveResolved === "dark" ? "light" : "dark",
          customTheme: "",
        }),
    },
    {
      id: "theme.import",
      title: t("cmd.theme.import"),
      category: t("category.appearance"),
      run: () => importTheme(),
    },
    {
      id: "view.openSettings",
      title: t("cmd.view.openSettings"),
      category: t("category.settings"),
      key: keyFor("view.openSettings"),
      run: () => setSettingsOpen(true),
    },
    {
      id: "view.openSettingsJson",
      title: t("cmd.view.openSettingsJson"),
      category: t("category.settings"),
      run: () => openConfig("settings"),
    },
    {
      id: "view.openKeybindings",
      title: t("cmd.view.openKeybindings"),
      category: t("category.settings"),
      run: () => setKeybindingsOpen(true),
    },
    {
      id: "view.openKeybindingsJson",
      title: t("cmd.view.openKeybindingsJson"),
      category: t("category.settings"),
      run: () => openConfig("keybindings"),
    },
    {
      id: "view.openTasksJson",
      title: t("cmd.view.openTasksJson"),
      category: t("category.settings"),
      run: () => openConfig("tasks"),
    },
    {
      id: "view.openThemesDir",
      title: t("cmd.view.openThemesDir"),
      category: t("category.settings"),
      run: () => openConfig("themes"),
    },
    {
      id: "view.openConfigDir",
      title: t("cmd.view.openConfigDir"),
      category: t("category.settings"),
      run: () => openConfig("dir"),
    },
    {
      id: "view.reloadConfig",
      title: t("cmd.view.reloadConfig"),
      category: t("category.settings"),
      run: () => reloadConfigFromDisk(true),
    },
    {
      id: "workspace.save",
      title: t("cmd.workspace.save"),
      category: t("category.workspace"),
      enabled: tabs.length > 0,
      run: () =>
        setPrompt(
          buildSaveWorkspacePrompt(activeTab?.title ?? "", (name) => saveCurrentWorkspace(name)),
        ),
    },
    {
      id: "workspace.open",
      title: t("cmd.workspace.open"),
      category: t("category.workspace"),
      run: () => setWorkspacesOpen(true),
    },
    {
      id: "tasks.run",
      title: t("cmd.tasks.run"),
      category: t("category.tasks"),
      enabled: activeConnected,
      run: () => {
        if (activeTab) runTasksForSession(activeTab.sessionId, true);
      },
    },
  ];
}

/** 「保存工作区」提示弹窗的状态（命令面板与工作区对话框共用）。 */
export function buildSaveWorkspacePrompt(
  initial: string,
  onSubmit: (name: string) => void,
): PromptState {
  return {
    title: t("prompt.saveWorkspaceTitle"),
    label: t("prompt.saveWorkspaceLabel"),
    initial,
    placeholder: t("prompt.saveWorkspacePlaceholder"),
    confirmText: t("prompt.saveWorkspaceConfirm"),
    onSubmit,
  };
}
