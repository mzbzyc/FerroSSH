import { useEffect, useMemo, useRef, useState } from "react";
import { fuzzyScore } from "../fuzzy";
import type { HostSummary, SessionProfile } from "../types";
import { useI18n } from "../i18n";

interface Props {
  profiles: SessionProfile[];
  hosts: HostSummary[];
  /** 选中保存的会话：直接连接（密码缺失时自动回退弹窗） */
  onPickProfile: (profile: SessionProfile) => void;
  /** 选中 ~/.ssh/config 主机：打开连接弹窗并预填 */
  onPickHost: (host: HostSummary) => void;
  /** 直接输入 user@host[:port] 连接 */
  onConnectRaw: (input: string) => void;
  onClose: () => void;
}

type Item =
  | { kind: "profile"; key: string; title: string; detail: string; badge: string; profile: SessionProfile }
  | { kind: "host"; key: string; title: string; detail: string; badge: string; host: HostSummary }
  | { kind: "raw"; key: string; title: string; detail: string; badge: string; raw: string };

/** 快速打开（VS Code 风格）：模糊搜索会话 / ssh config 主机，或直接输入 user@host 连接 */
export function QuickOpen({
  profiles,
  hosts,
  onPickProfile,
  onPickHost,
  onConnectRaw,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const items = useMemo<Item[]>(() => {
    const q = query.trim();
    const list: { item: Item; score: number; order: number }[] = [];
    let order = 0;
    for (const profile of profiles) {
      const text = `${profile.name} ${profile.user}@${profile.host}:${profile.port} ${profile.group ?? ""}`;
      const score = q ? fuzzyScore(q, text) : 1;
      if (score < 0) continue;
      list.push({
        order: order++,
        score,
        item: {
          kind: "profile",
          key: `profile-${profile.id}`,
          title: profile.name,
          detail: `${profile.user}@${profile.host}:${profile.port}${profile.group ? ` · ${profile.group}` : ""}`,
          badge: t("quickopen.badgeProfile"),
          profile,
        },
      });
    }
    for (const host of hosts) {
      const text = `${host.alias} ${host.user ?? ""}@${host.hostname}:${host.port}`;
      const score = q ? fuzzyScore(q, text) : 1;
      if (score < 0) continue;
      list.push({
        order: order++,
        score,
        item: {
          kind: "host",
          key: `host-${host.alias}`,
          title: host.alias,
          detail: `${host.user ? `${host.user}@` : ""}${host.hostname}:${host.port}`,
          badge: "ssh config",
          host,
        },
      });
    }
    if (q && !/\s/.test(q) && /^[A-Za-z0-9_.@:\-\[\]]+$/.test(q)) {
      list.unshift({
        order: -1,
        score: 1_000_000,
        item: {
          kind: "raw",
          key: "raw",
          title: t("quickopen.connectTo", { query: q }),
          detail: t("quickopen.directDetail"),
          badge: t("quickopen.badgeDirect"),
          raw: q,
        },
      });
    }
    if (q) {
      list.sort((a, b) => b.score - a.score || a.order - b.order);
    } else {
      list.sort((a, b) => a.order - b.order);
    }
    return list.slice(0, 60).map((entry) => entry.item);
  }, [profiles, hosts, query, t]);

  useEffect(() => {
    setActive((prev) => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(".palette-item.active");
    el?.scrollIntoView({ block: "nearest" });
  }, [active, items]);

  const pick = (item: Item | undefined) => {
    if (!item) return;
    onClose();
    if (item.kind === "profile") onPickProfile(item.profile);
    else if (item.kind === "host") onPickHost(item.host);
    else onConnectRaw(item.raw);
  };

  return (
    <div className="modal-backdrop palette-backdrop" onClick={onClose}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder={t("quickopen.placeholder")}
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
              pick(items[active]);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {items.length === 0 && <div className="palette-empty">{t("quickopen.empty")}</div>}
          {items.map((item, index) => (
            <button
              key={item.key}
              type="button"
              className={`palette-item ${index === active ? "active" : ""}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(item)}
            >
              <span className="palette-cat">{item.badge}</span>
              <span className="palette-title">
                {item.title}
                <span className="palette-detail"> {item.detail}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="palette-hint">{t("quickopen.hint")}</div>
      </div>
    </div>
  );
}
