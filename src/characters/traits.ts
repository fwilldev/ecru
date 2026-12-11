import type { FieldKey, Fields } from "./fields";

/**
 * Influencer builder: trait tiles that compose into the character fields. Labels live in en.json
 * (`influencer.group.<group>`, `influencer.option.<group>.<option>`); `text` is what the prompt gets.
 * Humans only, adults only: every age option is 21 or older.
 */
export interface TraitOption {
  id: string;
  text: string;
  /** Colour swatch (hair colour, skin tone): token `--swatch-<name>` in tokens.css. */
  swatch?: string;
  /** Shuffle weight; generic looks are 1 or more, distinctive ones below 1. */
  weight?: number;
  /** Shuffle only picks it for this gender. */
  only?: "woman" | "man";
}

export interface TraitGroup {
  id: string;
  field: FieldKey;
  multi?: boolean;
  /** Shuffle leaves the group empty with this chance. */
  skip?: number;
  /** Shown collapsed: finer details most people leave alone. */
  detail?: boolean;
  options: TraitOption[];
}

export type TraitSelection = Record<string, string[]>;

const o = (id: string, text: string, extra: Omit<TraitOption, "id" | "text"> = {}) => ({
  id,
  text,
  ...extra,
});

export const TRAIT_GROUPS: TraitGroup[] = [
  {
    id: "gender",
    field: "general",
    options: [o("woman", "a woman"), o("man", "a man")],
  },
  {
    id: "age",
    field: "general",
    options: [
      o("early20s", "in her early 20s (21 to 24)", { weight: 2 }),
      o("mid20s", "in her mid 20s", { weight: 3 }),
      o("late20s", "in her late 20s", { weight: 3 }),
      o("30s", "in her 30s", { weight: 2 }),
      o("40s", "in her 40s"),
      o("50s", "in her 50s", { weight: 0.4 }),
      o("60plus", "in her 60s", { weight: 0.2 }),
    ],
  },
  {
    id: "ethnicity",
    field: "general",
    options: [
      o("european", "of Northern European descent"),
      o("mediterranean", "of Mediterranean descent"),
      o("eastEuropean", "of Eastern European descent"),
      o("latina", "of Latin American descent"),
      o("african", "of African descent"),
      o("caribbean", "of Afro-Caribbean descent"),
      o("eastAsian", "of East Asian descent"),
      o("southeastAsian", "of Southeast Asian descent"),
      o("southAsian", "of South Asian descent"),
      o("middleEastern", "of Middle Eastern descent"),
      o("mixed", "of mixed heritage", { weight: 0.8 }),
    ],
  },
  {
    id: "skin",
    field: "general",
    options: [
      o("porcelain", "very fair porcelain skin", { swatch: "skin-porcelain", weight: 0.6 }),
      o("fair", "fair skin", { swatch: "skin-fair" }),
      o("light", "light skin with warm undertones", { swatch: "skin-light" }),
      o("olive", "olive skin", { swatch: "skin-olive" }),
      o("tan", "tanned skin", { swatch: "skin-tan" }),
      o("brown", "brown skin", { swatch: "skin-brown" }),
      o("deep", "deep brown skin", { swatch: "skin-deep" }),
      o("ebony", "very dark ebony skin", { swatch: "skin-ebony", weight: 0.6 }),
    ],
  },
  {
    id: "vibe",
    field: "general",
    multi: true,
    options: [
      o("lifestyle", "lifestyle influencer look, natural and approachable", { weight: 3 }),
      o("fitness", "fitness influencer, sporty and energetic", { weight: 2 }),
      o("fashion", "fashion influencer, polished and stylish", { weight: 2 }),
      o("beauty", "beauty influencer, flawless makeup and glowing skin", { weight: 2 }),
      o("streetwear", "streetwear style, urban and relaxed"),
      o("business", "business professional, confident and well groomed"),
      o("cozy", "cozy homebody vibe, warm and soft"),
      o("travel", "travel influencer, sun-kissed and adventurous"),
      o("gamer", "gamer and tech creator, casual and friendly"),
      o("foodie", "food creator, cheerful and down to earth"),
      o("wellness", "wellness and yoga creator, calm and natural"),
      o("luxury", "luxury lifestyle, glamorous and elegant", { weight: 0.6 }),
      o("alternative", "alternative style, edgy and bold", { weight: 0.4 }),
      o("outdoors", "outdoor and hiking creator, rugged and fresh", { weight: 0.6 }),
    ],
  },
  {
    id: "faceShape",
    field: "face",
    skip: 0.4,
    options: [
      o("oval", "oval face", { weight: 2 }),
      o("round", "round face"),
      o("heart", "heart-shaped face"),
      o("square", "square face with a defined jawline"),
      o("long", "long face"),
      o("diamond", "diamond-shaped face with high cheekbones", { weight: 0.6 }),
    ],
  },
  {
    id: "eyeShape",
    field: "face",
    skip: 0.5,
    options: [
      o("almond", "almond-shaped eyes", { weight: 2 }),
      o("round", "round eyes"),
      o("hooded", "hooded eyes"),
      o("monolid", "monolid eyes"),
      o("upturned", "upturned eyes"),
      o("downturned", "downturned eyes"),
    ],
  },
  {
    id: "eyeColor",
    field: "face",
    skip: 0.2,
    options: [
      o("brown", "brown eyes", { swatch: "eye-brown", weight: 3 }),
      o("darkBrown", "dark brown eyes", { swatch: "eye-dark-brown", weight: 2 }),
      o("hazel", "hazel eyes", { swatch: "eye-hazel" }),
      o("green", "green eyes", { swatch: "eye-green" }),
      o("blue", "blue eyes", { swatch: "eye-blue" }),
      o("grey", "grey eyes", { swatch: "eye-grey", weight: 0.6 }),
    ],
  },
  {
    id: "nose",
    field: "face",
    detail: true,
    skip: 0.7,
    options: [
      o("straight", "straight nose"),
      o("button", "small button nose"),
      o("roman", "Roman nose", { weight: 0.6 }),
      o("wide", "wide nose"),
      o("upturned", "slightly upturned nose"),
    ],
  },
  {
    id: "lips",
    field: "face",
    detail: true,
    skip: 0.7,
    options: [
      o("full", "full lips"),
      o("medium", "medium lips"),
      o("thin", "thin lips"),
      o("cupid", "defined cupid's bow"),
    ],
  },
  {
    id: "facialHair",
    field: "face",
    skip: 0.2,
    options: [
      o("clean", "clean-shaven", { weight: 3 }),
      o("stubble", "light stubble", { weight: 2, only: "man" }),
      o("short", "short trimmed beard", { weight: 2, only: "man" }),
      o("full", "full beard", { only: "man" }),
      o("moustache", "moustache", { weight: 0.3, only: "man" }),
      o("goatee", "goatee", { weight: 0.3, only: "man" }),
    ],
  },
  {
    id: "hairstyle",
    field: "hair",
    options: [
      o("longStraight", "long straight hair", { weight: 2, only: "woman" }),
      o("longWavy", "long wavy hair", { weight: 3, only: "woman" }),
      o("beachWaves", "shoulder-length beach waves", { weight: 2, only: "woman" }),
      o("bob", "sleek bob", { only: "woman" }),
      o("lob", "long bob", { only: "woman" }),
      o("curtainBangs", "long hair with curtain bangs", { only: "woman" }),
      o("ponytail", "high ponytail", { only: "woman" }),
      o("bun", "messy bun", { only: "woman" }),
      o("braids", "long box braids", { weight: 0.6, only: "woman" }),
      o("curly", "voluminous natural curls"),
      o("afro", "natural afro", { weight: 0.6 }),
      o("pixie", "pixie cut", { weight: 0.5, only: "woman" }),
      o("shortCrop", "short textured crop", { weight: 2, only: "man" }),
      o("fade", "short fade with a textured top", { weight: 2, only: "man" }),
      o("sidePart", "classic side part", { only: "man" }),
      o("quiff", "quiff", { only: "man" }),
      o("buzz", "buzz cut", { weight: 0.6, only: "man" }),
      o("mediumMessy", "medium-length messy hair", { only: "man" }),
      o("manBun", "man bun", { weight: 0.4, only: "man" }),
      o("locs", "shoulder-length locs", { weight: 0.4 }),
      o("bald", "shaved head", { weight: 0.3, only: "man" }),
      o("wolfCut", "shaggy wolf cut", { weight: 0.3 }),
    ],
  },
  {
    id: "hairColor",
    field: "hair",
    options: [
      o("black", "black", { swatch: "hair-black", weight: 2 }),
      o("darkBrown", "dark brown", { swatch: "hair-dark-brown", weight: 3 }),
      o("brown", "medium brown", { swatch: "hair-brown", weight: 2 }),
      o("lightBrown", "light brown", { swatch: "hair-light-brown" }),
      o("dirtyBlonde", "dark blonde", { swatch: "hair-dirty-blonde" }),
      o("blonde", "golden blonde", { swatch: "hair-blonde" }),
      o("platinum", "platinum blonde", { swatch: "hair-platinum", weight: 0.5 }),
      o("auburn", "auburn", { swatch: "hair-auburn", weight: 0.6 }),
      o("ginger", "copper red", { swatch: "hair-ginger", weight: 0.4 }),
      o("grey", "silver grey", { swatch: "hair-grey", weight: 0.3 }),
      o("balayage", "brown with blonde balayage", { swatch: "hair-balayage", weight: 0.6 }),
      o("pastel", "pastel pink dyed", { swatch: "hair-pastel", weight: 0.15 }),
    ],
  },
  {
    id: "build",
    field: "body",
    options: [
      o("slim", "slim build", { weight: 2 }),
      o("athletic", "athletic build", { weight: 2 }),
      o("toned", "toned, fit build", { weight: 2 }),
      o("average", "average build", { weight: 2 }),
      o("curvy", "curvy build", { only: "woman" }),
      o("muscular", "muscular build", { weight: 0.6 }),
      o("broad", "broad-shouldered build", { only: "man" }),
      o("plus", "plus-size build", { weight: 0.5 }),
    ],
  },
  {
    id: "height",
    field: "body",
    skip: 0.4,
    options: [
      o("petite", "petite height"),
      o("average", "average height", { weight: 2 }),
      o("tall", "tall"),
      o("veryTall", "very tall", { weight: 0.3 }),
    ],
  },
  {
    id: "proportions",
    field: "body",
    detail: true,
    skip: 0.7,
    options: [
      o("balanced", "balanced proportions", { weight: 2 }),
      o("longLegs", "long legs"),
      o("hourglass", "hourglass figure", { only: "woman" }),
      o("vShape", "V-shaped torso", { only: "man" }),
      o("broadHips", "broad hips", { only: "woman" }),
    ],
  },
  {
    id: "features",
    field: "features",
    multi: true,
    skip: 0.6,
    options: [
      o("freckles", "light freckles"),
      o("dimples", "dimples when smiling"),
      o("glasses", "wears stylish glasses"),
      o("beautyMark", "small beauty mark"),
      o("noseRing", "small nose ring", { weight: 0.5 }),
      o("earrings", "several ear piercings", { weight: 0.6 }),
      o("tattooArm", "fine-line tattoos on the forearm", { weight: 0.6 }),
      o("sleeve", "full arm sleeve tattoo", { weight: 0.3 }),
      o("gapTeeth", "slight gap between the front teeth", { weight: 0.4 }),
      o("braces", "clear braces", { weight: 0.2 }),
      o("vitiligo", "vitiligo patches on the skin", { weight: 0.2 }),
      o("heterochromia", "heterochromia, one blue and one brown eye", { weight: 0.1 }),
    ],
  },
];

const groupOf = (id: string) => TRAIT_GROUPS.find((g) => g.id === id);

/** Toggles one tile: single-select groups replace, multi-select groups add or remove. */
export function toggleTrait(sel: TraitSelection, group: string, option: string): TraitSelection {
  const g = groupOf(group);
  if (!g) return sel;
  const cur = sel[group] ?? [];
  const next = cur.includes(option)
    ? cur.filter((x) => x !== option)
    : g.multi
      ? [...cur, option]
      : [option];
  const rest = Object.fromEntries(Object.entries(sel).filter(([k]) => k !== group));
  return next.length ? { ...rest, [group]: next } : rest;
}

/** Age texts say "her"; for a man they switch. */
const pronoun = (text: string, sel: TraitSelection) =>
  sel.gender?.[0] === "man" ? text.replace(/\bher\b/g, "his") : text;

/** Readable field text per field; fields without a pick are empty. */
export function composeTraits(sel: TraitSelection): Fields {
  const parts: Record<FieldKey, string[]> = {
    general: [],
    face: [],
    hair: [],
    body: [],
    features: [],
  };
  for (const g of TRAIT_GROUPS) {
    const picked = g.options.filter((x) => sel[g.id]?.includes(x.id));
    if (!picked.length) continue;
    const texts = picked.map((x) => pronoun(x.text, sel));
    if (g.id === "hairColor") parts.hair.push(`${texts.join(", ")} color`);
    else parts[g.field].push(...texts);
  }
  // Age without a gender still needs someone to belong to.
  if (!sel.gender?.length && sel.age?.length) parts.general.unshift("a person");
  const out = {} as Fields;
  for (const k of Object.keys(parts) as FieldKey[]) out[k] = parts[k].join(", ");
  return out;
}

/**
 * Tiles own the part of each field they wrote; the user's own text around it stays. A changed
 * pick replaces that part in place; when the user edited it away, the new part goes in front.
 */
export function applyTraits(fields: Fields, prev: TraitSelection, next: TraitSelection): Fields {
  const before = composeTraits(prev);
  const after = composeTraits(next);
  const out = { ...fields };
  for (const k of Object.keys(after) as FieldKey[]) {
    const old = before[k];
    const now = after[k];
    if (old === now) continue;
    const cur = fields[k];
    if (old && cur.includes(old)) out[k] = tidy(cur.replace(old, now));
    else if (now) out[k] = cur.trim() ? `${now}, ${cur.trim()}` : now;
  }
  return out;
}

const tidy = (s: string) =>
  s
    .replace(/^[\s,;]+|[\s,;]+$/g, "")
    .replace(/,\s*,/g, ",")
    .replace(/\s{2,}/g, " ");

function pickWeighted(options: TraitOption[], rnd: () => number): TraitOption | undefined {
  const total = options.reduce((n, x) => n + (x.weight ?? 1), 0);
  let r = rnd() * total;
  for (const x of options) {
    r -= x.weight ?? 1;
    if (r < 0) return x;
  }
  return options.at(-1);
}

/** A random plausible person, weighted towards generic looks; `rnd` for tests. */
export function shuffleTraits(rnd: () => number = Math.random): TraitSelection {
  const sel: TraitSelection = {};
  const gender = rnd() < 0.5 ? "woman" : "man";
  for (const g of TRAIT_GROUPS) {
    const fits = g.options.filter((x) => !x.only || x.only === gender);
    if (g.id === "gender") {
      sel.gender = [gender];
      continue;
    }
    if (g.id === "facialHair" && gender === "woman") continue;
    if (g.skip && rnd() < g.skip) continue;
    const n = g.multi ? (g.id === "features" ? 1 + Math.floor(rnd() * 2) : 1) : 1;
    const picked: string[] = [];
    for (let i = 0; i < n; i++) {
      const x = pickWeighted(
        fits.filter((f) => !picked.includes(f.id)),
        rnd,
      );
      if (x) picked.push(x.id);
    }
    if (picked.length) sel[g.id] = picked;
  }
  return sel;
}

/** Drops unknown groups and options (a stored draft from an older trait list). */
export function cleanTraits(v: unknown): TraitSelection {
  if (!v || typeof v !== "object") return {};
  const out: TraitSelection = {};
  for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
    const g = groupOf(k);
    if (!g || !Array.isArray(list)) continue;
    const ids = list.filter(
      (x): x is string => typeof x === "string" && g.options.some((o) => o.id === x),
    );
    if (ids.length) out[k] = g.multi ? ids : ids.slice(0, 1);
  }
  return out;
}
