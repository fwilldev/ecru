/**
 * Local models as offers in the editor's action pickers: provider `local` ("Local"), free, next to
 * the provider models. Installed ones come first; missing ones stay listed and offer the download.
 */
import type { CatalogModel, Task } from "../../../catalog/types";
import type { LocalModel, Purpose } from "./models";

export const LOCAL = "local";

export type LocalOffer = CatalogModel & { purpose: Purpose; installed: boolean };

/** Picker grouping only; local offers never reach the router. */
const TASK: Record<Purpose, Task> = {
  object: "segment",
  subject: "bg_remove",
  parts: "segment",
  depth: "segment",
  erase: "erase",
};

export const isLocal = (m: CatalogModel): m is LocalOffer => m.provider === LOCAL && "purpose" in m;

export function localOffers(list: LocalModel[]): LocalOffer[] {
  return list.map((m) => ({
    provider: LOCAL,
    model: m.id,
    name: m.name,
    family: m.name,
    modality: "image",
    tasks: [TASK[m.purpose]],
    controls: [],
    extra: {},
    media: {},
    content: "filtered",
    promptField: null,
    purpose: m.purpose,
    installed: m.installed,
  }));
}
