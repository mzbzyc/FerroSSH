import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import * as api from "../api";
import type { ExportFormat } from "../types";
import { Modal } from "./Modal";
import { useI18n } from "../i18n";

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
  const { t } = useI18n();
  const [format, setFormat] = useState<ExportFormat>("ssh-config");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const defaultPath = format === "ssh-config" ? "ssh_config" : "MobaXterm.ini";
      const target = await save({ defaultPath, title: t("export.dialogTitle") });
      if (!target) return;
      const n = await api.exportProfiles(format, target);
      onDone(
        t("export.done", {
          count: n,
          format: format === "ssh-config" ? "ssh config" : "MobaXterm",
          target,
        }),
      );
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} busy={busy}>
        <h2>{t("export.title")}</h2>
        <p className="muted">
          {t("export.desc", { count })}
        </p>

        <label className="checkbox">
          <input
            type="radio"
            name="export-format"
            checked={format === "ssh-config"}
            onChange={() => setFormat("ssh-config")}
          />
          <span>{t("export.sshConfig")}</span>
        </label>
        <label className="checkbox">
          <input
            type="radio"
            name="export-format"
            checked={format === "mobaxterm"}
            onChange={() => setFormat("mobaxterm")}
          />
          <span>{t("export.mobaxterm")}</span>
        </label>

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void run()}
            disabled={busy || count === 0}
          >
            {busy ? t("common.exporting") : t("export.choose")}
          </button>
        </div>
    </Modal>
  );
}
