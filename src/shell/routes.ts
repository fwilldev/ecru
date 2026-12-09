import { useSyncExternalStore } from "react";

export const TABS = ["studio", "library", "tools", "references", "loras"] as const;
export type Tab = (typeof TABS)[number];
export type Route = Tab | "settings" | "dev/components";

const ROUTES: readonly string[] = [
  ...TABS,
  "settings",
  // The component overview only exists in dev builds.
  ...(import.meta.env.DEV ? ["dev/components"] : []),
];

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "");
  return (ROUTES.includes(path) ? path : "studio") as Route;
}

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
