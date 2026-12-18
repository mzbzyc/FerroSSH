import { useCallback, useEffect, useState, type FormEvent } from "react";
import * as api from "../api";
import type { ForwardInfo, ForwardKind } from "../types";

interface Props {
  sessionId: string;
  sessionTitle: string;
  onClose: () => void;
}

const KIND_LABEL: Record<ForwardKind, string> = {
  local: "-L 本地转发",
  remote: "-R 远程转发",
  dynamic: "-D 动态 SOCKS5",
};

const KIND_HINT: Record<ForwardKind, string> = {
  local:
    "访问本机「监听地址:端口」时，经 SSH 隧道转到远端能访问的「目标主机:目标端口」（等价 ssh -L）。",
  remote:
    "在远端服务器监听「监听地址:端口」，进来的连接经 SSH 隧道转回本机能访问的「目标主机:目标端口」（等价 ssh -R）。",
  dynamic:
    "在本机开启 SOCKS5 代理（无认证），把浏览器 / 工具的代理设为 socks5://监听地址:端口，流量经 SSH 隧道发出（等价 ssh -D）。",
};

export function ForwardDialog({ sessionId, sessionTitle, onClose }: Props) {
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
      setError("监听端口无效：请填 1-65535，或填 0 让系统 / 服务端分配随机端口");
      return;
    }

    let targetPortNum = 0;
    if (kind !== "dynamic") {
      if (!targetHost.trim()) {
        setError("请填写目标主机");
        return;
      }
      targetPortNum = Number(targetPort);
      if (!Number.isInteger(targetPortNum) || targetPortNum < 1 || targetPortNum > 65535) {
        setError("目标端口无效：请填 1-65535");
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
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>端口转发 · {sessionTitle}</h2>

        <div className="fwd-tabs">
          {(Object.keys(KIND_LABEL) as ForwardKind[]).map((item) => (
            <button
              key={item}
              type="button"
              className={`fwd-tab ${kind === item ? "active" : ""}`}
              onClick={() => setKind(item)}
            >
              {KIND_LABEL[item]}
            </button>
          ))}
        </div>
        <p className="modal-hint">{KIND_HINT[kind]}</p>

        <form className="fwd-form" onSubmit={submit}>
          <div className="row">
            <label className="grow">
              <span>监听地址</span>
              <input
                value={bindHost}
                onChange={(e) => setBindHost(e.target.value)}
                placeholder="127.0.0.1"
              />
            </label>
            <label className="port">
              <span>监听端口</span>
              <input
                value={bindPort}
                onChange={(e) => setBindPort(e.target.value)}
                inputMode="numeric"
                placeholder="0 = 随机"
                required
              />
            </label>
          </div>

          {kind !== "dynamic" && (
            <div className="row">
              <label className="grow">
                <span>{kind === "local" ? "目标主机（远端可达）" : "目标主机（本机可达）"}</span>
                <input
                  value={targetHost}
                  onChange={(e) => setTargetHost(e.target.value)}
                  placeholder="127.0.0.1"
                />
              </label>
              <label className="port">
                <span>目标端口</span>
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
              关闭
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? "处理中…" : "启动转发"}
            </button>
          </div>
        </form>

        <div className="fwd-list">
          <div className="menu-title">
            当前会话的转发（{list.length}）
            <button className="link-btn" onClick={() => void refresh()}>
              刷新
            </button>
          </div>
          {list.length === 0 && (
            <div className="menu-empty">还没有运行中的转发。</div>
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
                停止
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
