import type { CatalogModel } from "../catalog/types";
import type { CaptionStyle, CharacterImage, GpuOffer, TrainerSpec } from "../core";
import { ADULT_PROMPT, type characterModels } from "./characters";
import { parseOutfitView } from "./fields";
import { NSFW_SHOTS, SHOTS, SHOT_GROUPS, type Shot, type ShotGroup } from "./shots";
import { stepEstimate } from "./studio";

export { NSFW_SHOTS, SHOT_GROUPS, type Shot, type ShotGroup } from "./shots";

export const DEFAULT_SHOTS = 50;
export const MIN_SHOTS = 12;
export const MAX_SHOTS = 100;
/** Fabian's cap on portraits, whatever the count. */
export const MAX_PORTRAITS = 12;

/**
 * How many shots of each group for `n` images (12–100): portraits = min(12, max(4, round(n × 0.24))),
 * the rest split evenly between upper and full body (the odd one to full body).
 */
export function shotCounts(n: number): Record<ShotGroup, number> {
  const total = Math.min(MAX_SHOTS, Math.max(MIN_SHOTS, Math.round(n)));
  const face = Math.min(MAX_PORTRAITS, Math.max(4, Math.round(total * 0.24)));
  const upper = Math.floor((total - face) / 2);
  return { face, upper, full: total - face - upper };
}

/**
 * The shot list for `n` images: the first entries of each group of the fixed list (`shots.ts`),
 * plus the 4 nude extras on top when `nsfw` is on.
 */
export function shotList(n: number = DEFAULT_SHOTS, nsfw = false): Shot[] {
  const counts = shotCounts(n);
  const base = SHOT_GROUPS.flatMap((g) => SHOTS[g].slice(0, counts[g]));
  return nsfw ? [...base, ...NSFW_SHOTS] : base;
}

/** Every slot id the list can have (any count, NSFW on), for draft migration. */
const ALL_IDS = new Set([...SHOT_GROUPS.flatMap((g) => SHOTS[g]), ...NSFW_SHOTS].map((s) => s.id));

/**
 * Items of an older draft whose slot id no longer exists (e.g. `upper:upper2#3` of the modulo list)
 * move into free slots of the same group (else any free slot), keeping flags and captions. A slot
 * is free when the draft has nothing there and no character view fills it. Unplaceable items stay
 * under their old id; dropped (`null`) unknown slots go.
 */
export function migrateItems<T>(
  items: Record<string, T | null>,
  shots: Shot[],
  assigned: Record<string, string> = {},
): Record<string, T | null> {
  const out: Record<string, T | null> = {};
  const orphans: [string, T][] = [];
  for (const [id, it] of Object.entries(items)) {
    if (ALL_IDS.has(id)) out[id] = it;
    else if (it !== null) orphans.push([id, it]);
  }
  const isFree = (s: Shot) => !(s.id in out) && !assigned[s.id];
  for (const [id, it] of orphans) {
    const group = id.split(":")[0];
    const slot = shots.find((s) => s.group === group && isFree(s)) ?? shots.find(isFree);
    out[slot?.id ?? id] = it;
  }
  return out;
}

/**
 * Edit prompt for one shot: identity from the reference images, the shot's parts, adult; clothed
 * unless it is one of the nude extras.
 */
export function shotPrompt(shot: Shot, description: string): string {
  const who = description.trim().replace(/\.$/, "");
  const wear = shot.nude ? shot.outfit.prompt : `wearing ${shot.outfit.prompt}`;
  return [
    `Photo of the same person as in the reference images (identical face, hair, skin tone and build): ${who}.`,
    `${shot.framing.prompt}, ${shot.pose.prompt}, ${shot.expression.prompt}, ${wear}, ${shot.place.prompt}, ${shot.light.prompt}.`,
    shot.nude
      ? "Nude, photorealistic, sharp focus, natural colors."
      : "Fully clothed, photorealistic, sharp focus, natural colors.",
    ADULT_PROMPT,
  ].join(" ");
}

/**
 * The hand-written caption of a shot in the base model's style: only the variable parts (framing,
 * pose, expression, outfit, place, light), never face, hair or body. The trigger word goes in front later.
 */
export function shotCaption(shot: Shot, style: CaptionStyle): string {
  const parts = [shot.framing, shot.pose, shot.expression, shot.outfit, shot.place, shot.light];
  if (style === "tags") return parts.map((p) => p.tags).join(", ");
  const [first, ...rest] = parts.map((p) => p.natural);
  const s = [first, ...rest].join(", ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/** Caption of a character-set view (neutral studio shot): framing and angle; the outfit is the character's. */
export function viewCaption(shot: Shot, style: CaptionStyle): string {
  const studio =
    style === "tags"
      ? "neutral expression, simple background, grey background, soft lighting"
      : "neutral expression, in front of a plain grey backdrop, soft studio light";
  if (style === "tags") return `${shot.framing.tags}, ${shot.pose.tags}, ${studio}`;
  const s = `${shot.framing.natural}, ${shot.pose.natural}, ${studio}`;
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

/** Which slot a view of the character set covers (outfit views by their side, into a free one). */
const VIEW_SLOT: Record<string, string> = {
  face: "face:frontNeutral",
  profile: "face:profileLeft",
  body: "full:fullFront",
  side: "full:fullSide",
  back: "full:fullBack",
  three_quarter: "full:fullThreeQuarter",
};

/**
 * The character's own images placed into the shot list first (Fabian: existing views before any
 * generation). Returns slot id → asset id; images without a matching free slot stay out.
 */
export function assignSlots(shots: Shot[], images: CharacterImage[]): Record<string, string> {
  const out: Record<string, string> = {};
  const free = (id: string) => shots.some((s) => s.id === id) && !out[id];
  for (const img of images) {
    const slot = VIEW_SLOT[img.view];
    if (slot && free(slot)) out[slot] = img.assetId;
  }
  for (const img of images) {
    const o = parseOutfitView(img.view);
    if (!o) continue;
    const want = { front: "full:fullFront", side: "full:fullSide", back: "full:fullBack" }[o.side];
    const slot = free(want)
      ? want
      : shots.find((s) => (s.group === "full" || s.group === "upper") && free(s.id))?.id;
    if (slot) out[slot] = img.assetId;
  }
  return out;
}

/** A rare, one-word trigger from the character's name (`Mara Lind` → `maralind_ecru`). */
export function defaultTrigger(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase()
    .slice(0, 16);
  return `${slug || "character"}_ecru`;
}

/** Same rule as `caption_with_trigger` in src-tauri/src/training.rs: the trigger word first, once. */
export function withTrigger(caption: string, trigger: string): string {
  const c = caption.trim();
  const t = trigger.trim();
  if (!t) return c;
  const has = c.split(/[^\p{L}\p{N}_-]+/u).some((w) => w.toLowerCase() === t.toLowerCase());
  if (has) return c;
  return c ? `${t}, ${c}` : t;
}

/** Same rule as `estimate` in src-tauri/src/training.rs (rounded to 0.0001 USD). */
export function trainingEstimate(spec: TrainerSpec, steps?: number | null): number | null {
  const p = spec.price;
  if (!p) return null;
  let total = p.usd;
  if (p.per === "step") {
    const s = stepsFor(spec, steps);
    if (s === null) return null;
    total = Math.max(p.usd * s, p.min_usd ?? 0);
  }
  return Math.round(total * 10_000) / 10_000;
}

/**
 * A rented-GPU run (src-tauri/src/trainer_pod.rs `estimate`): steps × seconds per step on the
 * reference GPU ÷ the GPU's speed, plus the fixed overhead, at the GPU's hourly price.
 */
export function podEstimate(
  spec: TrainerSpec,
  gpu: GpuOffer,
  cloud: "SECURE" | "COMMUNITY",
  steps?: number | null,
): { secs: number; usd: number } | null {
  const perHr = gpu.usdPerHr[cloud];
  const s = stepsFor(spec, steps);
  if (!spec.pod || perHr === undefined || s === null) return null;
  const secs =
    (s * spec.pod.seconds_per_step) / Math.max(0.01, gpu.speed) + spec.pod.overhead_min * 60;
  return { secs: Math.round(secs), usd: Math.round((secs / 3600) * perHr * 10_000) / 10_000 };
}

/**
 * The wizard's GPU order for a cloud: sold-out GPUs last, then by hourly price there (no price
 * after priced ones). Sold-out ones stay listed (greyed) so the list does not jump around.
 */
export function sortOffers(gpus: GpuOffer[], cloud: "SECURE" | "COMMUNITY"): GpuOffer[] {
  const out = (g: GpuOffer) => (g.availability === "NONE" ? 1 : 0);
  const price = (g: GpuOffer) => g.usdPerHr[cloud] ?? Infinity;
  return [...gpus].sort((a, b) => out(a) - out(b) || price(a) - price(b) || 0);
}

/** Default cost limit of a rented-GPU run: twice the estimate, at least estimate + 1 USD, in 0.50 steps. */
export const defaultCap = (usd: number) => Math.ceil(Math.max(usd * 2, usd + 1) * 2) / 2;

/** Requested or default steps, clamped like the core does. */
export function stepsFor(spec: TrainerSpec, steps?: number | null): number | null {
  const s = spec.steps;
  const want = steps ?? s?.default;
  if (want === undefined) return null;
  return Math.min(s?.max ?? Infinity, Math.max(s?.min ?? 1, Math.round(want)));
}

/**
 * Default edit model for the dataset: the suitable (multi-reference) model with the lowest estimate for
 * a step with two references, so per-reference charges count (GPT Image bills them as tokens; its
 * price hint alone looks cheapest). Falls back to the first model.
 */
export function datasetModel(models: ReturnType<typeof characterModels>): CatalogModel | undefined {
  const cost = (m: CatalogModel) =>
    stepEstimate({ view: "body", model: m, prompt: "x", refs: ["a", "b"], count: 1, draft: true })
      ?.totalUsd ?? Infinity;
  const suitable = models.filter((m) => m.suitable).map((m) => m.model);
  return [...suitable].sort((a, b) => cost(a) - cost(b))[0] ?? models[0]?.model;
}
