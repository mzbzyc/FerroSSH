import type { Dispatch, PointerEvent as ReactPointerEvent, RefObject, SetStateAction } from "react";
import type { ITheme } from "@xterm/xterm";
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type Tab,
} from "../appModel";
import type { Settings } from "../settings";
import { TerminalPane } from "./TerminalPane";
import { useI18n } from "../i18n";

interface Props {
  tabs: Tab[];
  activeId: string | null;
  splitId: string | null;
  splitRatio: number;
  resizingSplit: boolean;
  terminalsRef: RefObject<HTMLDivElement>;
  splitActive: boolean;
  firstVisibleId: string | null;
  broadcastTargets: string[];
  terminalTheme: ITheme;
  settings: Settings;
  importing: boolean;
  hostCount: number;
  onFontZoom: (delta: number) => void;
  onFontReset: () => void;
  onShellReady: (sessionId: string) => void;
  onCwd: (sessionId: string, cwd: string) => void;
  onActivatePane: (sessionId: string) => void;
  onClosed: (sessionId: string, reason: string) => void;
  onReconnectTab: (tab: Tab) => void;
  onStartSplitResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onSetSplitRatio: Dispatch<SetStateAction<number>>;
  onNewConnection: () => void;
  onImportMobaxterm: () => void;
  onOpenKeybindings: () => void;
}

/** 终端区：标签对应的终端面板、可拖动分屏分隔条与空状态引导。 */
export function TerminalArea({
  tabs,
  activeId,
  splitId,
  splitRatio,
  resizingSplit,
  terminalsRef,
  splitActive,
  firstVisibleId,
  broadcastTargets,
  terminalTheme,
  settings,
  importing,
  hostCount,
  onFontZoom,
  onFontReset,
  onShellReady,
  onCwd,
  onActivatePane,
  onClosed,
  onReconnectTab,
  onStartSplitResize,
  onSetSplitRatio,
  onNewConnection,
  onImportMobaxterm,
  onOpenKeybindings,
}: Props) {
  const { t } = useI18n();
  const splitGrowFor = (sessionId: string): number | undefined => {
    if (!splitActive) return undefined;
    return sessionId === firstVisibleId ? splitRatio : 1 - splitRatio;
  };

  return (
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
                ? t("terminal.area.panePending")
                : tab.status === "closed"
                  ? t("terminal.area.paneClosed")
                  : ""
            }`
          : undefined;
        if (tab.pending) {
          return (
            <div
              key={tab.sessionId}
              className={`terminal-pane restored-pane ${visible ? "active" : "hidden"} ${
                focused ? "focused" : ""
              }`}
              style={
                visible && splitActive
                  ? { flexGrow: splitGrowFor(tab.sessionId) }
                  : undefined
              }
              onMouseDown={() => onActivatePane(tab.sessionId)}
            >
              {paneTitle && <div className="pane-header">{paneTitle}</div>}
              <div className="restored-body">
                <div className="restored-title">{t("terminal.area.pendingTitle", { title: tab.title })}</div>
                <div className="restored-meta">
                  {tab.restore.user}@{tab.restore.host}:{tab.restore.port || 22}
                </div>
                <div className="restored-hint">
                  {t("terminal.area.pendingHint")}
                </div>
                <button className="btn-primary" onClick={() => onReconnectTab(tab)}>
                  {t("terminal.area.reconnect")}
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
            onFontZoom={onFontZoom}
            onFontReset={onFontReset}
            onShellReady={(sid) => onShellReady(sid)}
            onCwd={(next) => onCwd(tab.sessionId, next)}
            onActivate={onActivatePane}
            onClosed={onClosed}
            onReconnect={() => onReconnectTab(tab)}
          />
        );
      })}
      {splitActive && (
        <div
          className={`split-divider ${resizingSplit ? "dragging" : ""}`}
          style={{ left: `${splitRatio * 100}%` }}
          role="separator"
          aria-orientation="vertical"
          aria-label={t("terminal.area.splitLabel")}
          aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
          aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
          aria-valuenow={Math.round(splitRatio * 100)}
          tabIndex={0}
          title={t("terminal.area.splitTitle")}
          onPointerDown={onStartSplitResize}
          onDoubleClick={() => onSetSplitRatio(DEFAULT_SPLIT_RATIO)}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              onSetSplitRatio((ratio) => clampSplitRatio(ratio - 0.05));
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              onSetSplitRatio((ratio) => clampSplitRatio(ratio + 0.05));
            } else if (event.key === "Home") {
              event.preventDefault();
              onSetSplitRatio(DEFAULT_SPLIT_RATIO);
            }
          }}
        />
      )}
      {tabs.length === 0 && (
        <div className="empty-state">
          <h1>FerroSSH</h1>
          <p>{t("terminal.empty.desc")}</p>
          <div className="empty-actions">
            <button className="btn-primary" onClick={onNewConnection}>
              {t("terminal.empty.new")}
            </button>
            <button className="btn-ghost" disabled={importing} onClick={onImportMobaxterm}>
              {importing ? t("common.importing") : t("terminal.empty.import")}
            </button>
            <button className="btn-ghost" onClick={onOpenKeybindings}>
              {t("terminal.empty.shortcuts")}
            </button>
          </div>
          <p className="empty-hint">
            {hostCount > 0
              ? t("terminal.empty.hostsFound", { count: hostCount })
              : t("terminal.empty.editConfig")}
            {t("terminal.empty.hintPrefix")}
            <kbd>Ctrl+Shift+P</kbd>
            {t("terminal.empty.hintMiddle")}
            <kbd>Ctrl+K</kbd>
            {t("terminal.empty.hintSuffix")}
          </p>
        </div>
      )}
    </div>
  );
}
