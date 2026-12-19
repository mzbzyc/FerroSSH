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
import { useI18n } from "../i18n";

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
  const { t } = useI18n();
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
        setError(t("keybindings.errorNeedsModifier"));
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
        const conflictWith: { id: string; title: string; source: "user" | "default" }[] = [];
        if (eff) {
          for (const other of commands) {
            if (other.id === cmd.id) continue;
            const otherEff = effective.get(other.id);
            if (!otherEff) continue;
            // 默认绑定之间允许同键（例如同一命令多个键位不冲突；不同命令默认冲突理论上不存在）
            if (otherEff.source === "default" && eff.source === "default") continue;
            if (conflicts(eff.binding, otherEff.binding)) {
              conflictWith.push({ id: other.id, title: other.title, source: otherEff.source });
            }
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

  /** 一键替换：移除冲突命令的自定义键位（自定义键位优先于默认键位，替换后当前命令生效） */
  const replaceConflicts = (conflictIds: string[]) => {
    const ids = new Set(conflictIds);
    onChange(normalizeBindings(userBindings).filter((binding) => !ids.has(binding.command)));
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal keybindings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="kb-header">
          <h2>{t("keybindings.title")}</h2>
          <input
            className="kb-search"
            placeholder={t("keybindings.searchPlaceholder")}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <button type="button" className="btn-ghost small" onClick={onOpenJson}>
            {t("keybindings.openJson")}
          </button>
        </div>
        <div className="kb-hint">
          {t("keybindings.intro")}
          {t("keybindings.introSavedPrefix")}
          <code>keybindings.json</code>
          {t("keybindings.introSavedSuffix")}
          <code>when</code> terminal / input / sftp / sidebar / connected.
        </div>
        {error && <div className="kb-error">{error}</div>}
        <div className="kb-table">
          <div className="kb-row kb-head">
            <span>{t("keybindings.columnCommand")}</span>
            <span>{t("keybindings.columnKeys")}</span>
            <span>{t("keybindings.columnSource")}</span>
            <span />
          </div>
          <div className="kb-body">
            {rows.length === 0 && <div className="kb-empty">{t("keybindings.empty")}</div>}
            {rows.map(({ cmd, eff, defaults, conflictWith }) => (
              <div
                key={cmd.id}
                className={`kb-row ${conflictWith.length > 0 ? "conflict" : ""}`}
              >
                <span className="kb-cmd">
                  <span className="kb-cat">{cmd.category}</span>
                  {cmd.title}
                </span>
                <span className="kb-key-cell">
                  {recordingId === cmd.id ? (
                    <span className="kb-recording">{t("keybindings.recording")}</span>
                  ) : eff ? (
                    <button
                      type="button"
                      className="kb-key"
                      title={t("keybindings.editTitle")}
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
                      title={t("keybindings.addTitle")}
                      onClick={() => {
                        setError(null);
                        setRecordingId(cmd.id);
                      }}
                    >
                      {t("keybindings.unbound")}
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
                  {eff?.source === "user" && defaults.length > 0 && (
                    <span className="kb-default">
                      {t("keybindings.default", { keys: defaults.map((b) => displayCombo(b.key)).join(" / ") })}
                    </span>
                  )}
                  {conflictWith.length > 0 && (
                    <span
                      className="kb-conflict"
                      title={t("keybindings.conflictTitle", {
                        commands: conflictWith.map((item) => item.title).join(", "),
                      })}
                    >
                      <span>
                        {t("keybindings.conflictText", {
                          commands: conflictWith.map((item) => item.title).join(" / "),
                        })}
                      </span>
                      <button
                        type="button"
                        className="kb-replace"
                        title={t("keybindings.replaceTitle")}
                        onClick={() => replaceConflicts(conflictWith.map((item) => item.id))}
                      >
                        {t("keybindings.replace")}
                      </button>
                    </span>
                  )}
                </span>
                <span className={`kb-source ${eff?.source ?? "none"}`}>
                  {eff?.source === "user"
                    ? t("keybindings.sourceUser")
                    : eff?.source === "default"
                      ? t("keybindings.sourceDefault")
                      : "—"}
                </span>
                <span className="kb-actions">
                  {eff?.source === "user" && (
                    <button
                      type="button"
                      className="btn-ghost small"
                      title={t("keybindings.resetTitle")}
                      onClick={() => resetCommand(cmd.id)}
                    >
                      {t("common.reset")}
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-actions">
          <span className="muted kb-foot-hint">
            {t("keybindings.tip")}
          </span>
          <button type="button" className="btn-primary" onClick={onClose}>
            {t("common.done")}
          </button>
        </div>
      </div>
    </div>
  );
}
