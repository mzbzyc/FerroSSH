import { useEffect, useMemo, useState } from "react";
import type { Keybinding } from "../config";
import {
  DEFAULT_KEYBINDINGS,
  comboFromEvent,
  defaultBindingFor,
  displayCombo,
  evalWhen,
  normalizeBindings,
  type KeyContext,
} from "../keybindings";

export interface CommandMeta {
  id: string;
  title: string;
  category: string;
}

interface Props {
  commands: CommandMeta[];
  /** keybindings.json 中的自定义绑定 */
  userBindings: Keybinding[];
  onChange: (next: Keybinding[]) => void;
  onOpenJson: () => void;
  onClose: () => void;
}

function defaultKeysFor(commandId: string): Keybinding[] {
  return DEFAULT_KEYBINDINGS.filter((binding) => binding.command === commandId);
}

/** 判断两条绑定是否可能冲突（按键相同，且 when 条件不互斥） */
function conflicts(a: Keybinding, b: Keybinding): boolean {
  if (a.key !== b.key) return false;
  if (!a.when || !b.when) return true;
  if (a.when === b.when) return true;
  const contexts: KeyContext[] = [
    { terminal: true, input: false, sftp: false, sidebar: false, connected: true },
    { terminal: false, input: false, sftp: false, sidebar: false, connected: true },
    { terminal: false, input: true, sftp: false, sidebar: false, connected: true },
    { terminal: false, input: false, sftp: true, sidebar: false, connected: true },
    { terminal: false, input: false, sftp: false, sidebar: true, connected: true },
    { terminal: false, input: false, sftp: false, sidebar: false, connected: false },
  ];
  return contexts.some((ctx) => evalWhen(a.when, ctx) && evalWhen(b.when, ctx));
}

/** 键盘快捷方式设置（仿 VS Code）：查看全部命令的当前键位、录制新快捷键、冲突检测、重置 */
export function KeybindingsDialog({
  commands,
  userBindings,
  onChange,
  onOpenJson,
  onClose,
}: Props) {
  const [keyword, setKeyword] = useState("");
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const userMap = useMemo(() => {
    const map = new Map<string, Keybinding>();
    for (const binding of normalizeBindings(userBindings)) {
      if (!map.has(binding.command)) map.set(binding.command, binding);
    }
    return map;
  }, [userBindings]);

  /** 每个命令当前生效的绑定（自定义优先，否则默认；默认可能有多个键位，取第一个参与冲突判断） */
  const effective = useMemo(() => {
    const map = new Map<string, { binding: Keybinding; source: "user" | "default" }>();
    for (const cmd of commands) {
      const user = userMap.get(cmd.id);
      if (user) {
        map.set(cmd.id, { binding: user, source: "user" });
        continue;
      }
      const def = defaultBindingFor(cmd.id);
      if (def) map.set(cmd.id, { binding: def, source: "default" });
    }
    return map;
  }, [commands, userMap]);

  useEffect(() => {
    if (!recordingId) return;
    const handler = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecordingId(null);
        setError(null);
        return;
      }
      const combo = comboFromEvent(event);
      if (!combo) return;
      if (!/^(ctrl|alt|meta)\+/.test(combo) && !/^f\d{1,2}$/.test(combo)) {
        setError("快捷键需要包含 Ctrl / Alt / Meta，或使用 F1–F12 功能键");
        return;
      }
      const existing = userMap.get(recordingId);
      const def = defaultBindingFor(recordingId);
      const when = existing?.when ?? def?.when;
      const next = normalizeBindings(userBindings).filter(
        (binding) => binding.command !== recordingId,
      );
      next.push(when ? { key: combo, command: recordingId, when } : { key: combo, command: recordingId });
      onChange(next);
      setRecordingId(null);
      setError(null);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recordingId, userBindings, userMap, onChange]);

  const kw = keyword.trim().toLowerCase();

  const rows = useMemo(() => {
    return commands
      .map((cmd) => {
        const eff = effective.get(cmd.id);
        const defaults = defaultKeysFor(cmd.id);
        const conflictWith: string[] = [];
        if (eff) {
          for (const other of commands) {
            if (other.id === cmd.id) continue;
            const otherEff = effective.get(other.id);
            if (!otherEff) continue;
            // 默认绑定之间允许同键（例如同一命令多个键位不冲突；不同命令默认冲突理论上不存在）
            if (otherEff.source === "default" && eff.source === "default") continue;
            if (conflicts(eff.binding, otherEff.binding)) conflictWith.push(other.title);
          }
        }
        return { cmd, eff, defaults, conflictWith };
      })
      .filter((row) => {
        if (!kw) return true;
        const keys = [
          row.cmd.title,
          row.cmd.category,
          row.cmd.id,
          row.eff ? row.eff.binding.key : "",
          ...row.defaults.map((b) => b.key),
        ]
          .join(" ")
          .toLowerCase();
        return keys.includes(kw);
      });
  }, [commands, effective, kw]);

  const resetCommand = (commandId: string) => {
    onChange(normalizeBindings(userBindings).filter((binding) => binding.command !== commandId));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal keybindings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kb-header">
          <h2>键盘快捷方式</h2>
          <input
            className="kb-search"
            placeholder="搜索命令或按键…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <button type="button" className="btn-ghost small" onClick={onOpenJson}>
            打开 keybindings.json
          </button>
        </div>
        <div className="kb-hint">
          点击快捷键单元格后按下新组合键即可修改（需要 Ctrl / Alt / Meta 或 F1–F12）；Esc 取消。
          自定义绑定保存在 <code>keybindings.json</code>，覆盖默认键位；<code>when</code> 支持
          terminal / input / sftp / sidebar / connected。
        </div>
        {error && <div className="kb-error">{error}</div>}
        <div className="kb-table">
          <div className="kb-row kb-head">
            <span>命令</span>
            <span>快捷键</span>
            <span>来源</span>
            <span />
          </div>
          <div className="kb-body">
            {rows.length === 0 && <div className="kb-empty">没有匹配的命令</div>}
            {rows.map(({ cmd, eff, defaults, conflictWith }) => (
              <div key={cmd.id} className="kb-row">
                <span className="kb-cmd">
                  <span className="kb-cat">{cmd.category}</span>
                  {cmd.title}
                </span>
                <span className="kb-key-cell">
                  {recordingId === cmd.id ? (
                    <span className="kb-recording">请按下新快捷键…（Esc 取消）</span>
                  ) : eff ? (
                    <button
                      type="button"
                      className="kb-key"
                      title="点击修改快捷键"
                      onClick={() => {
                        setError(null);
                        setRecordingId(cmd.id);
                      }}
                    >
                      {displayCombo(eff.binding.key)}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="kb-key kb-key-empty"
                      title="点击添加快捷键"
                      onClick={() => {
                        setError(null);
                        setRecordingId(cmd.id);
                      }}
                    >
                      未绑定
                    </button>
                  )}
                  {eff?.source === "default" && defaults.length > 1 && (
                    <span className="kb-alt">
                      {defaults
                        .slice(1)
                        .map((b) => displayCombo(b.key))
                        .join(" / ")}
                    </span>
                  )}
                  {conflictWith.length > 0 && (
                    <span className="kb-conflict" title="与其它命令使用相同快捷键">
                      与「{conflictWith[0]}」冲突
                    </span>
                  )}
                </span>
                <span className={`kb-source ${eff?.source ?? "none"}`}>
                  {eff?.source === "user" ? "自定义" : eff?.source === "default" ? "默认" : "—"}
                </span>
                <span className="kb-actions">
                  {eff?.source === "user" && (
                    <button
                      type="button"
                      className="btn-ghost small"
                      title="恢复默认"
                      onClick={() => resetCommand(cmd.id)}
                    >
                      重置
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-actions">
          <span className="muted kb-foot-hint">
            提示：终端聚焦时 Ctrl+K 等字符键不会被全局快捷键拦截，保证 Shell 正常输入。
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
