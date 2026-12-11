import { useLayoutEffect, useState } from "react";

/** Matches the `.stagger` CSS rules: later items appear without delay. */
export const STAGGER_MAX = 8;

/**
 * Items created this recently count as just submitted and may animate in once. Router timestamps are
 * whole seconds and a submit round trip can take a moment, so this leaves room for both.
 */
export const FRESH_MS = 4000;

/**
 * True when the item was created moments ago. Evaluated once per mount, so rows that are
 * recycled while scrolling or panning (older than FRESH_MS) never animate.
 */
export function useFresh(createdAt: number): boolean {
  const [fresh] = useState(() => Date.now() - createdAt < FRESH_MS);
  return fresh;
}

const finishedAt = new Map<string, number>();

/** Live jobs finish as new library assets with new ids; mark them so their cards still highlight. */
export function markFinished(ids: string[]) {
  const now = Date.now();
  for (const id of ids) finishedAt.set(id, now);
}

/**
 * The status a job just settled into after "running" (while mounted, or via `markFinished`), until
 * `clear` is called on animation end. Null for items that mount already settled.
 */
export function useSettled<S extends string>(id: string, status: S): [S | null, () => void] {
  const [prev, setPrev] = useState(status);
  const [settled, setSettled] = useState<S | null>(() =>
    Date.now() - (finishedAt.get(id) ?? -Infinity) < FRESH_MS ? status : null,
  );
  if (prev !== status) {
    setPrev(status);
    setSettled(prev === "running" ? status : null);
  }
  return [settled, () => setSettled(null)];
}

/**
 * Slides the `.ind` pseudo element of the element given the returned callback ref onto its active direct child
 * (`active` is a selector such as `[data-state="on"]`). `line` draws a 1 px underline along the
 * item's bottom edge, otherwise the indicator covers the item. Only CSS variables change; the
 * transform transition in components.css does the motion.
 */
export function useIndicator<T extends HTMLElement>(active: string, line = false) {
  // A callback ref, so an element that mounts after the first render is still picked up.
  const [el, setEl] = useState<T | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    const place = () => {
      const a = el.querySelector<HTMLElement>(`:scope > ${active}`);
      el.style.setProperty("--ind-o", a ? "1" : "0");
      if (!a) return;
      el.style.setProperty("--ind-x", `${a.offsetLeft}px`);
      el.style.setProperty("--ind-y", `${line ? a.offsetTop + a.offsetHeight - 1 : a.offsetTop}px`);
      el.style.setProperty("--ind-w", String(a.offsetWidth));
      el.style.setProperty("--ind-h", String(line ? 1 : a.offsetHeight));
    };
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    const watch = () => {
      ro?.disconnect();
      ro?.observe(el);
      for (const c of el.children) ro?.observe(c);
    };
    const mo = new MutationObserver(() => {
      watch();
      place();
    });
    mo.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "aria-current", "aria-pressed"],
    });
    watch();
    place();
    // The first placement must not glide in from the corner.
    const raf = requestAnimationFrame(() => el.setAttribute("data-ind", "ready"));
    return () => {
      cancelAnimationFrame(raf);
      mo.disconnect();
      ro?.disconnect();
    };
  }, [el, active, line]);
  return setEl;
}

/** A duration token such as `--dur-slow` in ms, as resolved on `el`; 0 under reduced motion. */
export const tokenMs = (el: Element, token: string) =>
  parseFloat(getComputedStyle(el).getPropertyValue(token)) || 0;
