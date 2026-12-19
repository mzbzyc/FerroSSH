import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "./Modal";
import { useI18n } from "../i18n";

interface Props {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

/** 通用单行输入弹窗（保存工作区命名等） */
export function PromptDialog({
  title,
  label,
  initial = "",
  placeholder,
  confirmText,
  onSubmit,
  onClose,
}: Props) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  return (
    <Modal onClose={onClose} className="prompt-modal" onSubmit={submit}>
        <h2>{title}</h2>
        {label && <label className="prompt-label">{label}</label>}
        <input
          ref={inputRef}
          className="prompt-input"
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn-primary" disabled={!value.trim()}>
            {confirmText ?? t("common.confirm")}
          </button>
        </div>
    </Modal>
  );
}
