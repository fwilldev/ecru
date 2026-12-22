import { useSyncExternalStore } from "react";

export const TABS = [
  "studio",
  "chat",
  "editor",
  "library",
  "tools",
  "references",
  "templates",
  "loras",
  "models",
] as const;
export type Tab = (typeof TABS)[number];
export type Route = Tab | "settings" | "activity" | "dev/components";

const ROUTES: readonly string[] = [
  ...TABS,
  "settings",
  "activity",
  // The component overview only exists in dev builds.
  ...(import.meta.env.DEV ? ["dev/components"] : []),
];

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "").split("#")[0] ?? "";
  if (path.startsWith("settings/")) return "settings";
  return (ROUTES.includes(path) ? path : "studio") as Route;
}

/** `#/settings/<category>#<setting id>`: the category and the setting to jump to, if any. */
export function settingsTarget(hash: string): { category: string | null; id: string | null } {
  const m = /^#\/?settings(?:\/([\w-]+))?(?:#(.+))?$/.exec(hash);
  return { category: m?.[1] ?? null, id: m?.[2] ? decodeURIComponent(m[2]) : null };
}

/** Settings at a category (else the last used one), optionally scrolled to one setting. */
export const openSettings = (category?: string | null, id?: string | null) => {
  window.location.replace(
    `#/settings${category ? `/${category}` : ""}${id ? `#${encodeURIComponent(id)}` : ""}`,
  );
};

/** Replaces the history entry: there is no back navigation (back keys, mouse button, swipe) in Ecru. */
export const navigate = (r: Route) => {
  window.location.replace(`#/${r}`);
};

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export const useRoute = () =>
  useSyncExternalStore(subscribe, () => parseRoute(window.location.hash));
