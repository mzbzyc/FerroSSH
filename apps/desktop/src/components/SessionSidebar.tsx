import { useEffect, useMemo, useRef, useState } from "react";
import { colorTagColor } from "../colors";
import type { HostSummary, SessionProfile } from "../types";
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconEdit,
  IconSettings,
} from "./Icon";
import { useI18n } from "../i18n";

interface Props {
  hosts: HostSummary[];
  error: string | null;
  onRefresh: () => void;
  onPick: (host: HostSummary) => void;
  onNew: () => void;
  /** FerroSSH 自己保存的会话（~/.ferrossh/sessions.json） */
  profiles: SessionProfile[];
  profilesError: string | null;
  /** 单击：打开连接弹窗（编辑 / 补录密码） */
  onPickProfile: (profile: SessionProfile) => void;
  /** 双击：跳过弹窗直接用已保存的凭据连接 */
  onQuickConnect: (profile: SessionProfile) => void;
  onDeleteProfile: (id: string) => void;
  /** 拖拽排序：把 dragId 移到 targetId 前面，并归入 targetGroup 分组 */
  onReorderProfile: (dragId: string, targetId: string, targetGroup: string | null) => void;
  onImportMobaxterm: () => void;
  onExport: () => void;
  onOpenSettings: () => void;
  importing: boolean;
  importMessage: string | null;
  /** 已折叠的分组路径（持久化在 state.json） */
  collapsed: string[];
  onCollapsedChange: (next: string[]) => void;
}

interface GroupNode {
  /** 当前层级的名称 */
  name: string;
  /** 完整分组路径（如 prod/web），用于折叠状态与 key */
  path: string;
  children: GroupNode[];
  profiles: SessionProfile[];
}

/** 按 `group`（用 `/` 分段）构建分组树；未分组的进入根节点。组内会话保持传入顺序 */
function buildTree(profiles: SessionProfile[]): GroupNode {
  const root: GroupNode = { name: "", path: "", children: [], profiles: [] };
  const findOrCreate = (parent: GroupNode, name: string, path: string): GroupNode => {
    let node = parent.children.find((child) => child.name === name);
    if (!node) {
      node = { name, path, children: [], profiles: [] };
      parent.children.push(node);
    }
    return node;
  };

  for (const profile of profiles) {
    const raw = (profile.group ?? "").trim();
    if (!raw) {
      root.profiles.push(profile);
      continue;
    }
    const segments = raw
      .split("/")
      .map((seg) => seg.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      root.profiles.push(profile);
      continue;
    }
    let current = root;
    let path = "";
    for (const seg of segments) {
      path = path ? `${path}/${seg}` : seg;
      current = findOrCreate(current, seg, path);
    }
    current.profiles.push(profile);
  }

  const sortGroups = (node: GroupNode) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    node.children.forEach(sortGroups);
  };
  sortGroups(root);
  return root;
}

function countProfiles(node: GroupNode): number {
  let total = node.profiles.length;
  for (const child of node.children) total += countProfiles(child);
  return total;
}

const CLICK_DELAY_MS = 230;

export function SessionSidebar({
  hosts,
  error,
  onRefresh,
  onPick,
  onNew,
  profiles,
  profilesError,
  onPickProfile,
  onQuickConnect,
  onDeleteProfile,
  onReorderProfile,
  onImportMobaxterm,
  onExport,
  onOpenSettings,
  importing,
  importMessage,
  collapsed,
  onCollapsedChange,
}: Props) {
  const { t } = useI18n();
  const [keyword, setKeyword] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const clickTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    };
  }, []);

  const kw = keyword.trim().toLowerCase();

  const filteredHosts = useMemo(() => {
    if (!kw) return hosts;
    return hosts.filter(
      (h) =>
        h.alias.toLowerCase().includes(kw) ||
        h.hostname.toLowerCase().includes(kw) ||
        (h.user ?? "").toLowerCase().includes(kw),
    );
  }, [hosts, kw]);

  const filteredProfiles = useMemo(() => {
    if (!kw) return profiles;
    return profiles.filter(
      (p) =>
        p.name.toLowerCase().includes(kw) ||
        p.host.toLowerCase().includes(kw) ||
        p.user.toLowerCase().includes(kw) ||
        (p.group ?? "").toLowerCase().includes(kw),
    );
  }, [profiles, kw]);

  const tree = useMemo(() => buildTree(profiles), [profiles]);

  /** 最近连接过的会话（按 lastUsedAt 最大值，而不是列表顺序） */
  const mostRecentId = useMemo(() => {
    let best: SessionProfile | null = null;
    for (const p of profiles) {
      if (!p.lastUsedAt) continue;
      if (!best || (best.lastUsedAt ?? 0) < p.lastUsedAt) best = p;
    }
    return best?.id ?? null;
  }, [profiles]);

  const toggleGroup = (path: string) => {
    const next = collapsed.includes(path)
      ? collapsed.filter((p) => p !== path)
      : [...collapsed, path];
    onCollapsedChange(next);
  };

  const handleProfileClick = (profile: SessionProfile) => {
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      onPickProfile(profile);
    }, CLICK_DELAY_MS);
  };

  const handleProfileDoubleClick = (profile: SessionProfile) => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    onQuickConnect(profile);
  };

  const renderProfile = (profile: SessionProfile) => {
    const lastUsed = profile.lastUsedAt
      ? t("sidebar.lastUsed", { time: new Date(profile.lastUsedAt * 1000).toLocaleString() })
      : "";
    const dot = colorTagColor(profile.colorTag);
    const classes = [
      "profile-item",
      dragId === profile.id ? "dragging" : "",
      dragOverId === profile.id ? "drag-over" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <div
        key={profile.id}
        className={classes}
        draggable
        onDragStart={(event) => {
          setDragId(profile.id);
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", profile.id);
        }}
        onDragEnd={() => {
          setDragId(null);
          setDragOverId(null);
        }}
        onDragOver={(event) => {
          if (!dragId || dragId === profile.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          if (dragOverId !== profile.id) setDragOverId(profile.id);
        }}
        onDragLeave={() => {
          if (dragOverId === profile.id) setDragOverId(null);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const source = dragId || event.dataTransfer.getData("text/plain");
          setDragId(null);
          setDragOverId(null);
          if (source && source !== profile.id) {
            onReorderProfile(source, profile.id, profile.group ?? null);
          }
        }}
      >
        <button
          className="host-item"
          onClick={() => handleProfileClick(profile)}
          onDoubleClick={() => handleProfileDoubleClick(profile)}
          title={t("sidebar.profileTitle", {
            name: profile.name,
            user: profile.user || "-",
            host: profile.host,
            port: profile.port,
            lastUsed,
          })}
        >
          <span className="host-alias">
            {dot && <span className="profile-dot" style={{ background: dot }} />}
            {profile.name}
            {profile.group && <span className="profile-group">{profile.group}</span>}
            {profile.id === mostRecentId && profile.lastUsedAt && (
              <span className="profile-recent">{t("sidebar.recent")}</span>
            )}
          </span>
          <span className="host-meta">
            {profile.user || "-"}@{profile.host}:{profile.port}
          </span>
          {profile.passwordRequired && (
            <span className="profile-hint">{t("sidebar.passwordRequired")}</span>
          )}
        </button>
        <button
          className="profile-del"
          title={t("sidebar.editProfile")}
          aria-label={t("sidebar.editProfileLabel", { name: profile.name })}
          onClick={(event) => {
            event.stopPropagation();
            if (clickTimerRef.current !== null) {
              window.clearTimeout(clickTimerRef.current);
              clickTimerRef.current = null;
            }
            onPickProfile(profile);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <IconEdit size={12} />
        </button>
        <button
          className="profile-del"
          title={t("sidebar.deleteProfile")}
          aria-label={t("sidebar.deleteProfileLabel", { name: profile.name })}
          onClick={(event) => {
            event.stopPropagation();
            onDeleteProfile(profile.id);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <IconClose size={12} />
        </button>
      </div>
    );
  };

  const renderGroup = (node: GroupNode, depth: number) => {
    const isCollapsed = collapsed.includes(node.path);
    const count = countProfiles(node);
    return (
      <div key={node.path} className="group-node">
        <button
          type="button"
          className="group-header"
          style={{ paddingLeft: 6 + depth * 12 }}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? t("sidebar.expandGroup") : t("sidebar.collapseGroup")}
          onClick={() => toggleGroup(node.path)}
        >
          <span className="group-caret">
            {isCollapsed ? <IconChevronRight size={11} /> : <IconChevronDown size={11} />}
          </span>
          <span className="group-name">{node.name}</span>
          <span className="group-count">{count}</span>
        </button>
        {!isCollapsed && (
          <div className="group-body" style={{ paddingLeft: depth * 10 }}>
            {node.children.map((child) => renderGroup(child, depth + 1))}
            {node.profiles.map(renderProfile)}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="brand">
          <span className="brand-mark">&gt;_</span>
          <span className="brand-name">FerroSSH</span>
        </div>
        <button className="btn-primary small" onClick={onNew}>
          {t("topbar.newConnection")}
        </button>
      </div>

      <input
        className="search"
        placeholder={t("sidebar.searchPlaceholder")}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />

      {importMessage && <div className="sidebar-note">{importMessage}</div>}

      <div className="host-list-header">
        <span>{t("sidebar.mySessions")}</span>
        <span className="header-actions">
          <button
            className="link-btn"
            onClick={onImportMobaxterm}
            disabled={importing}
            title={t("sidebar.importTitle")}
          >
            {importing ? t("common.importing") : t("sidebar.import")}
          </button>
          <button
            className="link-btn"
            onClick={onExport}
            disabled={profiles.length === 0}
            title={t("sidebar.exportTitle")}
          >
            {t("sidebar.export")}
          </button>
        </span>
      </div>

      {profilesError && <div className="sidebar-error">{profilesError}</div>}

      <div className="host-list profile-list">
        {filteredProfiles.length === 0 && !profilesError && (
          <div className="host-empty">
            {profiles.length === 0
              ? t("sidebar.noProfiles")
              : t("sidebar.noMatchedProfiles")}
          </div>
        )}
        {kw
          ? filteredProfiles.map((profile) => renderProfile(profile))
          : tree.profiles.map((profile) => renderProfile(profile))}
        {!kw && tree.children.map((child) => renderGroup(child, 0))}
      </div>

      <div className="host-list-header">
        <span>{t("sidebar.sshConfig")}</span>
        <button className="link-btn" onClick={onRefresh} title={t("sidebar.refreshTitle")}>
          {t("common.refresh")}
        </button>
      </div>

      {error && <div className="sidebar-error">{error}</div>}

      <div className="host-list">
        {filteredHosts.length === 0 && !error && (
          <div className="host-empty">
            {hosts.length === 0
              ? t("sidebar.noHosts")
              : t("sidebar.noMatchedHosts")}
          </div>
        )}
        {filteredHosts.map((host) => (
          <button
            key={host.alias}
            className="host-item"
            onClick={() => onPick(host)}
            title={`${host.alias} -> ${host.hostname}:${host.port}`}
          >
            <span className="host-alias">{host.alias}</span>
            <span className="host-meta">
              {host.user ?? "-"}@{host.hostname}:{host.port}
            </span>
          </button>
        ))}
      </div>

      <div className="sidebar-footer">
        <button
          type="button"
          className="link-btn sidebar-settings"
          onClick={onOpenSettings}
          title={t("sidebar.settingsTitle")}
        >
          <IconSettings size={13} /> {t("sidebar.settings")}
        </button>
        <span className="sidebar-version">FerroSSH 0.1.0</span>
      </div>
    </aside>
  );
}
