import { Modal } from "./Modal";
import { useI18n } from "../i18n";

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
  const { t } = useI18n();
  return (
    <Modal onClose={onCancel} busy={busy}>
        <h2>{t("hostkey.title")}</h2>

        <p className="modal-text">
          {t("hostkey.descPrefix")}<strong>{host}:{port}</strong>{t("hostkey.descSuffix")}
        </p>

        <div className="fingerprint">{fingerprint || t("hostkey.missing")}</div>

        <p className="modal-hint">
          {t("hostkey.trustHintPrefix")}<code>~/.ferrossh/known_hosts</code>{t("hostkey.trustHintSuffix")}
        </p>

        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button type="button" className="btn-primary" onClick={onTrust} disabled={busy}>
            {busy ? t("common.connecting") : t("hostkey.trust")}
          </button>
        </div>
    </Modal>
  );
}
