import { navigate } from "../../shell/routes";

export type RefTab = "characters" | "references" | "presets";
let pending: RefTab | null = null;

/** Opens the References page on a tab (e.g. Presets from the Composer's "Manage"). */
export function openReferences(tab: RefTab) {
  pending = tab;
  navigate("references");
}

export function takeTab(): RefTab | null {
  const t = pending;
  pending = null;
  return t;
}
