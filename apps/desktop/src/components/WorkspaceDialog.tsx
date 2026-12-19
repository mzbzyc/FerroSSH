import type { WorkspaceSummary } from "../config";
import { Modal } from "./Modal";
import { useI18n } from "../i18n";

interface Props {
  workspaces: WorkspaceSummary[];
  onOpen: (workspace: WorkspaceSummary) => void;
  onDelete: (workspace: WorkspaceSummary) => void;
  onSaveCurrent: () => void;
  onClose: () => void;
}

function formatUpdated(seconds: number): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 工作区管理（仿 VS Code 工作区）：保存一组标签页，之后一键恢复 */
export function WorkspaceDialog({ workspaces, onOpen, onDelete, onSaveCurrent, onClose }: Props) {
  const { t } = useI18n();
  return (
    <Modal onClose={onClose} className="workspace-modal">
        <h2>{t("workspace.title")}</h2>
        <div className="ws-hint">
          {t("workspace.descPrefix")}
          <code> workspaces/*.json</code>{t("workspace.descMiddle")}
          <code> --workspace &lt;名称&gt;</code>{t("workspace.descSuffix")}
        </div>
        <div className="ws-list">
          {workspaces.length === 0 && (
            <div className="ws-empty">{t("workspace.empty")}</div>
          )}
          {workspaces.map((ws) => (
            <div key={ws.file} className="ws-row">
              <div className="ws-info">
                <div className="ws-name">{ws.name}</div>
                <div className="ws-meta">
                  {t("workspace.tabCount", { count: ws.tabCount })}
                  {ws.updatedAt ? t("workspace.updatedAt", { time: formatUpdated(ws.updatedAt) }) : ""}
                  <span className="ws-file"> · {ws.file}</span>
                </div>
              </div>
              <div className="ws-actions">
                <button type="button" className="btn-primary small" onClick={() => onOpen(ws)}>
                  {t("workspace.open")}
                </button>
                <button
                  type="button"
                  className="btn-ghost small"
                  onClick={() => onDelete(ws)}
                  title={t("workspace.deleteTitle")}
                >
                  {t("common.delete")}
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onSaveCurrent}>
            {t("workspace.saveCurrent")}
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            {t("common.close")}
          </button>
        </div>
    </Modal>
  );
}
