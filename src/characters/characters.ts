import type { CatalogModel, Task } from "../catalog/types";
import type { CharacterImage } from "../core";
import {
  OUTFIT_SIDES,
  outfitView,
  parseCharacter,
  parseOutfitView,
  type OutfitSide,
} from "./fields";

/** Views of a character set, in the order the wizard makes them. */
export const VIEWS = ["face", "body", "three_quarter", "side", "back", "profile"] as const;
export type View = (typeof VIEWS)[number];
/** Views made from the chosen face and body: side and back belong to the body step, the rest are optional extras. */
export const EXTRA_VIEWS: View[] = ["three_quarter", "side", "back", "profile"];
export const TURN_VIEWS: View[] = ["side", "back"];
export const OPTIONAL_VIEWS: View[] = ["three_quarter", "profile"];

/** Short form of the adult rule, part of every wizard generation prompt. */
export const ADULT_PROMPT = "The person is a clearly adult man or woman, at least 21 years old.";

export interface ViewOptions {
  underwear?: boolean;
  /** Outfit shots (body, side, back): this clothing replaces the base clothing. */
  outfit?: string;
  /** Face made from an uploaded photo: same person as the reference. */
  fromPhoto?: boolean;
}

/** Generation prompt for one view. Face and body come first; the others repeat the anchors. */
export function viewPrompt(view: View, description: string, o: ViewOptions = {}): string {
  const who = description.trim().replace(/\.$/, "");
  const outfit = o.underwear
    ? "wearing plain, simple, non-revealing underwear in a neutral color"
    : "wearing simple tight-fitting plain athletic clothing (fitted t-shirt and leggings) so the build is visible";
  const studio =
    "plain light grey seamless studio background, soft even studio lighting, sharp focus, photorealistic";
  const same =
    "the same person as in the reference images: identical face, hair, skin tone, build and clothing";
  const parts: Record<View, string> = {
    face: `Studio portrait photo of ${who}. Head and shoulders, facing the camera, neutral expression, ${studio}.`,
    body: `Full-body studio photo, front view, of the same person as in the reference image (identical face, hair and skin tone): ${who}. Standing straight, arms relaxed at the sides, ${outfit}, whole body from head to feet in frame, ${studio}.`,
    three_quarter: `Full-body studio photo, three-quarter view (body turned 45 degrees), of ${same}, ${studio}.`,
    side: `Full-body studio photo, side view (body turned 90 degrees, facing left), of ${same}, ${studio}.`,
    back: `Full-body studio photo, back view (seen from behind), of ${same}, ${studio}.`,
    profile: `Close-up studio portrait in profile (head turned 90 degrees, facing left), of ${same}. Head and shoulders, ${studio}.`,
  };
  const wear = o.outfit?.trim().replace(/\.$/, "");
  if (wear) {
    const angle =
      view === "side"
        ? "side view (body turned 90 degrees, facing left)"
        : view === "back"
          ? "back view (seen from behind)"
          : "front view";
    const anchor =
      view === "body"
        ? "the same person as in the reference images (identical face, hair, skin tone and build; the clothing changes)"
        : same;
    return `Full-body studio photo, ${angle}, of ${anchor}: ${who}. Standing straight, arms relaxed at the sides, wearing ${wear}, whole body from head to feet in frame, ${studio}. ${ADULT_PROMPT}`;
  }
  if (view === "face" && o.fromPhoto)
    return `Studio portrait photo of the same person as in the reference image (identical face, identity and features): ${who}. Head and shoulders, facing the camera, neutral expression, ${studio}. ${ADULT_PROMPT}`;
  return `${parts[view]} ${ADULT_PROMPT}`;
}

/** Reference images per view the wizard sends: face for the body, face + body for the rest. */
export function anchorsFor(view: View, images: CharacterImage[]): string[] {
  const of = (v: View) => images.find((i) => i.view === v)?.assetId;
  const ids = view === "face" ? [] : view === "body" ? [of("face")] : [of("face"), of("body")];
  return ids.filter((x): x is string => !!x);
}

const MULTI_REF =
  /seedream|nano[ -]?banana|gemini.*image|kontext|qwen.*edit|flux[ .-]?2|gpt.*image/i;

export const maxRefs = (m: CatalogModel) => (m.media.images ?? []).reduce((n, s) => n + s.max, 0);

/** Image models that take reference images (edit), for Character Studio. */
export function characterModels(catalog: CatalogModel[]) {
  return catalog
    .filter((m) => m.modality === "image" && m.tasks.includes("edit") && maxRefs(m) > 0)
    .map((m) => ({
      model: m,
      refs: maxRefs(m),
      // Several reference inputs keep face and body together; these families are known for it.
      suitable: maxRefs(m) >= 2 || MULTI_REF.test(`${m.name} ${m.family ?? ""} ${m.model}`),
    }))
    .sort(
      (a, b) =>
        Number(b.suitable) - Number(a.suitable) ||
        (a.model.priceHint?.usd ?? Infinity) - (b.model.priceHint?.usd ?? Infinity),
    );
}

/** Families recommended for characters, in this order (Fabian's pick, 07.12.). */
const RECOMMENDED = [
  /seedream[\s-]*5\.5/i,
  /seedream[\s-]*5(\.0)?[\s-]*pro/i,
  /\bflux/i,
  /\bkling/i,
  /nano[\s-]*banana[\s-]*pro/i,
];

/** Position in the recommended list, or -1. Matches name and model id, so provider prefixes do not matter. */
export const recommendedRank = (m: Pick<CatalogModel, "name" | "model">) =>
  RECOMMENDED.findIndex((re) => re.test(`${m.name} ${m.model}`));

/** Recommended models first, in list order; everything else keeps its order (stable sort). */
export function recommendedFirst<T>(list: T[], model: (x: T) => CatalogModel): T[] {
  const rank = (x: T) => {
    const r = recommendedRank(model(x));
    return r < 0 ? RECOMMENDED.length : r;
  };
  return [...list].sort((a, b) => rank(a) - rank(b));
}

/** Text-to-image models for the face step; edit models that also do T2I come first (same look). */
export function portraitModels(catalog: CatalogModel[]) {
  const list = catalog
    .filter((m) => m.modality === "image" && m.tasks.includes("t2i"))
    .sort(
      (a, b) =>
        Number(b.tasks.includes("edit")) - Number(a.tasks.includes("edit")) ||
        (a.priceHint?.usd ?? Infinity) - (b.priceHint?.usd ?? Infinity),
    );
  return recommendedFirst(list, (m) => m);
}

interface SlotLike {
  role: "first" | "last" | "reference" | "style" | "video" | "mask";
}

/** Free images without a category: one `extra:<assetId>` view each (views are unique per character). */
export const extraView = (assetId: string) => `extra:${assetId}`;
export const isExtraView = (view: string) => view.startsWith("extra:");

/**
 * Adds images to a character. With views, the n-th id takes the n-th view (replacing what held it) and
 * the rest become free extras; ids already in the set keep their place unless they take a view.
 */
export function addImages(
  images: CharacterImage[],
  ids: string[],
  view: string | string[] | null = null,
): CharacterImage[] {
  const views = view === null ? [] : [view].flat();
  let out = images;
  ids.forEach((id, n) => {
    const v = views[n];
    if (v) out = setView(out, id, v);
    else if (!out.some((i) => i.assetId === id))
      out = [...out, { view: extraView(id), assetId: id }];
  });
  return out;
}

export interface CharacterOutfit {
  name: string;
  prompt: string;
  images: { side: OutfitSide; view: string; assetId: string }[];
}

/** Outfits of a saved character: named in the description or present as images, sides in order. */
export function characterOutfits(ch: {
  description: string;
  images: CharacterImage[];
}): CharacterOutfit[] {
  const spec = parseCharacter(ch.description);
  const shots = ch.images.flatMap((i) => {
    const o = parseOutfitView(i.view);
    return o ? [{ ...o, view: i.view, assetId: i.assetId }] : [];
  });
  return [...new Set([...spec.outfits.map((o) => o.name), ...shots.map((s) => s.name)])].map(
    (name) => ({
      name,
      prompt: spec.outfits.find((o) => o.name === name)?.prompt ?? "",
      images: OUTFIT_SIDES.flatMap((side) =>
        shots.filter((s) => s.name === name && s.side === side),
      ),
    }),
  );
}

/** Moves an outfit's images to another outfit name, or (null) to the free extras. */
export function renameOutfitImages(
  images: CharacterImage[],
  from: string,
  to: string | null,
): CharacterImage[] {
  return images.map((i) => {
    const o = parseOutfitView(i.view);
    if (o?.name !== from) return i;
    return { ...i, view: to ? outfitView(to, o.side) : extraView(i.assetId) };
  });
}

/** Composer outfit choice: undefined is the base clothing of the sheet, else an outfit name or this. */
export const ANY_CLOTHING = ":any";

/**
 * Moves an image to a view (null: no category). An image that held that view becomes a free extra,
 * so nothing is lost by re-sorting.
 */
export function setView(
  images: CharacterImage[],
  assetId: string,
  view: string | null,
): CharacterImage[] {
  const target = view ?? extraView(assetId);
  const out = images
    .filter((i) => i.assetId !== assetId)
    .map((i) => (i.view === target ? { ...i, view: extraView(i.assetId) } : i));
  return [...out, { view: target, assetId }];
}

/**
 * Fills reference slots from a character set for a model and task. Start-frame slots (I2V) take the
 * full-body front view; reference slots take face first, then the other views, then the free extras;
 * end-frame, style and video slots keep what they hold. Every image is used at most once.
 * With an outfit its front, side and back replace the base full-body views (they show the old
 * clothing); with `ANY_CLOTHING` no full-body view is used at all.
 */
export function fillFromCharacter(
  slots: SlotLike[],
  images: CharacterImage[],
  task: Task,
  current: (string | null)[] = [],
  outfit?: string,
): (string | null)[] {
  const out = slots.map((_, i) => current[i] ?? null);
  const used = new Set<string>();
  const extras = images.filter((i) => isExtraView(i.view)).map((i) => i.view);
  const take = (order: string[]) => {
    for (const v of [...order, ...extras]) {
      const img = images.find((i) => i.view === v && !used.has(i.assetId));
      if (img) {
        used.add(img.assetId);
        return img.assetId;
      }
    }
    return null;
  };
  const sides =
    outfit && outfit !== ANY_CLOTHING ? OUTFIT_SIDES.map((s) => outfitView(outfit, s)) : [];
  const firstOrder =
    outfit === ANY_CLOTHING
      ? ["face"]
      : outfit
        ? [...sides.slice(0, 1), "face"]
        : ["body", "three_quarter", "face"];
  const refOrder =
    outfit === ANY_CLOTHING
      ? ["face", "profile"]
      : outfit
        ? ["face", ...sides, "profile"]
        : task === "i2v" || task === "r2v"
          ? ["face", "three_quarter", "body", "side", "profile", "back"]
          : ["face", "body", "three_quarter", "side", "profile", "back"];
  slots.forEach((s, i) => {
    if (s.role === "first") out[i] = take(firstOrder) ?? out[i] ?? null;
  });
  slots.forEach((s, i) => {
    if (s.role === "reference") out[i] = take(refOrder) ?? out[i] ?? null;
  });
  return out;
}
