import type { WorkspaceSummary } from "../config";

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
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal workspace-modal" onClick={(e) => e.stopPropagation()}>
        <h2>工作区</h2>
        <div className="ws-hint">
          工作区把当前打开的标签页（连接信息，不含密码）保存到
          <code> workspaces/*.json</code>，之后可一键恢复；也可以用
          <code> --workspace &lt;名称&gt;</code> 启动参数直接打开。
        </div>
        <div className="ws-list">
          {workspaces.length === 0 && (
            <div className="ws-empty">还没有保存的工作区。先连接几个会话，再点击下方「保存当前标签为工作区」。</div>
          )}
          {workspaces.map((ws) => (
            <div key={ws.file} className="ws-row">
              <div className="ws-info">
                <div className="ws-name">{ws.name}</div>
                <div className="ws-meta">
                  {ws.tabCount} 个标签
                  {ws.updatedAt ? ` · 更新于 ${formatUpdated(ws.updatedAt)}` : ""}
                  <span className="ws-file"> · {ws.file}</span>
                </div>
              </div>
              <div className="ws-actions">
                <button type="button" className="btn-primary small" onClick={() => onOpen(ws)}>
                  打开
                </button>
                <button
                  type="button"
                  className="btn-ghost small"
                  onClick={() => onDelete(ws)}
                  title="删除工作区文件"
                >
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onSaveCurrent}>
            保存当前标签为工作区…
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
