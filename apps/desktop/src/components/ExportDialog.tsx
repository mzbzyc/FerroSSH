import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import * as api from "../api";
import type { ExportFormat } from "../types";

interface Props {
  /** 「我的会话」中的会话数量 */
  count: number;
  onClose: () => void;
  onDone: (message: string) => void;
}

/**
 * 导出保存的会话：ssh config 或 MobaXterm 格式。
 * 只导出主机 / 端口 / 用户 / 分组 / 私钥路径 / 跳板机，不包含密码与私钥口令。
 */
export function ExportDialog({ count, onClose, onDone }: Props) {
  const [format, setFormat] = useState<ExportFormat>("ssh-config");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const defaultPath = format === "ssh-config" ? "ssh_config" : "MobaXterm.ini";
      const target = await save({ defaultPath, title: "导出会话" });
      if (!target) return;
      const n = await api.exportProfiles(format, target);
      onDone(
        `已导出 ${n} 条会话（${format === "ssh-config" ? "ssh config" : "MobaXterm"}）到 ${target}`,
      );
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>导出会话</h2>
        <p className="muted">
          将「我的会话」中的 {count} 条会话导出为以下格式（不包含密码与私钥口令）。
        </p>

        <label className="checkbox">
          <input
            type="radio"
            name="export-format"
            checked={format === "ssh-config"}
            onChange={() => setFormat("ssh-config")}
          />
          <span>OpenSSH ssh config（~/.ssh/config 格式）</span>
        </label>
        <label className="checkbox">
          <input
            type="radio"
            name="export-format"
            checked={format === "mobaxterm"}
            onChange={() => setFormat("mobaxterm")}
          />
          <span>MobaXterm（MobaXterm.ini 书签格式）</span>
        </label>

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void run()}
            disabled={busy || count === 0}
          >
            {busy ? "导出中…" : "选择位置并导出"}
          </button>
        </div>
      </div>
    </div>
  );
}
