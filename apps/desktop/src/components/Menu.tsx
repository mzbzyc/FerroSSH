import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

/** 菜单项选择器：兼容工具栏菜单、右键菜单、SFTP / 终端菜单与片段按钮 */
const ITEM_SELECTOR = ".menu-item, .sftp-menu-item, .snippet-send, .snippet-del";

interface Props {
  className?: string;
  style?: CSSProperties;
  /** 无障碍名称（role="menu" 的 aria-label） */
  label?: string;
  /** Esc / Tab 关闭时回调（通常把对应菜单 state 置空） */
  onClose?: () => void;
  /** 菜单内含输入框（如快捷片段表单）时允许 Tab 在菜单内移动，不自动关闭 */
  closeOnTab?: boolean;
  /** 打开时是否自动聚焦第一项 */
  autoFocus?: boolean;
  children: ReactNode;
}

/**
 * 统一菜单容器（U13）。
 *
 * - 打开时自动聚焦第一项，关闭后把焦点归还给触发元素；
 * - 上下方向键循环移动、Home / End 跳到首尾，Enter / 空格由按钮原生触发；
 * - Esc 关闭（焦点不在菜单内时也能关闭），Tab 默认关闭（可用 closeOnTab 关闭该行为）；
 * - 点击菜单内部不冒泡，避免触发外层的「点击别处关闭」。
 */
export function Menu({
  className = "",
  style,
  label,
  onClose,
  closeOnTab = true,
  autoFocus = true,
  children,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const previous = document.activeElement as HTMLElement | null;
    const items = () =>
      Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(
        (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true",
      );

    // 给菜单项补齐 menuitem 语义，读屏可识别为菜单项
    for (const el of items()) {
      if (!el.hasAttribute("role")) el.setAttribute("role", "menuitem");
    }
    if (autoFocus) items()[0]?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      // 片段表单里的输入框：保留方向键 / Tab 原生行为
      if (target && typeof target.closest === "function" && target.closest("input, textarea, select")) {
        return;
      }
      if (event.key === "Tab") {
        if (closeOnTab) onCloseRef.current?.();
        return;
      }
      const list = items();
      if (!list.length) return;
      const current = document.activeElement as HTMLElement | null;
      const index = current ? list.indexOf(current) : -1;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        list[(index + 1 + list.length) % list.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        list[(index - 1 + list.length) % list.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        list[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        list[list.length - 1]?.focus();
      }
    };

    // 焦点不在菜单内（例如菜单为空、焦点仍在工具栏按钮上）时，Esc 也能关闭
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current?.();
      }
    };

    root.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onWindowKey);
    return () => {
      root.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onWindowKey);
      // 关闭后把焦点归还触发元素（若焦点仍在菜单内或已落到 body）
      if (
        previous &&
        document.contains(previous) &&
        (document.activeElement === document.body || root.contains(document.activeElement))
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [autoFocus, closeOnTab]);

  return (
    <div
      ref={rootRef}
      className={className}
      style={style}
      role="menu"
      aria-label={label}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}
