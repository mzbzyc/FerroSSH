import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../i18n";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * 渲染错误边界：任一子组件渲染抛错时显示可恢复提示，而不是整窗白屏。
 *
 * 只捕获渲染 / 生命周期错误；事件处理与异步错误仍由各处的 try/catch + 通知处理。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("界面渲染出错", error, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error-fallback" role="alert">
        <h2>{t("error.title")}</h2>
        <p className="error-fallback-msg">
          {this.state.error.message || String(this.state.error)}
        </p>
        <p className="muted">
          {t("error.desc")}
        </p>
        <button type="button" className="btn-primary" onClick={this.reset}>
          {t("common.retry")}
        </button>
      </div>
    );
  }
}
