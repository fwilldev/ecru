import { appReady } from "../core";
import { getState, subscribeStudio } from "../data/store";
import { inTauri } from "./window-controls";

/** Long enough that the splash never just flickers, short enough not to feel like a delay. */
const MIN_VISIBLE_MS = 700;
/**
 * The library or catalog can stay idle (core not up yet, first run, slow provider lists): the app
 * is usable anyway by then. The core shows the window after `SPLASH_MAX` (15 s) whatever happens.
 */
const MAX_VISIBLE_MS = 8000;

const settledState = (s: string) => s === "ready" || s === "error";

/** First view ready: the library's first page and the model catalog (else the Composer spins). */
export const settled = (s: { library: string; catalogState: string }) =>
  settledState(s.library) && settledState(s.catalogState);

/**
 * In the app the main window starts hidden behind the small startup window (tauri.conf.json
 * `splash`); once the first view is ready the core shows it and closes the startup window. The
 * in-page splash of index.html only serves the browser preview and goes right away in the app.
 */
export function hideSplashWhenReady() {
  const el = document.getElementById("splash");
  if (inTauri) el?.remove();
  // The splash paints with the document, so its time on screen counts from navigation start.
  const shownAt = performance.timeOrigin;
  let done = false;

  const reveal = () => {
    if (inTauri) {
      void appReady().catch(() => undefined);
      return;
    }
    if (!el) return;
    el.classList.add("is-leaving");
    el.setAttribute("aria-busy", "false");
    const remove = () => el.remove();
    el.addEventListener("transitionend", remove, { once: true });
    setTimeout(remove, 600);
  };

  const hide = () => {
    if (done) return;
    done = true;
    off();
    clearTimeout(cap);
    const wait = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt));
    // A little after that, so the studio is painted before the window shows. Hidden windows may
    // not run animation frames (WebView2), hence a timer.
    setTimeout(reveal, wait + 50);
  };

  const off = subscribeStudio(() => {
    if (settled(getState())) hide();
  });
  const cap = setTimeout(hide, MAX_VISIBLE_MS);
  setTimeout(() => {
    if (settled(getState())) hide();
  }, 0);
}
