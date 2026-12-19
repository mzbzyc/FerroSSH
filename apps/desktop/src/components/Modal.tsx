import { useEffect, useRef, type FormEvent, type ReactNode } from "react";

interface ModalProps {
  /** 关闭 / 取消（Esc、点击遮罩） */
  onClose: () => void;
  /** 追加到 `.modal` 上的类名（如 "wide" / "settings-modal"） */
  className?: string;
  /** 有副作用的进行中状态：禁用 Esc 与点击遮罩关闭 */
  busy?: boolean;
  /** 传入时用 <form> 包裹内容（回车提交） */
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 统一弹窗外壳：遮罩 + 卡片 + 无障碍与焦点管理。
 *
 * - Esc 关闭（`busy` 时禁用）；点击遮罩关闭（`busy` 时禁用）；
 * - 打开时若没有元素自带 autoFocus，则聚焦第一个可聚焦元素；
 * - Tab / Shift+Tab 在弹窗内循环（焦点圈闭）；关闭后把焦点还给触发元素；
 * - `role="dialog"` + `aria-modal="true"`。
 */
export function Modal({ onClose, className, busy = false, onSubmit, children }: ModalProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;

    // 初始焦点：保留 autoFocus 的结果，否则聚焦第一个可聚焦元素
    const card = cardRef.current;
    if (card && !card.contains(document.activeElement)) {
      const first = card.querySelector<HTMLElement>(FOCUSABLE);
      first?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (busyRef.current) return;
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const box = cardRef.current;
      if (!box) return;
      const focusable = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!box.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (previous && typeof previous.focus === "function") previous.focus();
    };
  }, []);

  const cardClass = className ? `modal ${className}` : "modal";
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busyRef.current) onCloseRef.current();
      }}
    >
      {onSubmit ? (
        <form
          ref={(el) => {
            cardRef.current = el;
          }}
          className={cardClass}
          role="dialog"
          aria-modal="true"
          onClick={stop}
          onSubmit={onSubmit}
        >
          {children}
        </form>
      ) : (
        <div
          ref={(el) => {
            cardRef.current = el;
          }}
          className={cardClass}
          role="dialog"
          aria-modal="true"
          onClick={stop}
        >
          {children}
        </div>
      )}
    </div>
  );
}
