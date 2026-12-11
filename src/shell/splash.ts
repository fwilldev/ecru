import { getState, subscribeStudio } from "../data/store";

/** Long enough that the splash never just flickers, short enough not to feel like a delay. */
const MIN_VISIBLE_MS = 700;
/** The library can stay idle (core not up yet, first run): the app is usable anyway by then. */
const MAX_VISIBLE_MS = 6000;

const settled = () => {
  const lib = getState().library;
  return lib === "ready" || lib === "error";
};

/** Fades out the splash from index.html once the first library page has loaded. */
export function hideSplashWhenReady() {
  const el = document.getElementById("splash");
  if (!el) return;
  // The splash paints with the document, so its time on screen counts from navigation start.
  const shownAt = performance.timeOrigin;
  let done = false;

  const hide = () => {
    if (done) return;
    done = true;
    off();
    clearTimeout(cap);
    const wait = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt));
    setTimeout(() => {
      el.classList.add("is-leaving");
      el.setAttribute("aria-busy", "false");
      const remove = () => el.remove();
      el.addEventListener("transitionend", remove, { once: true });
      setTimeout(remove, 600);
    }, wait);
  };

  const off = subscribeStudio(() => {
    if (settled()) hide();
  });
  const cap = setTimeout(hide, MAX_VISIBLE_MS);
  // Two frames after the first render, so the studio is painted underneath before the fade starts.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (settled()) hide();
    }),
  );
}
