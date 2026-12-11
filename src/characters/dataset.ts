import type { CatalogModel } from "../catalog/types";
import type { CaptionStyle, CharacterImage, GpuOffer, TrainerSpec } from "../core";
import { ADULT_PROMPT, type characterModels } from "./characters";
import { parseOutfitView } from "./fields";
import { stepEstimate } from "./studio";

/** One part of a shot: the prompt words, the natural caption words and the booru-style tags. */
interface Part {
  prompt: string;
  natural: string;
  tags: string;
}
const part = (prompt: string, natural: string, tags: string): Part => ({ prompt, natural, tags });

export type ShotGroup = "face" | "upper" | "full";
export type ShotKey =
  | "frontNeutral"
  | "frontSmile"
  | "threeQuarterLeft"
  | "threeQuarterRight"
  | "profileLeft"
  | "profileRight"
  | "lightA"
  | "lightB"
  | "upper1"
  | "upper2"
  | "upper3"
  | "upper4"
  | "upper5"
  | "upper6"
  | "fullFront"
  | "fullSide"
  | "fullBack"
  | "fullThreeQuarter"
  | "fullSitting"
  | "fullWalking";
export const SHOT_GROUPS: ShotGroup[] = ["face", "upper", "full"];

/**
 * One planned image of a character LoRA dataset: the framing and angle that must be covered, plus
 * the variable parts (expression, outfit, place, light) that differ between images. Captions name
 * only these, never the identity (the trigger word carries it).
 */
export interface Shot {
  /** Stable slot id, e.g. `face:profile-left` or `upper:u2#2` for a repeat. */
  id: string;
  group: ShotGroup;
  /** i18n key under `loraWizard.shot`. */
  key: ShotKey;
  framing: Part;
  pose: Part;
  expression: Part;
  outfit: Part;
  place: Part;
  light: Part;
}

const OUTFITS: Part[] = [
  part("a plain grey knit sweater", "wearing a grey knit sweater", "grey sweater"),
  part(
    "a white shirt and a navy blazer",
    "wearing a white shirt and a navy blazer",
    "white shirt, blazer",
  ),
  part(
    "a denim jacket over a black t-shirt",
    "wearing a denim jacket over a black t-shirt",
    "denim jacket, black t-shirt",
  ),
  part(
    "a long beige wool coat and a scarf",
    "wearing a long beige coat and a scarf",
    "beige coat, scarf",
  ),
  part(
    "a green hoodie and track pants",
    "wearing a green hoodie and track pants",
    "green hoodie, track pants",
  ),
  part(
    "a burgundy turtleneck and dark trousers",
    "wearing a burgundy turtleneck and dark trousers",
    "burgundy turtleneck, trousers",
  ),
  part(
    "a light summer dress shirt and chinos",
    "wearing a light linen shirt and chinos",
    "linen shirt, chinos",
  ),
];
const PLACES: Part[] = [
  part(
    "plain light grey studio backdrop",
    "in front of a plain grey backdrop",
    "simple background, grey background",
  ),
  part("a cozy cafe interior", "in a cafe", "cafe, indoors"),
  part("a city street", "on a city street", "city street, outdoors"),
  part("a green park", "in a park", "park, trees, outdoors"),
  part("a bright living room", "in a living room", "living room, indoors"),
  part("an office with large windows", "in an office", "office, indoors"),
];
const LIGHTS: Part[] = [
  part("soft even studio lighting", "soft studio light", "soft lighting"),
  part("soft daylight from a window", "soft window light", "window light"),
  part("warm golden hour sunlight", "warm golden hour light", "golden hour, sunlight"),
  part("overcast outdoor daylight", "overcast daylight", "overcast"),
  part(
    "dramatic side lighting with soft shadows",
    "dramatic side light",
    "dramatic lighting, side lighting",
  ),
  part("evening city lights with soft bokeh", "evening city lights", "night, bokeh"),
];
const NEUTRAL = part("neutral expression", "neutral expression", "neutral expression");
const SMILE = part("warm natural smile", "smiling", "smile");
const EXPRESSIONS: Part[] = [
  NEUTRAL,
  SMILE,
  part("laughing", "laughing", "laughing, open mouth"),
  part("thoughtful, looking away", "looking away thoughtfully", "looking away"),
  part(
    "confident, looking into the camera",
    "looking confidently into the camera",
    "looking at viewer",
  ),
];

const FACE = part(
  "Close-up portrait, head and shoulders",
  "a close-up portrait",
  "portrait, close-up, upper body",
);
const UPPER = part("Upper-body photo, waist up", "an upper-body photo", "upper body");
const FULL = part(
  "Full-body photo, whole body from head to feet in frame",
  "a full-body photo",
  "full body",
);

type Base = Pick<Shot, "key" | "pose"> &
  Partial<Pick<Shot, "expression" | "light" | "outfit" | "place">>;

/** The fixed shot list for 20 images: 8 face, 6 upper body, 6 full body (Fabian's concept). */
const BASE: Record<ShotGroup, Base[]> = {
  face: [
    {
      key: "frontNeutral",
      pose: part("facing the camera", "facing the camera", "looking at viewer, front view"),
      expression: NEUTRAL,
    },
    {
      key: "frontSmile",
      pose: part("facing the camera", "facing the camera", "looking at viewer, front view"),
      expression: SMILE,
    },
    {
      key: "threeQuarterLeft",
      pose: part(
        "three-quarter view, head turned 45 degrees to the left",
        "from a three-quarter angle facing left",
        "three-quarter view, facing left",
      ),
    },
    {
      key: "threeQuarterRight",
      pose: part(
        "three-quarter view, head turned 45 degrees to the right",
        "from a three-quarter angle facing right",
        "three-quarter view, facing right",
      ),
    },
    {
      key: "profileLeft",
      pose: part(
        "profile view, head turned 90 degrees facing left",
        "in profile facing left",
        "profile, from side, facing left",
      ),
    },
    {
      key: "profileRight",
      pose: part(
        "profile view, head turned 90 degrees facing right",
        "in profile facing right",
        "profile, from side, facing right",
      ),
    },
    {
      key: "lightA",
      pose: part("facing the camera", "facing the camera", "looking at viewer"),
      light: LIGHTS[2],
      place: PLACES[3],
    },
    {
      key: "lightB",
      pose: part(
        "slightly turned, facing the camera",
        "slightly turned towards the camera",
        "looking at viewer",
      ),
      light: LIGHTS[4],
      place: PLACES[0],
    },
  ],
  upper: [
    {
      key: "upper1",
      pose: part("standing, arms relaxed", "standing", "standing"),
      outfit: OUTFITS[1],
      place: PLACES[5],
      light: LIGHTS[1],
    },
    {
      key: "upper2",
      pose: part("sitting at a table", "sitting at a table", "sitting, table"),
      outfit: OUTFITS[0],
      place: PLACES[1],
      light: LIGHTS[2],
    },
    {
      key: "upper3",
      pose: part(
        "leaning against a wall, arms crossed",
        "leaning against a wall with crossed arms",
        "leaning, crossed arms",
      ),
      outfit: OUTFITS[2],
      place: PLACES[2],
      light: LIGHTS[3],
    },
    {
      key: "upper4",
      pose: part(
        "looking over the shoulder",
        "looking over the shoulder",
        "looking back, from behind",
      ),
      outfit: OUTFITS[3],
      place: PLACES[3],
      light: LIGHTS[2],
    },
    {
      key: "upper5",
      pose: part("hands in pockets, slight turn", "with hands in pockets", "hands in pockets"),
      outfit: OUTFITS[5],
      place: PLACES[4],
      light: LIGHTS[1],
    },
    {
      key: "upper6",
      pose: part(
        "standing, three-quarter view",
        "from a three-quarter angle",
        "three-quarter view",
      ),
      outfit: OUTFITS[4],
      place: PLACES[2],
      light: LIGHTS[5],
    },
  ],
  full: [
    {
      key: "fullFront",
      pose: part(
        "front view, standing straight, arms relaxed",
        "from the front, standing",
        "front view, standing",
      ),
    },
    {
      key: "fullSide",
      pose: part(
        "side view, body turned 90 degrees",
        "from the side, standing",
        "from side, standing",
      ),
    },
    {
      key: "fullBack",
      pose: part("back view, seen from behind", "from behind", "from behind, back"),
    },
    {
      key: "fullThreeQuarter",
      pose: part(
        "three-quarter view, body turned 45 degrees",
        "from a three-quarter angle, standing",
        "three-quarter view, standing",
      ),
    },
    {
      key: "fullSitting",
      pose: part("sitting on a chair", "sitting on a chair", "sitting, chair"),
      place: PLACES[4],
    },
    {
      key: "fullWalking",
      pose: part("walking towards the camera", "walking towards the camera", "walking"),
      place: PLACES[2],
      light: LIGHTS[3],
    },
  ],
};

const FRAMING: Record<ShotGroup, Part> = { face: FACE, upper: UPPER, full: FULL };
export const DEFAULT_SHOTS = 20;
export const MIN_SHOTS = 12;
export const MAX_SHOTS = 40;

/** How many shots of each group for `n` images: 8 / 6 / 6 of 20, scaled and rounded. */
export function shotCounts(n: number): Record<ShotGroup, number> {
  const total = Math.min(MAX_SHOTS, Math.max(MIN_SHOTS, Math.round(n)));
  const face = Math.round((total * 8) / 20);
  const upper = Math.round((total * 6) / 20);
  return { face, upper, full: total - face - upper };
}

/**
 * The shot list for `n` images (12–40): the fixed 20 scaled per group; repeats of a slot get another
 * outfit, place, light and expression, so no two images are the same.
 */
export function shotList(n: number = DEFAULT_SHOTS): Shot[] {
  const counts = shotCounts(n);
  return SHOT_GROUPS.flatMap((group) =>
    Array.from({ length: counts[group] }, (_, i) => {
      const list = BASE[group];
      const b = list[i % list.length] as Base;
      const round = Math.floor(i / list.length);
      const pick = <T>(l: T[], at: number) => l[at % l.length] as T;
      const k = i + round * 3;
      return {
        id: `${group}:${b.key}${round ? `#${round + 1}` : ""}`,
        group,
        key: b.key,
        framing: FRAMING[group],
        pose: b.pose,
        expression: round || !b.expression ? pick(EXPRESSIONS, k) : b.expression,
        outfit: round || !b.outfit ? pick(OUTFITS, k + group.length) : b.outfit,
        place:
          round || !b.place
            ? group === "face" && !round
              ? (PLACES[0] as Part)
              : pick(PLACES, k + 1)
            : b.place,
        light:
          round || !b.light
            ? group === "face" && !round
              ? (LIGHTS[0] as Part)
              : pick(LIGHTS, k + 2)
            : b.light,
      };
    }),
  );
}

/** Edit prompt for one shot: identity from the reference images, the shot's parts, adult and clothed. */
export function shotPrompt(shot: Shot, description: string): string {
  const who = description.trim().replace(/\.$/, "");
  return [
    `Photo of the same person as in the reference images (identical face, hair, skin tone and build): ${who}.`,
    `${shot.framing.prompt}, ${shot.pose.prompt}, ${shot.expression.prompt}, wearing ${shot.outfit.prompt}, ${shot.place.prompt}, ${shot.light.prompt}.`,
    "Fully clothed, photorealistic, sharp focus, natural colors.",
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
