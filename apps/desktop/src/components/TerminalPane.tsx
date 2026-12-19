import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import * as api from "../api";
import { parseOsc7, resolveCdTarget } from "../cwd";
import { resolveTerminalFontFamily } from "../settings";
import { subscribeSession } from "../sessionBus";
import { IconArrowDown, IconArrowUp, IconClose } from "./Icon";
import { Menu } from "./Menu";
import { Modal } from "./Modal";
import { useI18n } from "../i18n";

const PASTE_SKIP_KEY = "ferrossh.pasteConfirmSkip";

function isPasteConfirmSkipped(): boolean {
  try {
    return window.localStorage.getItem(PASTE_SKIP_KEY) === "1";
  } catch {
    return false;
  }
}

interface Props {
  sessionId: string;
  /** 是否显示（当前标签或分屏的另一半） */
  visible: boolean;
  /** 是否是当前获得焦点的面板 */
  focused: boolean;
  /** 分屏时显示在面板顶部的标题 */
  title?: string;
  /** 广播输入的目标会话（不含自身）；为空表示不广播 */
  broadcastTargets: string[];
  /** 远端家目录（用于展开 `cd ~`），未知时省略 */
  homeDir?: string;
  /** 已知的远端当前目录（由 SFTP 家目录解析或外部恢复） */
  cwd?: string;
  /** 终端主题（由 App 按主题模式 / 自定义主题 / 终端配色计算） */
  terminalTheme: ITheme;
  /** 终端字体大小（px） */
  fontSize: number;
  /** 终端字体族（空串使用内置默认字体链） */
  fontFamily: string;
  /** 终端行高（1.0–1.8） */
  lineHeight: number;
  /** 字体缩放（+1 / -1）与重置 */
  onFontZoom: (delta: number) => void;
  onFontReset: () => void;
  /** Shell 就绪（startShell 成功）后回调，用于执行登录后任务 */
  onShellReady?: (sessionId: string) => void;
  /** 终端当前工作目录变化（`cd` 命令、OSC 7 或远端 shell 监视器） */
  onCwd?: (path: string) => void;
  onActivate: (sessionId: string) => void;
  onClosed: (sessionId: string, reason: string) => void;
  /** 连接断开后点击横幅「重新连接」（由 App 打开带原参数的连接弹窗并替换本标签） */
  onReconnect?: () => void;
  /** 分屏时的 flex-grow 比例（左侧 / 右侧按拖动分隔条的结果分配空间） */
  splitGrow?: number;
}

/**
 * 单个会话的终端面板。
 *
 * 生命周期：挂载 → 注册事件监听 → startShell（两阶段连接，避免漏掉首屏输出）
 * → 收发数据 → 卸载时释放 xterm 实例与监听器。
 * 标签页切换 / 分屏通过 CSS 隐藏实现，终端实例保持存活，滚动缓冲不丢失。
 *
 * 效率功能：
 * - Ctrl+Shift+F 打开终端内搜索（SearchAddon，Enter 下一个 / Shift+Enter 上一个 / Esc 关闭）；
 * - 广播模式下键盘输入会同时写入 `broadcastTargets` 中的会话。
 */
export function TerminalPane({
  sessionId,
  visible,
  focused,
  title,
  broadcastTargets,
  homeDir,
  cwd,
  terminalTheme,
  fontSize,
  fontFamily,
  lineHeight,
  onFontZoom,
  onFontReset,
  onShellReady,
  onCwd,
  onActivate,
  onClosed,
  onReconnect,
  splitGrow,
}: Props) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const broadcastRef = useRef(broadcastTargets);
  broadcastRef.current = broadcastTargets;
  const onCwdRef = useRef(onCwd);
  onCwdRef.current = onCwd;
  const onShellReadyRef = useRef(onShellReady);
  onShellReadyRef.current = onShellReady;
  const homeDirRef = useRef(homeDir);
  homeDirRef.current = homeDir;
  /** 最近一次确认的远端当前目录（cd 解析 / OSC 7 / 外部传入） */
  const cwdRef = useRef<string | null>(cwd ?? null);
  if (cwd && cwd !== cwdRef.current) cwdRef.current = cwd;

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** 连接断开原因；非 null 时在面板顶部显示断线横幅与「重新连接」 */
  const [closedReason, setClosedReason] = useState<string | null>(null);
  /** 待确认的多行粘贴内容（U21：防止误粘贴直接执行危险命令） */
  const [pendingPaste, setPendingPaste] = useState<string | null>(null);
  const [pasteSkip, setPasteSkip] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      lineHeight,
      scrollback: 8000,
      fontFamily: resolveTerminalFontFamily(fontFamily),
      theme: terminalTheme,
    });

    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.loadAddon(search);
    term.open(container);

    // WebGL 渲染能显著改善大输出性能；不可用时退回默认渲染
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      term.loadAddon(webgl);
    } catch {
      /* ignore */
    }

    // Ctrl+Shift+F 打开终端内搜索（不把按键发给远端）
    term.attachCustomKeyEventHandler((event) => {
      if (
        event.type === "keydown" &&
        event.ctrlKey &&
        event.shiftKey &&
        (event.key === "F" || event.key === "f")
      ) {
        setSearchOpen(true);
        return false;
      }
      return true;
    });

    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    // 跟踪用户键入的命令行，识别 `cd` 以更新当前目录（供右侧 SFTP 跟随）
    let typedLine = "";
    const trackTyped = (data: string) => {
      for (const ch of data) {
        if (ch === "\r" || ch === "\n") {
          const target = resolveCdTarget(
            typedLine,
            cwdRef.current,
            homeDirRef.current ?? null,
          );
          typedLine = "";
          if (target && target !== cwdRef.current) {
            cwdRef.current = target;
            onCwdRef.current?.(target);
          }
        } else if (ch === "\x7f" || ch === "\b") {
          typedLine = typedLine.slice(0, -1);
        } else if (ch === "\x15" || ch === "\x03") {
          // Ctrl+U / Ctrl+C 清空当前行
          typedLine = "";
        } else if (ch === "\x1b") {
          // 方向键 / 功能键等转义序列无法还原编辑结果，放弃当前行的 cd 识别
          typedLine = "";
        } else if (ch >= " ") {
          typedLine += ch;
        }
      }
    };

    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    void (async () => {
      // 全应用共用一份 Tauri 事件监听，这里只按 sessionId 订阅本会话的事件
      const unsub = await subscribeSession(sessionId, {
        data: (ev) => {
          term.write(api.base64ToBytes(ev.dataBase64));
        },
        closed: (ev) => {
          term.write(
            `\r\n\x1b[33m[${t("terminal.closedTag")}${ev.reason ? ": " + ev.reason : ""}]\x1b[0m\r\n`,
          );
          setClosedReason(ev.reason || "");
          onClosedRef.current(sessionId, ev.reason);
        },
        // 远端 shell 目录监视器（Linux /proc、macOS lsof）：真实 cwd，覆盖 pushd / Tab 补全等
        cwd: (ev) => {
          if (!ev.path) return;
          if (cwdRef.current === ev.path) return;
          cwdRef.current = ev.path;
          onCwdRef.current?.(ev.path);
        },
      });
      if (disposed) {
        unsub();
        return;
      }
      unsubscribe = unsub;

      await api.startShell(sessionId, term.cols, term.rows);
      if (!disposed) {
        onShellReadyRef.current?.(sessionId);
        term.focus();
      }
    })().catch((err) => {
      term.write(`\r\n\x1b[31m[${t("terminal.shellFailedTag")}] ${String(err)}\x1b[0m\r\n`);
    });

    const dataSub = term.onData((data) => {
      trackTyped(data);
      void api.writeSession(sessionId, data).catch(() => {});
      for (const target of broadcastRef.current) {
        void api.writeSession(target, data).catch(() => {});
      }
    });
    // OSC 7（file://host/path）：支持 shell 主动上报当前目录（zsh / 配置了 shell integration 的 bash 等）
    const osc7Sub = term.parser.registerOscHandler(7, (data) => {
      const path = parseOsc7(data);
      if (path) {
        cwdRef.current = path;
        onCwdRef.current?.(path);
      }
      return true;
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      void api.resizeSession(sessionId, cols, rows).catch(() => {});
    });
    const selSub = term.onSelectionChange(() => {
      setHasSelection(term.hasSelection());
    });

    // 容器尺寸变化（窗口缩放、侧栏显隐、分屏切换）时重新适配
    const observer = new ResizeObserver(() => {
      if (container.offsetParent !== null) {
        try {
          fit.fit();
        } catch {
          /* ignore */
        }
      }
    });
    observer.observe(container);

    return () => {
      disposed = true;
      observer.disconnect();
      dataSub.dispose();
      osc7Sub.dispose();
      resizeSub.dispose();
      selSub.dispose();
      unsubscribe?.();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
    };
  }, [sessionId]);

  // 主题 / 终端配色切换时更新 xterm 主题（不重建终端）
  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = terminalTheme;
  }, [terminalTheme]);

  // 字体大小变化时更新并重新适配行列
  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    try {
      fitRef.current?.fit();
    } catch {
      /* ignore */
    }
  }, [fontSize]);

  // 字体族 / 行高变化时更新并重新适配行列（设置中即时生效）
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const resolved = resolveTerminalFontFamily(fontFamily);
    const changed = term.options.fontFamily !== resolved || term.options.lineHeight !== lineHeight;
    if (!changed) return;
    term.options.fontFamily = resolved;
    term.options.lineHeight = lineHeight;
    try {
      fitRef.current?.fit();
    } catch {
      /* ignore */
    }
  }, [fontFamily, lineHeight]);

  // 写入剪贴板文本：多行内容先弹出确认（可在弹窗中勾选「不再提示」）
  const pasteText = useCallback((text: string) => {
    if (!text) return;
    if (/[\r\n]/.test(text) && !isPasteConfirmSkipped()) {
      setPasteSkip(false);
      setPendingPaste(text);
      return;
    }
    termRef.current?.paste(text);
  }, []);

  // 全局快捷键 / 命令面板触发的复制、粘贴、查找（只作用于当前聚焦的终端）
  useEffect(() => {
    const copySelection = async () => {
      const term = termRef.current;
      if (!term) return;
      const selection = term.getSelection();
      if (!selection) return;
      try {
        await navigator.clipboard.writeText(selection);
      } catch {
        /* ignore */
      }
    };
    const pasteClipboard = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) pasteText(text);
      } catch {
        /* ignore */
      }
    };
    const onCopy = () => {
      if (focusedRef.current) void copySelection();
    };
    const onPaste = () => {
      if (focusedRef.current) void pasteClipboard();
    };
    const onFind = () => {
      if (focusedRef.current) setSearchOpen(true);
    };
    window.addEventListener("ferrossh-term-copy", onCopy);
    window.addEventListener("ferrossh-term-paste", onPaste);
    window.addEventListener("ferrossh-term-find", onFind);
    return () => {
      window.removeEventListener("ferrossh-term-copy", onCopy);
      window.removeEventListener("ferrossh-term-paste", onPaste);
      window.removeEventListener("ferrossh-term-find", onFind);
    };
  }, []);

  // 右键菜单打开时，点击别处 / 窗口失焦即关闭
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  // 切回当前标签 / 分屏点击聚焦时重新 fit 并聚焦
  useEffect(() => {
    if (!focused || !visible) return;
    const id = window.requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        /* ignore */
      }
      // 标签正在重命名时不要把焦点抢回终端，否则重命名输入框会立刻失焦提交
      if (document.querySelector(".tab-rename")) return;
      termRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [focused, visible]);

  // 快捷片段等外部操作发送命令后，把焦点交还给当前面板
  useEffect(() => {
    const handler = () => {
      if (focusedRef.current) termRef.current?.focus();
    };
    window.addEventListener("ferrossh-focus-terminal", handler);
    return () => window.removeEventListener("ferrossh-focus-terminal", handler);
  }, []);

  // 搜索框打开时自动聚焦并全选
  useEffect(() => {
    if (!searchOpen) return;
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [searchOpen]);

  const find = useCallback(
    (term: string, backward: boolean, caseFlag: boolean, incremental: boolean) => {
      const addon = searchRef.current;
      if (!addon) return;
      if (!term) {
        addon.clearDecorations();
        return;
      }
      if (backward) {
        addon.findPrevious(term, { caseSensitive: caseFlag, incremental });
      } else {
        addon.findNext(term, { caseSensitive: caseFlag, incremental });
      }
    },
    [],
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    searchRef.current?.clearDecorations();
    termRef.current?.focus();
  }, []);

  const copySelection = () => {
    const term = termRef.current;
    const selection = term?.getSelection();
    if (!selection) return;
    void navigator.clipboard.writeText(selection).catch(() => {});
  };

  const pasteClipboard = () => {
    void navigator.clipboard
      .readText()
      .then((text) => {
        if (text) pasteText(text);
      })
      .catch(() => {});
  };

  const confirmPaste = () => {
    const text = pendingPaste;
    setPendingPaste(null);
    if (pasteSkip) {
      try {
        window.localStorage.setItem(PASTE_SKIP_KEY, "1");
      } catch {
        /* ignore */
      }
    }
    if (text) {
      termRef.current?.paste(text);
      termRef.current?.focus();
    }
  };

  return (
    <div
      className={`terminal-pane ${visible ? "active" : "hidden"} ${focused ? "focused" : ""}`}
      style={splitGrow !== undefined ? { flexGrow: splitGrow } : undefined}
      onMouseDown={() => onActivateRef.current(sessionId)}
      onContextMenu={(event) => {
        event.preventDefault();
        const x = Number.isFinite(event.clientX) ? event.clientX : 120;
        const y = Number.isFinite(event.clientY) ? event.clientY : 120;
        setMenu({
          x: Math.max(4, Math.min(x, window.innerWidth - 190)),
          y: Math.max(4, Math.min(y, window.innerHeight - 280)),
        });
      }}
    >
      {title && <div className="pane-header">{title}</div>}
      <div className="terminal-host" ref={containerRef} />

      {closedReason !== null && (
        <div
          className="term-disconnected"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="term-disconnected-text" title={closedReason || undefined}>
            {t("terminal.closedBanner", { reason: closedReason ? `: ${closedReason}` : "" })}
          </span>
          <button
            type="button"
            className="btn-primary small"
            onClick={() => onReconnectRef.current?.()}
          >
            {t("terminal.reconnect")}
          </button>
        </div>
      )}

      {searchOpen && (
        <div className="term-search" onMouseDown={(e) => e.stopPropagation()}>
          <input
            ref={inputRef}
            className="term-search-input"
            placeholder={t("terminal.searchPlaceholder")}
            value={query}
            onChange={(e) => {
              const value = e.target.value;
              setQuery(value);
              find(value, false, caseSensitive, true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                find(query, e.shiftKey, caseSensitive, false);
              } else if (e.key === "Escape") {
                e.preventDefault();
                closeSearch();
              }
            }}
          />
          <button
            className={`term-search-btn ${caseSensitive ? "active" : ""}`}
            title={t("terminal.caseSensitive")}
            onClick={() => {
              const next = !caseSensitive;
              setCaseSensitive(next);
              find(query, false, next, false);
            }}
          >
            Aa
          </button>
          <button
            className="term-search-btn"
            title={t("terminal.prevMatch")}
            onClick={() => find(query, true, caseSensitive, false)}
          >
            <IconArrowUp size={12} />
          </button>
          <button
            className="term-search-btn"
            title={t("terminal.nextMatch")}
            onClick={() => find(query, false, caseSensitive, false)}
          >
            <IconArrowDown size={12} />
          </button>
          <button className="term-search-btn" title={t("terminal.closeEsc")} onClick={closeSearch}>
            <IconClose size={12} />
          </button>
        </div>
      )}

      {menu && (
        <Menu
          className="term-menu"
          label={t("terminal.menuLabel")}
          style={{ left: menu.x, top: menu.y }}
          onClose={() => setMenu(null)}
        >
          <button
            type="button"
            className="sftp-menu-item"
            disabled={!hasSelection}
            onClick={() => {
              copySelection();
              setMenu(null);
              termRef.current?.focus();
            }}
          >
            {t("terminal.copy")}<span className="menu-key">Ctrl+Shift+C</span>
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              pasteClipboard();
              setMenu(null);
              termRef.current?.focus();
            }}
          >
            {t("terminal.paste")}<span className="menu-key">Ctrl+Shift+V</span>
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              termRef.current?.selectAll();
              setMenu(null);
              termRef.current?.focus();
            }}
          >
            {t("terminal.selectAll")}
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              setMenu(null);
              setSearchOpen(true);
            }}
          >
            {t("terminal.find")}<span className="menu-key">Ctrl+Shift+F</span>
          </button>
          <div className="sftp-menu-sep" />
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              termRef.current?.clear();
              setMenu(null);
              termRef.current?.focus();
            }}
          >
            {t("terminal.clear")}
          </button>
          <div className="sftp-menu-sep" />
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onFontZoom(1);
              setMenu(null);
            }}
          >
            {t("terminal.fontIncrease")}<span className="menu-key">Ctrl+=</span>
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onFontZoom(-1);
              setMenu(null);
            }}
          >
            {t("terminal.fontDecrease")}<span className="menu-key">Ctrl+-</span>
          </button>
          <button
            type="button"
            className="sftp-menu-item"
            onClick={() => {
              onFontReset();
              setMenu(null);
            }}
          >
            {t("terminal.fontReset")}<span className="menu-key">Ctrl+0</span>
          </button>
        </Menu>
      )}

      {pendingPaste !== null && (() => {
        const lines = pendingPaste.split(/\r?\n/);
        const preview = lines
          .slice(0, 8)
          .map((line) => (line.length > 120 ? `${line.slice(0, 120)}…` : line))
          .join("\n");
        return (
          <Modal className="paste-modal" onClose={() => setPendingPaste(null)}>
            <h2>{t("terminal.pasteConfirmTitle")}</h2>
            <p className="modal-text">
              {t("terminal.pasteConfirmBody", { lines: lines.length })}
            </p>
            <pre className="paste-preview">{preview}</pre>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={pasteSkip}
                onChange={(event) => setPasteSkip(event.target.checked)}
              />
              <span>{t("terminal.pasteNoAsk")}</span>
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-ghost"
                autoFocus
                onClick={() => setPendingPaste(null)}
              >
                {t("common.cancel")}
              </button>
              <button type="button" className="btn-primary" onClick={confirmPaste}>
                {t("terminal.pasteAction")}
              </button>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}
