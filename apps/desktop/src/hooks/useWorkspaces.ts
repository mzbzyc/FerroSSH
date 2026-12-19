import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import * as api from "../api";
import * as cfg from "../config";
import type { WorkspaceSummary } from "../config";
import { sanitizeForm, type Tab } from "../appModel";
import type { ConnectResult, Notification } from "../appTypes";
import { EMPTY_CONNECT_FORM, type ConnectFormValues } from "../components/ConnectDialog";
import type { SessionProfile } from "../types";
import { t } from "../i18n";

interface Options {
  configReady: boolean;
  workspaces: WorkspaceSummary[];
  workspacesRef: MutableRefObject<WorkspaceSummary[]>;
  tabsRef: MutableRefObject<Tab[]>;
  profilesRef: MutableRefObject<SessionProfile[]>;
  setTabs: Dispatch<SetStateAction<Tab[]>>;
  setActiveId: Dispatch<SetStateAction<string | null>>;
  setSplitId: Dispatch<SetStateAction<string | null>>;
  setSftpOpen: Dispatch<SetStateAction<boolean>>;
  setWorkspacesOpen: Dispatch<SetStateAction<boolean>>;
  setWorkspaces: Dispatch<SetStateAction<WorkspaceSummary[]>>;
  notify: (text: string, kind?: Notification["kind"]) => void;
  handleConnect: (
    values: ConnectFormValues,
    trustHostKey?: boolean,
    silentHostKey?: boolean,
    onConnected?: (sessionId: string) => void,
  ) => Promise<ConnectResult>;
  pendingWorkspaceName: string | null;
  setPendingWorkspaceName: (name: string | null) => void;
}

/** M11 工作区：保存当前标签、打开（自动连接已保存凭据的会话）、删除与 `--workspace` 启动参数。 */
export function useWorkspaces({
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
}: Options) {
  const saveCurrentWorkspace = async (name: string) => {
    const payload = tabsRef.current
      .filter((tab) => tab.restore.host.trim() && tab.restore.user.trim())
      .map((tab) => ({
        id: tab.sessionId,
        title: tab.title,
        restore: sanitizeForm(tab.restore) as unknown as Record<string, unknown>,
      }));
    if (payload.length === 0) {
      notify(t("notice.workspaceNoTabs"), "warn");
      return;
    }
    try {
      const summary = await cfg.configSaveWorkspace(name, payload);
      setWorkspaces((prev) => {
        const rest = prev.filter((item) => item.file !== summary.file);
        return [summary, ...rest].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      });
      notify(t("notice.workspaceSaved", { name: summary.name, count: summary.tabCount }), "ok");
    } catch (err) {
      notify(t("notice.workspaceSaveFailed", { error: String(err) }), "error");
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
        notify(t("notice.workspaceHostKey", { title: tab.title }), "warn");
      } else if (result === "error") {
        notify(t("notice.workspaceAutoConnectFailed", { title: tab.title }), "warn");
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
        notify(t("notice.workspaceEmpty", { name: doc.name }), "warn");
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
        notify(t("notice.workspaceNoValidTabs", { name: doc.name }), "warn");
        return;
      }
      setTabs(pendingTabs);
      setActiveId(pendingTabs[0].sessionId);
      setSplitId(null);
      setSftpOpen(false);
      setWorkspacesOpen(false);
      notify(t("notice.workspaceOpened", { name: doc.name, count: pendingTabs.length }), "ok");
      void autoConnectWorkspaceTabs(pendingTabs);
    } catch (err) {
      notify(t("notice.workspaceOpenFailed", { error: String(err) }), "error");
    }
  };

  const deleteWorkspace = async (file: string) => {
    try {
      await cfg.configDeleteWorkspace(file);
      setWorkspaces((prev) => prev.filter((item) => item.file !== file));
      notify(t("notice.workspaceDeleted"), "info");
    } catch (err) {
      notify(t("notice.workspaceDeleteFailed", { error: String(err) }), "error");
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
    else notify(t("notice.workspaceNotFound", { name }), "warn");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configReady, pendingWorkspaceName, workspaces]);

  return { saveCurrentWorkspace, openWorkspace, deleteWorkspace, autoConnectWorkspaceTabs };
}
