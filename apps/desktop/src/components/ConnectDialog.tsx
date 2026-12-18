import { useState, type FormEvent } from "react";
import { COLOR_TAGS } from "../colors";

export interface ConnectFormValues {
  label: string;
  /** 分组（可选），用于侧栏归类，如 prod/web */
  group: string;
  /** 颜色标签（可选），取值为 COLOR_TAGS 的 id 或空串 */
  colorTag: string;
  host: string;
  port: string;
  user: string;
  password: string;
  identityPath: string;
  /** 加密私钥的口令 */
  passphrase: string;
  /** 使用 ssh-agent 认证 */
  useAgent: boolean;
  /** ssh-agent 套接字 / 命名管道，留空自动探测 */
  agentSock: string;
  /** 跳板机（ProxyJump），多跳用逗号分隔 */
  jump: string;
  savePassword: boolean;
  /** 来自「我的会话」时的会话 id；手动新建时为空串 */
  profileId: string;
  /** 连接成功后保存为会话（仅 profileId 为空时可勾选） */
  saveProfile: boolean;
  /** 重新连接重启后恢复的占位标签：连接成功后替换该标签（空串表示追加新标签） */
  replaceTabId: string;
}

interface Props {
  initial: ConnectFormValues | null;
  busy: boolean;
  /** 正在保存会话修改（编辑已有会话时） */
  savingProfile?: boolean;
  error: string | null;
  /** 会话来自「我的会话」时的提示（例如需要补录密码 / 口令） */
  notice?: string | null;
  onCancel: () => void;
  onSubmit: (values: ConnectFormValues) => void;
  /** 编辑已有会话时点击「保存修改」 */
  onSaveProfile?: (values: ConnectFormValues) => void;
}

export const EMPTY_CONNECT_FORM: ConnectFormValues = {
  label: "",
  group: "",
  colorTag: "",
  host: "",
  port: "22",
  user: "",
  password: "",
  identityPath: "",
  passphrase: "",
  useAgent: false,
  agentSock: "",
  jump: "",
  savePassword: false,
  profileId: "",
  saveProfile: false,
  replaceTabId: "",
};

export function ConnectDialog({
  initial,
  busy,
  savingProfile = false,
  error,
  notice,
  onCancel,
  onSubmit,
  onSaveProfile,
}: Props) {
  const [values, setValues] = useState<ConnectFormValues>(
    initial ?? EMPTY_CONNECT_FORM,
  );
  const disabled = busy || savingProfile;

  const set = <K extends keyof ConnectFormValues>(
    key: K,
    value: ConnectFormValues[K],
  ) => setValues((prev) => ({ ...prev, [key]: value }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    if (!values.host.trim() || !values.user.trim()) return;
    onSubmit(values);
  };

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{values.profileId ? "编辑或连接会话" : "新建 SSH 连接"}</h2>
        {notice && <div className="form-notice">{notice}</div>}

        <label>
          <span>显示名称</span>
          <input
            value={values.label}
            onChange={(e) => set("label", e.target.value)}
            placeholder="可选，默认 user@host"
            autoFocus
          />
        </label>

        <label>
          <span>分组（可选，用于侧栏归类）</span>
          <input
            value={values.group}
            onChange={(e) => set("group", e.target.value)}
            placeholder="如 prod/web"
          />
        </label>

        <div className="color-tags">
          <span className="color-tags-label">颜色标签</span>
          <button
            type="button"
            className={`color-swatch none ${values.colorTag ? "" : "active"}`}
            title="无颜色"
            aria-label="无颜色"
            onClick={() => set("colorTag", "")}
          >
            ∅
          </button>
          {COLOR_TAGS.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className={`color-swatch ${values.colorTag === tag.id ? "active" : ""}`}
              style={{ background: tag.color }}
              title={tag.label}
              aria-label={`颜色 ${tag.label}`}
              aria-pressed={values.colorTag === tag.id}
              onClick={() => set("colorTag", tag.id)}
            />
          ))}
        </div>

        <div className="row">
          <label className="grow">
            <span>主机（IP 或域名）</span>
            <input
              value={values.host}
              onChange={(e) => set("host", e.target.value)}
              placeholder="10.0.0.10"
              required
            />
          </label>
          <label className="port">
            <span>端口</span>
            <input
              value={values.port}
              onChange={(e) => set("port", e.target.value)}
              inputMode="numeric"
            />
          </label>
        </div>

        <label>
          <span>用户名</span>
          <input
            value={values.user}
            onChange={(e) => set("user", e.target.value)}
            placeholder="root"
            required
          />
        </label>

        <label>
          <span>密码（留空则使用系统钥匙串中已保存的密码）</span>
          <input
            type="password"
            value={values.password}
            onChange={(e) => set("password", e.target.value)}
            placeholder="仅本次连接使用，不写入配置文件"
            autoComplete="off"
          />
        </label>

        <label>
          <span>私钥路径（可选，优先于密码）</span>
          <input
            value={values.identityPath}
            onChange={(e) => set("identityPath", e.target.value)}
            placeholder="C:\\Users\\me\\.ssh\\id_ed25519"
          />
        </label>

        <label>
          <span>私钥口令（仅加密私钥需要，不写入配置）</span>
          <input
            type="password"
            value={values.passphrase}
            onChange={(e) => set("passphrase", e.target.value)}
            placeholder="未加密私钥留空即可"
            autoComplete="off"
          />
        </label>

        <label className="checkbox">
          <input
            type="checkbox"
            checked={values.useAgent}
            onChange={(e) => set("useAgent", e.target.checked)}
          />
          <span>使用 ssh-agent 认证（优先于私钥与密码，私钥不经过本程序）</span>
        </label>

        {values.useAgent && (
          <label>
            <span>Agent 套接字 / 命名管道（留空自动探测）</span>
            <input
              value={values.agentSock}
              onChange={(e) => set("agentSock", e.target.value)}
              placeholder="\\.\pipe\openssh-ssh-agent"
            />
          </label>
        )}

        <label>
          <span>跳板机 ProxyJump（可选，多跳用逗号分隔）</span>
          <input
            value={values.jump}
            onChange={(e) => set("jump", e.target.value)}
            placeholder="user@bastion:22 或 ~/.ssh/config 中的别名"
          />
        </label>

        {!values.profileId && (
          <label className="checkbox">
            <input
              type="checkbox"
              checked={values.saveProfile}
              onChange={(e) => set("saveProfile", e.target.checked)}
            />
            <span>连接成功后保存为会话（显示在左侧「我的会话」，不保存明文密码）</span>
          </label>
        )}

        <label className="checkbox">
          <input
            type="checkbox"
            checked={values.savePassword}
            onChange={(e) => set("savePassword", e.target.checked)}
          />
          <span>认证成功后把密码保存到系统钥匙串（Windows 凭据管理器 / macOS 钥匙串）</span>
        </label>

        {error && <div className="form-error">{error}</div>}

        <div className="modal-actions">
          {values.profileId && onSaveProfile && (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => onSaveProfile(values)}
              disabled={disabled}
              title="只保存会话配置，不发起连接"
            >
              {savingProfile ? "保存中…" : "保存修改"}
            </button>
          )}
          <button type="button" className="btn-ghost" onClick={onCancel} disabled={disabled}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={disabled}>
            {busy ? "连接中…" : "连接"}
          </button>
        </div>
      </form>
    </div>
  );
}
