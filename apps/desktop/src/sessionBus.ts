import { listen } from "@tauri-apps/api/event";
import type { ClosedEvent, CwdEvent, DataEvent } from "./types";

type DataHandler = (ev: DataEvent) => void;
type ClosedHandler = (ev: ClosedEvent) => void;
type CwdHandler = (ev: CwdEvent) => void;

export interface SessionHandlers {
  data?: DataHandler;
  closed?: ClosedHandler;
  cwd?: CwdHandler;
}

/**
 * 会话事件总线：全应用只注册一份 Tauri 监听（ssh://data / ssh://closed / ssh://cwd），
 * 收到事件后按 sessionId 分发给对应会话的回调。
 *
 * 这样开 N 个标签时，每条输出事件只会被投递、解码一次，
 * 而不是每个终端面板各注册一份监听、各过滤一遍。
 */
const handlers = new Map<string, SessionHandlers>();
let startPromise: Promise<void> | null = null;

function ensureStarted(): Promise<void> {
  if (!startPromise) {
    startPromise = Promise.all([
      listen<DataEvent>("ssh://data", (ev) => {
        handlers.get(ev.payload.sessionId)?.data?.(ev.payload);
      }),
      listen<ClosedEvent>("ssh://closed", (ev) => {
        handlers.get(ev.payload.sessionId)?.closed?.(ev.payload);
      }),
      listen<CwdEvent>("ssh://cwd", (ev) => {
        handlers.get(ev.payload.sessionId)?.cwd?.(ev.payload);
      }),
    ])
      .then(() => undefined)
      .catch((err) => {
        // 注册失败时清空，允许下次订阅重试
        startPromise = null;
        throw err;
      });
  }
  return startPromise;
}

/** 订阅某个会话的事件；返回注销函数（同一 sessionId 重复订阅会覆盖旧回调） */
export async function subscribeSession(
  sessionId: string,
  sessionHandlers: SessionHandlers,
): Promise<() => void> {
  await ensureStarted();
  handlers.set(sessionId, sessionHandlers);
  return () => {
    if (handlers.get(sessionId) === sessionHandlers) {
      handlers.delete(sessionId);
    }
  };
}
