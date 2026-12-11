import { Component, type ErrorInfo, type ReactNode } from "react";
import i18n from "i18next";
import { invoke } from "@tauri-apps/api/core";
import { aboutIssues, appInfo } from "../core";
import { inTauri } from "./window-controls";

/** Sends a frontend error to app.log (no-op outside the app; never throws). */
export function reportError(kind: string, error: unknown, extra = "") {
  const e = error instanceof Error ? error : new Error(String(error));
  const stack = `${e.stack ?? ""}${extra ? `\n${extra}` : ""}`;
  if (inTauri)
    void invoke("frontend_error", { kind, message: e.message, stack }).catch(() => undefined);
}

/** Uncaught exceptions and rejections are logged; only render errors replace the window. */
export function installErrorLogging() {
  window.addEventListener("error", (ev) => reportError("error", ev.error ?? ev.message));
  window.addEventListener("unhandledrejection", (ev) => reportError("rejection", ev.reason));
}

interface State {
  error: Error | null;
  stack: string;
  version: string;
  copied: boolean;
}

/** Last line of defence: a render error shows its details (to copy into an issue) instead of an empty window. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, stack: "", version: "", copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const stack = `${error.stack ?? ""}\n${info.componentStack ?? ""}`.trim();
    this.setState({ stack });
    reportError("render", error, info.componentStack ?? "");
    if (inTauri)
      appInfo().then(
        (a) => this.setState({ version: `${a.version} (${a.commit}, ${a.channel})` }),
        () => undefined,
      );
  }

  details() {
    const { error, stack, version } = this.state;
    return [
      `Ecru ${version || "(version unknown)"}`,
      navigator.userAgent,
      "",
      `Error: ${error?.message ?? ""}`,
      "",
      stack,
    ].join("\n");
  }

  copy = () => {
    void navigator.clipboard.writeText(this.details()).then(
      () => this.setState({ copied: true }),
      () => undefined,
    );
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash-screen" role="alert">
        <h1>{i18n.t("crash.title")}</h1>
        <p className="crash-hint">{i18n.t("crash.hint")}</p>
        <div className="crash-actions">
          <button type="button" onClick={this.copy}>
            {copied ? i18n.t("crash.copied") : i18n.t("crash.copy")}
          </button>
          {inTauri && (
            <button type="button" onClick={() => void aboutIssues().catch(() => undefined)}>
              {i18n.t("crash.report")}
            </button>
          )}
          <button type="button" onClick={() => window.location.reload()}>
            {i18n.t("crash.reload")}
          </button>
        </div>
        <pre>{this.details()}</pre>
      </div>
    );
  }
}
