import { useCallback, useEffect, useState, type FormEvent } from "react";
import * as api from "../api";
import type { ForwardInfo, ForwardKind } from "../types";
import type { MessageKey } from "../locales/zh-CN";
import { Modal } from "./Modal";
import { useI18n } from "../i18n";

interface Props {
  sessionId: string;
  sessionTitle: string;
  onClose: () => void;
}

const KIND_LABEL: Record<ForwardKind, MessageKey> = {
  local: "forward.local",
  remote: "forward.remote",
  dynamic: "forward.dynamic",
};

const KIND_HINT: Record<ForwardKind, MessageKey> = {
  local: "forward.localDesc",
  remote: "forward.remoteDesc",
  dynamic: "forward.dynamicDesc",
};

export function ForwardDialog({ sessionId, sessionTitle, onClose }: Props) {
  const { t } = useI18n();
  const [list, setList] = useState<ForwardInfo[]>([]);
  const [kind, setKind] = useState<ForwardKind>("local");
  const [bindHost, setBindHost] = useState("127.0.0.1");
  const [bindPort, setBindPort] = useState("");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const all = await api.forwardList();
      setList(all.filter((item) => item.sessionId === sessionId));
    } catch (err) {
      setError(String(err));
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;

    const bindPortNum = Number(bindPort);
    if (!Number.isInteger(bindPortNum) || bindPortNum < 0 || bindPortNum > 65535) {
      setError(t("forward.errorBindPort"));
      return;
    }

    let targetPortNum = 0;
    if (kind !== "dynamic") {
      if (!targetHost.trim()) {
        setError(t("forward.errorTargetHost"));
        return;
      }
      targetPortNum = Number(targetPort);
      if (!Number.isInteger(targetPortNum) || targetPortNum < 1 || targetPortNum > 65535) {
        setError(t("forward.errorTargetPort"));
        return;
      }
    }

    setBusy(true);
    setError(null);
    try {
      await api.forwardStart({
        sessionId,
        kind,
        bindHost: bindHost.trim() || "127.0.0.1",
        bindPort: bindPortNum,
        targetHost: kind === "dynamic" ? "" : targetHost.trim(),
        targetPort: kind === "dynamic" ? 0 : targetPortNum,
      });
      setBindPort("");
      if (kind !== "dynamic") setTargetPort("");
      await refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const stop = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.forwardStop(id);
      await refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} className="wide" busy={busy}>
        <h2>{t("forward.title", { title: sessionTitle })}</h2>

        <div className="fwd-tabs">
          {(Object.keys(KIND_LABEL) as ForwardKind[]).map((item) => (
            <button
              key={item}
              type="button"
              className={`fwd-tab ${kind === item ? "active" : ""}`}
              onClick={() => setKind(item)}
            >
              {t(KIND_LABEL[item])}
            </button>
          ))}
        </div>
        <p className="modal-hint">{t(KIND_HINT[kind])}</p>

        <form className="fwd-form" onSubmit={submit}>
          <div className="row">
            <label className="grow">
              <span>{t("forward.bindHost")}</span>
              <input
                value={bindHost}
                onChange={(e) => setBindHost(e.target.value)}
                placeholder="127.0.0.1"
              />
            </label>
            <label className="port">
              <span>{t("forward.bindPort")}</span>
              <input
                value={bindPort}
                onChange={(e) => setBindPort(e.target.value)}
                inputMode="numeric"
                placeholder={t("forward.bindPortPlaceholder")}
                required
              />
            </label>
          </div>

          {kind !== "dynamic" && (
            <div className="row">
              <label className="grow">
                <span>{kind === "local" ? t("forward.targetHostLocal") : t("forward.targetHostRemote")}</span>
                <input
                  value={targetHost}
                  onChange={(e) => setTargetHost(e.target.value)}
                  placeholder="127.0.0.1"
                />
              </label>
              <label className="port">
                <span>{t("forward.targetPort")}</span>
                <input
                  value={targetPort}
                  onChange={(e) => setTargetPort(e.target.value)}
                  inputMode="numeric"
                  placeholder="80"
                  required
                />
              </label>
            </div>
          )}

          {error && <div className="form-error">{error}</div>}

          <div className="modal-actions">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
              {t("common.close")}
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? t("common.processing") : t("forward.start")}
            </button>
          </div>
        </form>

        <div className="fwd-list">
          <div className="menu-title">
            {t("forward.listTitle", { count: list.length })}
            <button className="link-btn" onClick={() => void refresh()}>
              {t("common.refresh")}
            </button>
          </div>
          {list.length === 0 && (
            <div className="menu-empty">{t("forward.empty")}</div>
          )}
          {list.map((item) => (
            <div key={item.id} className="fwd-row">
              <span className={`fwd-kind ${item.kind}`}>
                {item.kind === "local" ? "-L" : item.kind === "remote" ? "-R" : "-D"}
              </span>
              <span className="fwd-desc">
                {item.kind === "dynamic"
                  ? `socks5://${item.bindHost}:${item.bindPort}`
                  : `${item.bindHost}:${item.bindPort} → ${item.targetHost}:${item.targetPort}`}
              </span>
              <button
                className="sftp-btn"
                onClick={() => void stop(item.id)}
                disabled={busy}
              >
                {t("common.stop")}
              </button>
            </div>
          ))}
        </div>
    </Modal>
  );
}
