/**
 * One picker entry per real model across providers. Providers name the same model differently
 * ("Seedream 5.5 · Text to Image", "Seedream 5.5", "ByteDance Seed: Seedream 5.5"), so offers are
 * grouped by a normalised key. The heuristic is conservative: it only removes spelling noise (case,
 * punctuation, "V4" vs "4.0", vendor prefixes, the task the user already picked). Every qualifier
 * word stays, so "Seedream 5.0 Lite" never meets "Seedream 5.0 Pro". A package override's
 * `canonical` name corrects the cases the heuristic misses.
 */
import type { CatalogModel, Task } from "./types";

/** Name suffixes that only repeat the task, per task (lower case, single spaces). */
const TASK_WORDS: Partial<Record<Task, string[]>> = {
  t2i: ["text to image"],
  // Not "image edit": "P-Image Edit" is P-Image, not P.
  edit: ["image to image", "edit"],
  t2v: ["text to video"],
  i2v: ["image to video"],
  r2v: ["reference to video"],
  v2v: ["video to video", "video edit"],
  extend: ["video extend", "extend"],
  upscale: ["upscale"],
};

/** Makers some providers put in front of the model name and others leave out. */
const MAKERS = [
  "alibaba",
  "black forest labs",
  "bytedance seed",
  "bytedance",
  "google",
  "heygen",
  "lightricks",
  "minimax",
  "runway",
  "spacexsi",
  "tbc",
  "xai",
];

/** "Name (Long Alias Of The Name)": dropped when the brackets hold an alias (3+ words). */
const ALIAS = /\s*\(([^)]*)\)/g;

/** The provider's name without the parts every provider spells differently. Display-ready. */
export function cleanName(m: Pick<CatalogModel, "name" | "canonical">): string {
  const raw = m.canonical ?? m.name;
  return (
    (raw.split(" · ")[0] ?? raw)
      // OpenRouter: "ByteDance Seed: Seedream 4.5".
      .replace(/^[^:]{1,40}:\s+/, "")
      .replace(ALIAS, (all, inner: string) =>
        inner.trim().split(/\s+/).length >= 3 ? (/preview/i.test(inner) ? " Preview" : "") : all,
      )
      // NanoGPT/fal: "FLUX.2 [klein] 4B".
      .replace(/\[(\w)([^\]]*)\]/g, (_, a: string, b: string) => a.toUpperCase() + b)
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Version spelling: "V4" = "4" = "4.0", "v4.1" = "4.1". */
const version = (tok: string) => {
  const v = /^v?(\d+(?:\.\d+)*)$/.exec(tok);
  return v?.[1] ? v[1].replace(/(\.0)+$/, "") : tok;
};

/** Trailing task words ("… Image-to-Video", "… Edit LoRA") of the task being picked. */
const taskSuffix = (task: Task) =>
  (TASK_WORDS[task] ?? []).map(
    (w) => new RegExp(`[\\s-]+${w.replace(/ /g, "[\\s-]+")}(?=(\\s+lora)?$)`, "i"),
  );

/** The model's display name for one task: `cleanName` without words that only repeat the task. */
export function displayName(m: Pick<CatalogModel, "name" | "canonical">, task: Task): string {
  const name = cleanName(m);
  for (const re of taskSuffix(task)) {
    const out = name.replace(re, "");
    // "Hunyuan Image to Video" keeps its name; a bare "Hunyuan" says less.
    if (out !== name) return /[\s\d-]/.test(out) ? out : name;
  }
  return name;
}

/** Normalised identity of an offer for one task; equal keys = same model. */
export function modelKey(m: CatalogModel, task: Task): string {
  let s = displayName(m, task)
    .toLowerCase()
    // A dot only separates version digits; "FLUX.2" is "flux 2".
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/[^a-z0-9.]+/g, " ")
    .trim();
  const maker = MAKERS.find((x) => s.startsWith(`${x} `));
  if (maker) s = s.slice(maker.length + 1);
  return `${m.modality}:${s.split(" ").map(version).join(" ")}`;
}

export interface ModelGroup {
  key: string;
  name: string;
  /** Picker group heading. */
  family: string;
  /** All offers of the model for the task, in catalog order. */
  offers: CatalogModel[];
}

/** The maker part of a slug family ("bytedance/seedream-5.5" → "bytedance"). */
const familyOf = (m: CatalogModel) => {
  if (m.family && !m.family.includes("/")) return m.family;
  if (m.family) return m.family.split("/")[0] ?? m.family;
  return /^([^:]{1,40}):\s/.exec(m.name)?.[1];
};

/** Offers grouped into models for one task, in the order the first offer of each appears. */
export function groupOffers(offers: CatalogModel[], task: Task): ModelGroup[] {
  const groups = new Map<string, CatalogModel[]>();
  for (const m of offers) {
    const key = modelKey(m, task);
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return [...groups].map(([key, list]) => {
    // The most common clean spelling, the longest on a tie ("MiniMax H3" over "H3").
    const names = list.map((m) => displayName(m, task));
    const count = (n: string) => names.filter((x) => x === n).length;
    const name = names.reduce((a, b) =>
      count(b) > count(a) || (count(b) === count(a) && b.length > a.length) ? b : a,
    );
    // A short family (NanoGPT "kling") groups better than a slug (SpicyAPI "kling/image-4.0").
    const families = list.map(familyOf).filter((f): f is string => !!f);
    const family = families.find((f) => list.some((m) => m.family === f)) ?? families[0] ?? name;
    return { key, name, family, offers: list };
  });
}

/** The group of `m` for `task`, among `offers`. */
export const groupOf = (offers: CatalogModel[], m: CatalogModel, task: Task) =>
  groupOffers(
    offers.filter((o) => modelKey(o, task) === modelKey(m, task)),
    task,
  )[0];
