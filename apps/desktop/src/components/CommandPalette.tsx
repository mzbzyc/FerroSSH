import { useEffect, useMemo, useRef, useState } from "react";
import { fuzzyScore } from "../fuzzy";
import { useI18n } from "../i18n";

export interface PaletteCommand {
  id: string;
  title: string;
  category: string;
  /** 展示用的快捷键文本（如 Ctrl+Shift+P） */
  key?: string;
  enabled?: boolean;
  run: () => void;
}

interface Props {
  commands: PaletteCommand[];
  /** 最近执行过的命令 id（按最近使用排序） */
  recent: string[];
  onRun: (id: string) => void;
  onClose: () => void;
}

/** 命令面板（VS Code 风格）：Ctrl+Shift+P / F1 打开，模糊搜索并执行命令 */
export function CommandPalette({ commands, recent, onRun, onClose }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const items = useMemo(() => {
    const q = query.trim();
    const scored = commands
      .map((cmd, index) => ({
        cmd,
        index,
        score: q ? fuzzyScore(q, `${cmd.category}: ${cmd.title} ${cmd.id}`) : 1,
      }))
      .filter((item) => item.score >= 0);
    if (q) {
      scored.sort((a, b) => b.score - a.score || a.index - b.index);
    } else {
      const rank = new Map(recent.map((id, index) => [id, index]));
      scored.sort((a, b) => {
        const ra = rank.get(a.cmd.id);
        const rb = rank.get(b.cmd.id);
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return -1;
        if (rb !== undefined) return 1;
        return a.index - b.index;
      });
    }
    return scored.map((item) => item.cmd);
  }, [commands, query, recent]);

  useEffect(() => {
    setActive((prev) => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(".palette-item.active");
    el?.scrollIntoView({ block: "nearest" });
  }, [active, items]);

  const runItem = (cmd: PaletteCommand | undefined) => {
    if (!cmd || cmd.enabled === false) return;
    onRun(cmd.id);
    onClose();
  };

  return (
    <div className="modal-backdrop palette-backdrop" onClick={onClose}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder={t("palette.placeholder")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((prev) => (items.length ? (prev + 1) % items.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((prev) => (items.length ? (prev - 1 + items.length) % items.length : 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runItem(items[active]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {items.length === 0 && <div className="palette-empty">{t("palette.empty")}</div>}
          {items.map((cmd, index) => (
            <button
              key={cmd.id}
              type="button"
              className={`palette-item ${index === active ? "active" : ""} ${
                cmd.enabled === false ? "disabled" : ""
              }`}
              disabled={cmd.enabled === false}
              onMouseEnter={() => setActive(index)}
              onClick={() => runItem(cmd)}
            >
              <span className="palette-cat">{cmd.category}</span>
              <span className="palette-title">{cmd.title}</span>
              {cmd.key && <span className="palette-key">{cmd.key}</span>}
            </button>
          ))}
        </div>
        <div className="palette-hint">{t("palette.hint")}</div>
      </div>
    </div>
  );
}
