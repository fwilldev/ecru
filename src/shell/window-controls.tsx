import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Minus, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { platform } from "../shortcuts/registry";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const win = () => (inTauri ? getCurrentWindow() : null);

/**
 * Windows/Linux draw their own controls on the right (decorations are off there).
 * macOS keeps the native traffic lights via the overlay title bar; we only reserve room for them.
 */
export function WindowControls() {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const w = win();
    if (!w || platform === "macos") return;
    const sync = () => void w.isMaximized().then(setMaximized);
    sync();
    const unlisten = w.onResized(sync);
    return () => void unlisten.then((u) => u());
  }, []);

  if (platform === "macos") return null;
  return (
    <div className="winctl">
      <button
        type="button"
        aria-label={t("window.minimize")}
        onClick={() => void win()?.minimize()}
      >
        <Minus aria-hidden />
      </button>
      <button
        type="button"
        aria-label={t(maximized ? "window.restore" : "window.maximize")}
        onClick={() => void win()?.toggleMaximize()}
      >
        {maximized ? <Copy aria-hidden /> : <Square aria-hidden />}
      </button>
      <button
        type="button"
        className="winctl-close"
        aria-label={t("window.close")}
        onClick={() => void win()?.close()}
      >
        <X aria-hidden />
      </button>
    </div>
  );
}
