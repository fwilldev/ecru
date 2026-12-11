import { isEditable } from "../shortcuts/registry";

/**
 * Ecru shows no WebView chrome: no native context menu outside text fields (Radix menus open from
 * their own handler before this runs) and no reload or back navigation except the top bar's Reload
 * button. Local `pnpm tauri dev` keeps reload keys for debugging; release and dev-channel builds do not.
 */
export function installNativeGuards(allowReloadKeys: boolean) {
  window.addEventListener("contextmenu", (e) => {
    // Selected text keeps the native menu (Copy, Look Up, …), e.g. in chat answers.
    const selected = !!window.getSelection()?.toString().trim();
    if (!isEditable(e.target) && !selected) e.preventDefault();
  });

  window.addEventListener(
    "keydown",
    (e) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const reload = e.key === "F5" || (mod && key === "r");
      const back =
        e.key === "BrowserBack" ||
        e.key === "BrowserForward" ||
        (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !isEditable(e.target)) ||
        (e.metaKey && (e.key === "[" || e.key === "]"));
      if (back || (reload && !allowReloadKeys)) e.preventDefault();
    },
    true,
  );

  // Mouse back/forward buttons (3, 4) navigate in WebView2 and WebKitGTK.
  const side = (e: MouseEvent) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  };
  window.addEventListener("mousedown", side, true);
  window.addEventListener("mouseup", side, true);
  window.addEventListener("auxclick", side, true);
}
