import { navigate } from "../../shell/routes";

export type RefTab = "characters" | "references" | "presets";
let pending: RefTab | null = null;

/** Opens the References page on a tab (e.g. Presets from the Composer's "Manage"). */
export function openReferences(tab: RefTab) {
  pending = tab;
  navigate("references");
}

/** Where the References page remembers its open view (a character, the Studio, …). */
export const VIEW_KEY = "ecru.references.view";

/** Opens a character's page (e.g. from a chat plan that saved it). */
export function openCharacter(id: string) {
  globalThis.localStorage?.setItem(VIEW_KEY, JSON.stringify({ kind: "character", id }));
  openReferences("characters");
}

export function takeTab(): RefTab | null {
  const t = pending;
  pending = null;
  return t;
}

/** Opens the LoRA wizard of a character (e.g. "New LoRA" on the LoRAs page). */
export function openLoraWizard(id: string) {
  globalThis.localStorage?.setItem(VIEW_KEY, JSON.stringify({ kind: "lora", id }));
  openReferences("characters");
}
