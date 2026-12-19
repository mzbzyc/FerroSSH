import { useEffect, useState, type FormEvent } from "react";
import * as api from "../api";
import type { Tab } from "../appModel";
import type { MenuKind } from "../appTypes";
import type { Snippet } from "../types";
import { IconChevronDown, IconClose, IconSplit } from "./Icon";
import { Menu } from "./Menu";
import { useI18n } from "../i18n";

interface Props {
  tabs: Tab[];
  activeId: string | null;
  splitId: string | null;
  sftpOpen: boolean;
  broadcast: boolean;
  broadcastTargets: string[];
  forwardOpen: boolean;
  menu: MenuKind;
  snippets: Snippet[];
  onMenuChange: (menu: MenuKind) => void;
  onActivate: (sessionId: string) => void;
  onCloseTab: (sessionId: string) => void;
  onCloseOtherTabs: (sessionId: string) => void;
  onTogglePin: (sessionId: string) => void;
  onRenameTab: (sessionId: string, title: string) => void;
  onReorderTabs: (dragId: string, targetId: string) => void;
  onNewConnection: () => void;
  onOpenPalette: () => void;
  onSetSplit: (sessionId: string | null) => void;
  onToggleSftp: () => void;
  onToggleBroadcast: () => void;
  onOpenForward: () => void;
  onAddSnippet: (snippet: Snippet) => void;
  onRemoveSnippet: (id: string) => void;
}

/** 标签栏 + 工具栏 + 分屏 / 片段菜单 + 标签右键 / 标签列表菜单。 */
export function TopBar({
  tabs,
  activeId,
  splitId,
  sftpOpen,
  broadcast,
  broadcastTargets,
  forwardOpen,
  menu,
  snippets,
  onMenuChange,
  onActivate,
  onCloseTab,
  onCloseOtherTabs,
  onTogglePin,
  onRenameTab,
  onReorderTabs,
  onNewConnection,
  onOpenPalette,
  onSetSplit,
  onToggleSftp,
  onToggleBroadcast,
  onOpenForward,
  onAddSnippet,
  onRemoveSnippet,
}: Props) {
  const { t } = useI18n();
  const [renamingTab, setRenamingTab] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; sessionId: string } | null>(null);
  const [tabListMenu, setTabListMenu] = useState<{ x: number; y: number } | null>(null);
  const [newName, setNewName] = useState("");
  const [newCmd, setNewCmd] = useState("");
  const [newEnter, setNewEnter] = useState(true);

  const activeTab = tabs.find((tab) => tab.sessionId === activeId) ?? null;

  const startRename = (tab: Tab) => {
    setRenamingTab(tab.sessionId);
    setRenameValue(tab.title);
  };

  const commitRename = (sessionId: string) => {
    const title = renameValue.trim();
    if (title) onRenameTab(sessionId, title);
    setRenamingTab(null);
  };

  // 命令面板「重命名当前标签」通过自定义事件触发
  useEffect(() => {
    const onRequest = () => {
      if (activeTab) startRename(activeTab);
    };
    window.addEventListener("ferrossh-rename-active-tab", onRequest);
    return () => window.removeEventListener("ferrossh-rename-active-tab", onRequest);
  });

  // 菜单打开时点击工具栏 / 菜单以外区域关闭
  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".toolbar-menu") || target?.closest(".tabbar-toggle")) return;
      onMenuChange(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu, onMenuChange]);

  // 标签菜单 / 标签列表点击别处关闭
  useEffect(() => {
    if (!tabMenu && !tabListMenu) return;
    const close = () => {
      setTabMenu(null);
      setTabListMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [tabMenu, tabListMenu]);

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
    onAddSnippet({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: newName.trim() || command,
      command,
      enter: newEnter,
    });
    setNewName("");
    setNewCmd("");
  };

  return (
    <>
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
            onDragLeave={() => setDragOverTabId((prev) => (prev === tab.sessionId ? null : prev))}
            onDrop={(event) => {
              event.preventDefault();
              if (dragTabId) onReorderTabs(dragTabId, tab.sessionId);
              setDragTabId(null);
              setDragOverTabId(null);
            }}
            onDragEnd={() => {
              setDragTabId(null);
              setDragOverTabId(null);
            }}
            onClick={() => onActivate(tab.sessionId)}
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
                ? t("topbar.tabPendingTitle", {
                    target: `${tab.restore.user}@${tab.restore.host}:${tab.restore.port || 22}`,
                  })
                : t("topbar.tabFingerprintTitle", { fingerprint: tab.fingerprint })
            }
          >
            <span className="tab-dot" />
            {tab.pinned && (
              <span className="tab-pin" title={t("topbar.pinned")}>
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
              <span className="tab-split" title={t("topbar.splitBadgeTitle")}>
                <IconSplit size={12} />
              </span>
            )}
            <button
              className="tab-close"
              aria-label={t("topbar.closeTab")}
              onClick={(event) => {
                event.stopPropagation();
                onCloseTab(tab.sessionId);
              }}
            >
              <IconClose size={13} />
            </button>
          </div>
        ))}
        <button className="tab-new" title={t("topbar.newConnection")} onClick={onNewConnection}>
          +
        </button>
        {tabs.length > 1 && (
          <button
            className="tab-overflow-btn"
            title={t("topbar.allTabs")}
            onClick={(event) => {
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              setTabListMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            <IconChevronDown size={12} />
          </button>
        )}
        <div className="tabbar-spacer" />
        <div className="tabbar-group" role="group" aria-label={t("topbar.view")}>
          <button
            className={`tabbar-toggle ${splitId ? "active" : ""}`}
            disabled={!activeTab || activeTab.pending}
            aria-pressed={!!splitId}
            aria-haspopup="menu"
            aria-expanded={menu === "split"}
            title={t("topbar.splitTitle")}
            onClick={() => onMenuChange(menu === "split" ? null : "split")}
          >
            {t("topbar.split")}
          </button>
          <button
            className={`tabbar-toggle ${sftpOpen ? "active" : ""}`}
            disabled={!activeTab || activeTab.pending}
            aria-pressed={sftpOpen}
            title={t("topbar.sftpTitle")}
            onClick={onToggleSftp}
          >
            SFTP
          </button>
        </div>
        <div className="tabbar-group" role="group" aria-label={t("topbar.tools")}>
          <button
            className={`tabbar-toggle ${broadcast ? "active" : ""}`}
            disabled={!activeTab || activeTab.pending}
            aria-pressed={broadcast}
            title={t("topbar.broadcastTitle")}
            onClick={onToggleBroadcast}
          >
            {broadcast ? t("topbar.broadcastCount", { count: broadcastTargets.length + 1 }) : t("topbar.broadcast")}
          </button>
          <button
            className={`tabbar-toggle ${menu === "snippets" ? "active" : ""}`}
            disabled={!activeTab || activeTab.pending}
            aria-haspopup="menu"
            aria-expanded={menu === "snippets"}
            title={t("topbar.snippetsTitle")}
            onClick={() => onMenuChange(menu === "snippets" ? null : "snippets")}
          >
            {t("topbar.snippets")}
          </button>
          <button
            className={`tabbar-toggle ${forwardOpen ? "active" : ""}`}
            disabled={!activeTab || activeTab.pending}
            aria-haspopup="dialog"
            title={t("topbar.forwardTitle")}
            onClick={() => {
              onMenuChange(null);
              onOpenForward();
            }}
          >
            {t("topbar.forward")}
          </button>
        </div>
        <div className="tabbar-group" role="group" aria-label={t("topbar.global")}>
          <button
            className="tabbar-toggle"
            title={t("topbar.commandsTitle")}
            onClick={onOpenPalette}
          >
            {t("topbar.commands")}
          </button>
        </div>
      </div>

      {menu === "split" && activeTab && (
        <Menu className="toolbar-menu" label={t("topbar.splitMenuLabel")} onClose={() => onMenuChange(null)}>
          <div className="menu-title">{t("topbar.splitMenuLabel")}</div>
          {splitId && (
            <button
              className="menu-item"
              onClick={() => {
                onSetSplit(null);
                onMenuChange(null);
              }}
            >
              {t("topbar.cancelSplit")}
            </button>
          )}
          {tabs
            .filter((tab) => tab.sessionId !== activeId)
            .map((tab) => (
              <button
                key={tab.sessionId}
                className={`menu-item ${splitId === tab.sessionId ? "selected" : ""}`}
                onClick={() => {
                  onSetSplit(tab.sessionId);
                  onMenuChange(null);
                }}
              >
                {tab.title}
                <span className="muted">
                  {tab.pending
                    ? t("topbar.tabStatusPending")
                    : tab.status === "connected"
                      ? t("topbar.tabStatusConnected")
                      : t("topbar.tabStatusClosed")}
                </span>
              </button>
            ))}
          {tabs.length < 2 && (
            <div className="menu-empty">{t("topbar.splitHint")}</div>
          )}
        </Menu>
      )}

      {menu === "snippets" && (
        <Menu
          className="toolbar-menu snippets-menu"
          label={t("topbar.snippetsLabel")}
          closeOnTab={false}
          onClose={() => onMenuChange(null)}
        >
          <div className="menu-title">
            {t("topbar.snippetsLabel")}
            <span className="muted"> {t("topbar.snippetsHint")}</span>
          </div>
          <div className="snippet-list">
            {snippets.length === 0 && (
              <div className="menu-empty">{t("topbar.snippetsEmpty")}</div>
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
                  title={t("topbar.snippetDelete")}
                  onClick={() => onRemoveSnippet(snippet.id)}
                >
                  <IconClose size={12} />
                </button>
              </div>
            ))}
          </div>
          <form className="snippet-form" onSubmit={addSnippet}>
            <input
              placeholder={t("topbar.snippetNamePlaceholder")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <input
              placeholder={t("topbar.snippetCmdPlaceholder")}
              value={newCmd}
              onChange={(e) => setNewCmd(e.target.value)}
            />
            <label className="checkbox">
              <input
                type="checkbox"
                checked={newEnter}
                onChange={(e) => setNewEnter(e.target.checked)}
              />
              <span>{t("topbar.snippetEnter")}</span>
            </label>
            <button className="btn-primary small" type="submit" disabled={!newCmd.trim()}>
              {t("common.add")}
            </button>
          </form>
        </Menu>
      )}

      {tabMenu && (
        <Menu
          className="tab-menu"
          label={t("topbar.tabMenuLabel")}
          style={{ left: tabMenu.x, top: tabMenu.y }}
          onClose={() => setTabMenu(null)}
        >
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              const target = tabs.find((tab) => tab.sessionId === tabMenu.sessionId);
              if (target) startRename(target);
              setTabMenu(null);
            }}
          >
            {t("topbar.rename")}
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onTogglePin(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            {tabs.find((tab) => tab.sessionId === tabMenu.sessionId)?.pinned
              ? t("topbar.unpin")
              : t("topbar.pin")}
          </button>
          <div className="sftp-menu-sep" />
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onCloseTab(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            {t("topbar.close")}
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onCloseOtherTabs(tabMenu.sessionId);
              setTabMenu(null);
            }}
          >
            {t("topbar.closeOthers")}
          </button>
        </Menu>
      )}

      {tabListMenu && (
        <Menu
          className="tab-menu tab-list-menu"
          label={t("topbar.allTabs")}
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
                onActivate(tab.sessionId);
                setTabListMenu(null);
              }}
            >
              <span className={`tab-list-dot ${tab.pending ? "pending" : tab.status}`} />
              <span className="tab-list-title">{tab.title}</span>
              {tab.pinned && <span className="tab-list-pin">{t("topbar.pinBadge")}</span>}
            </button>
          ))}
        </Menu>
      )}
    </>
  );
}
