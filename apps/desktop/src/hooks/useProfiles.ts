import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "../api";
import { sortProfiles } from "../appModel";
import type { HostSummary, SessionProfile } from "../types";
import { t } from "../i18n";

/**
 * SSH 配置主机列表 + 「我的会话」列表：加载、排序、拖拽排序、删除与 MobaXterm 导入。
 */
export function useProfiles(
  profileOrder: string[],
  profileOrderRef: MutableRefObject<string[]>,
  setProfileOrder: (ids: string[]) => void,
) {
  const [hosts, setHosts] = useState<HostSummary[]>([]);
  const [hostsError, setHostsError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<SessionProfile[]>([]);
  const [profilesError, setProfilesError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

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
  }, [profileOrderRef]);

  useEffect(() => {
    void refreshHosts();
    void refreshProfiles();
  }, [refreshHosts, refreshProfiles]);

  // 会话顺序变化（配置加载 / 拖拽）后重新排序
  useEffect(() => {
    setProfiles((prev) => (prev.length ? sortProfiles(prev, profileOrder) : prev));
  }, [profileOrder]);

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
        title: t("notice.importPickedTitle"),
        filters: [
          { name: t("notice.importPickedFilter"), extensions: ["ini"] },
          { name: t("notice.importPickedAll"), extensions: ["*"] },
        ],
      });
      if (!picked || Array.isArray(picked)) return;
      setImporting(true);
      setImportMessage(null);
      const summary = await api.importMobaxterm(picked);
      await refreshProfiles();
      if (summary.imported > 0) {
        setImportMessage(
          t("notice.imported", {
            imported: summary.imported,
            skipped: summary.skipped
              ? t("notice.importedSkipped", { count: summary.skipped })
              : "",
            passwordRequired: summary.passwordRequired
              ? t("notice.importedPasswordRequired", { count: summary.passwordRequired })
              : "",
          }),
        );
      } else if (summary.total === 0) {
        setImportMessage(t("notice.importNoBookmarks"));
      } else {
        setImportMessage(t("notice.importNoNew", { count: summary.skipped }));
      }
    } catch (err) {
      setImportMessage(t("notice.importFailed", { error: String(err) }));
    } finally {
      setImporting(false);
    }
  };

  return {
    hosts,
    hostsError,
    profiles,
    setProfiles,
    profilesRef,
    profilesError,
    setProfilesError,
    importing,
    importMessage,
    setImportMessage,
    refreshHosts,
    refreshProfiles,
    reorderProfile,
    deleteProfile,
    importMobaxterm,
  };
}
