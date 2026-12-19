import { useEffect, useState } from "react";
import { formatClock, type Tab } from "../appModel";
import type { Notification } from "../appTypes";
import type { ConfigOpenKind } from "../config";
import { useI18n } from "../i18n";

interface Props {
  activeTab: Tab | null;
  broadcast: boolean;
  broadcastTargets: string[];
  splitId: string | null;
  themeLabel: string;
  schemeLabel: string;
  configDir: string;
  configPortable: boolean;
  notifications: Notification[];
  onClearNotifications: () => void;
  onOpenSettings: () => void;
  onOpenConfig: (kind: ConfigOpenKind) => void;
  notify: (text: string, kind?: Notification["kind"]) => void;
}

/** 底部状态栏：连接状态 / 主机指纹详情 / 广播与传输徽标 / 主题 / 配置 / 通知中心。 */
export function StatusBar({
  activeTab,
  broadcast,
  broadcastTargets,
  splitId,
  themeLabel,
  schemeLabel,
  configDir,
  configPortable,
  notifications,
  onClearNotifications,
  onOpenSettings,
  onOpenConfig,
  notify,
}: Props) {
  const { t } = useI18n();
  const [notifOpen, setNotifOpen] = useState(false);
  const [fingerprintOpen, setFingerprintOpen] = useState(false);
  const [transferCount, setTransferCount] = useState(0);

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
      if (target && typeof target.closest === "function" && target.closest(".status-host-wrap")) {
        return;
      }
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

  return (
    <footer className="statusbar">
      <div className="statusbar-left">
        {activeTab ? (
          <>
            <span className={`badge ${activeTab.pending ? "closed" : activeTab.status}`}>
              {activeTab.pending
                ? t("status.notConnected")
                : activeTab.status === "connected"
                  ? t("status.connected")
                  : t("status.disconnected")}
            </span>
            <span className="status-host-wrap">
              <button
                type="button"
                className="mono status-host"
                title={t("status.hostTitle")}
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
                  <div className="fp-title">{t("status.fpTitle")}</div>
                  <code className="fp-value">{activeTab.fingerprint}</code>
                  <div className="fp-actions">
                    <button
                      type="button"
                      className="btn-ghost small"
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(activeTab.fingerprint)
                          .then(() => notify(t("status.fpCopied"), "ok"))
                          .catch(() => notify(t("status.copyFailed"), "error"));
                        setFingerprintOpen(false);
                      }}
                    >
                      {t("status.fpCopy")}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost small"
                      onClick={() => setFingerprintOpen(false)}
                    >
                      {t("common.close")}
                    </button>
                  </div>
                  <div className="fp-hint">
                    {t("status.fpHint")}
                  </div>
                </div>
              )}
            </span>
            {activeTab.pending ? (
              <span className="muted">{t("status.pendingHint")}</span>
            ) : activeTab.cwd ? (
              <span className="mono status-cwd" title={t("status.cwdTitle", { cwd: activeTab.cwd })}>
                {activeTab.cwd}
              </span>
            ) : null}
            {broadcast && (
              <span className="badge broadcast">
                {t("status.broadcastBadge", { count: broadcastTargets.length + 1 })}
              </span>
            )}
            {splitId && <span className="badge split">{t("status.splitBadge")}</span>}
            {transferCount > 0 && (
              <span className="badge transfer" title={t("status.transferTitle")}>
                {t("status.transferBadge", { count: transferCount })}
              </span>
            )}
            {activeTab.reason && <span className="muted">{activeTab.reason}</span>}
          </>
        ) : (
          <span className="muted">{t("status.notConnected")}</span>
        )}
      </div>
      <div className="statusbar-right">
        <button
          type="button"
          className="status-item"
          title={t("status.themeTitle")}
          onClick={onOpenSettings}
        >
          {t("status.themeItem", { theme: themeLabel, scheme: schemeLabel })}
        </button>
        <button
          type="button"
          className="status-item"
          title={configDir ? t("status.configTitle", { dir: configDir }) : t("status.openConfigDir")}
          onClick={() => onOpenConfig("dir")}
        >
          {t("status.configItem", { portable: configPortable ? t("status.portableSuffix") : "" })}
        </button>
        <div className="notif-wrap">
          <button
            type="button"
            className={`status-item ${notifOpen ? "active" : ""}`}
            title={t("status.notificationsTitle")}
            onClick={() => setNotifOpen((value) => !value)}
          >
            {t("status.notifications", {
              count: notifications.length > 0 ? ` (${notifications.length})` : "",
            })}
          </button>
          {notifOpen && (
            <div className="notif-popover" onMouseDown={(e) => e.stopPropagation()}>
              <div className="notif-head">
                <span>{t("status.notifications", { count: "" })}</span>
                <button type="button" className="btn-ghost small" onClick={onClearNotifications}>
                  {t("status.clear")}
                </button>
              </div>
              {notifications.length === 0 ? (
                <div className="notif-empty">{t("status.noNotifications")}</div>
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
  );
}
