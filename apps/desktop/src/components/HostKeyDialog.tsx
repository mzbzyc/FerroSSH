interface Props {
  host: string;
  port: number;
  fingerprint: string;
  busy: boolean;
  onCancel: () => void;
  onTrust: () => void;
}

/**
 * 首次连接确认主机密钥（TOFU）。
 * 指纹由后端在握手阶段计算，这里只负责展示与让用户做决定。
 */
export function HostKeyDialog({ host, port, fingerprint, busy, onCancel, onTrust }: Props) {
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>确认主机密钥</h2>

        <p className="modal-text">
          首次连接 <strong>{host}:{port}</strong>，请核对服务器指纹是否与管理员提供的一致：
        </p>

        <div className="fingerprint">{fingerprint || "（未获取到指纹）"}</div>

        <p className="modal-hint">
          信任后会写入 <code>~/.ferrossh/known_hosts</code>。此后若服务器指纹发生变化，
          连接会被直接拒绝，以防中间人攻击。
        </p>

        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn-primary" onClick={onTrust} disabled={busy}>
            {busy ? "连接中…" : "信任并继续"}
          </button>
        </div>
      </div>
    </div>
  );
}
