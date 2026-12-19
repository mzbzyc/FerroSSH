import type { ConnectFormValues } from "./components/ConnectDialog";

export interface PendingHostKey {
  values: ConnectFormValues;
  host: string;
  port: number;
  fingerprint: string;
}

export type MenuKind = "split" | "snippets" | null;

export type ConnectResult = "ok" | "hostkey" | "error";

export interface Notification {
  id: number;
  time: number;
  kind: "info" | "ok" | "warn" | "error";
  text: string;
}

export interface PromptState {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmText?: string;
  onSubmit: (value: string) => void;
}
