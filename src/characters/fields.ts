/** Prompt fields of a character, in the order they are composed into the generation prompt. */
export const FIELDS = ["general", "face", "hair", "body", "features"] as const;
export type FieldKey = (typeof FIELDS)[number];
export type Fields = Record<FieldKey, string>;

export interface Outfit {
  name: string;
  prompt: string;
}

export interface CharacterSpec {
  fields: Fields;
  outfits: Outfit[];
  /** Short phrase the Composer appends to the prompt; empty: derived from the fields (`phrase.ts`). */
  phrase?: string;
}

const PHRASE = "Prompt phrase";

export const OUTFIT_SIDES = ["front", "side", "back"] as const;
export type OutfitSide = (typeof OUTFIT_SIDES)[number];

/** Line labels in the stored description; also the names the prompt AI sees. */
const LABEL: Record<FieldKey, string> = {
  general: "General",
  face: "Face",
  hair: "Hair",
  body: "Body",
  features: "Distinctive features",
};

export const emptyFields = (): Fields => ({
  general: "",
  face: "",
  hair: "",
  body: "",
  features: "",
});

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Outfit names end up in image views (`outfit:<name>:front`) and description labels. */
export const outfitName = (s: string) => oneLine(s.replace(/:/g, " "));

/**
 * The stored description: one `Label: text` line per filled field and outfit. Readable as is (it also
 * becomes the router reference's description) and parsed back by `parseCharacter`.
 */
export function serializeCharacter(spec: CharacterSpec): string {
  const lines = FIELDS.filter((k) => spec.fields[k].trim()).map(
    (k) => `${LABEL[k]}: ${oneLine(spec.fields[k])}`,
  );
  if (spec.phrase?.trim()) lines.push(`${PHRASE}: ${oneLine(spec.phrase)}`);
  for (const o of spec.outfits)
    if (outfitName(o.name)) lines.push(`Outfit ${outfitName(o.name)}: ${oneLine(o.prompt)}`);
  return lines.join("\n");
}

const LINE = new RegExp(
  `^(${[...Object.values(LABEL), PHRASE].join("|")}|Outfit ([^:]+)):[ \\t]?(.*)$`,
);

/** Parses a stored description. Text without labels (characters saved before the fields) goes to General. */
export function parseCharacter(description: string): CharacterSpec {
  const fields = emptyFields();
  const outfits: Outfit[] = [];
  const loose: string[] = [];
  let phrase = "";
  for (const line of description.split("\n")) {
    const m = LINE.exec(line.trim());
    if (!m) {
      if (line.trim()) loose.push(line.trim());
      continue;
    }
    if (m[2]) {
      outfits.push({ name: m[2].trim(), prompt: m[3] ?? "" });
      continue;
    }
    if (m[1] === PHRASE) phrase = m[3] ?? "";
    const key = FIELDS.find((k) => LABEL[k] === m[1]);
    if (key) fields[key] = m[3] ?? "";
  }
  if (loose.length) fields.general = [...loose, fields.general].filter(Boolean).join(" ");
  return phrase ? { fields, outfits, phrase } : { fields, outfits };
}

const bare = (s: string) => oneLine(s).replace(/[.;,]+$/, "");

/**
 * Who the generation prompt shows: General leads (age, ethnicity, vibe), the other fields follow
 * labelled. With only General filled this is that text, so older prompts stay unchanged.
 */
export function characterText(fields: Fields): string {
  const lead = bare(fields.general) || "a person";
  const rest = FIELDS.filter((k) => k !== "general" && bare(fields[k])).map(
    (k) => `${LABEL[k].toLowerCase()}: ${bare(fields[k])}`,
  );
  return [lead, ...rest].join("; ");
}

/** The fields as the prompt AI sees them: labelled lines, empty ones marked. */
export function fieldsForAi(fields: Fields, skip?: FieldKey): string {
  return FIELDS.filter((k) => k !== skip)
    .map((k) => `${LABEL[k]}: ${oneLine(fields[k]) || "(empty)"}`)
    .join("\n");
}

export const fieldLabel = (k: FieldKey | "outfit") => (k === "outfit" ? "Outfit" : LABEL[k]);

/** Inserts a picked suggestion: replaces an empty field, else appends. */
export const insertSuggestion = (current: string, s: string) => {
  const c = current.trim().replace(/[,;]+$/, "");
  return c ? `${c}, ${s.trim()}` : s.trim();
};

/** Short alternatives for one field, one per line; bullets, numbering and quotes stripped. */
export function parseFieldSuggestions(text: string, max = 4): string[] {
  const out = text
    .split("\n")
    .map((l) =>
      l
        .replace(/\*\*/g, "")
        .trim()
        .replace(/^([-*•]|\d+[.)])\s*/, "")
        .replace(/^["“']|["”']$/g, "")
        .trim(),
    )
    .filter((l) => l && l.length <= 300 && !/:$/.test(l));
  return [...new Set(out)].slice(0, max);
}

/** First JSON value of the given kind in a model answer (code fences and chatter around it are ignored). */
function firstJson(text: string, open: "{" | "["): unknown {
  const close = open === "{" ? "}" : "]";
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function pickFields(o: unknown): Partial<Fields> {
  if (!o || typeof o !== "object") return {};
  const rec = o as Record<string, unknown>;
  const out: Partial<Fields> = {};
  for (const k of FIELDS) {
    const v = rec[k] ?? rec[LABEL[k]] ?? rec[LABEL[k].toLowerCase()];
    if (typeof v === "string" && v.trim()) out[k] = oneLine(v);
  }
  return out;
}

/** Expand's answer: a JSON object per field. Anything else lands in General as plain text. */
export function parseExpand(text: string): Partial<Fields> {
  const picked = pickFields(firstJson(text, "{"));
  if (Object.keys(picked).length) return picked;
  const plain = oneLine(text.replace(/```\w*/g, ""));
  return plain ? { general: plain } : {};
}

export interface CharacterIdea {
  name: string;
  fields: Partial<Fields>;
}

/** Suggest characters: a JSON array of `{name, general, face, …}`; `Name: description` lines as fallback. */
export function parseIdeas(text: string): CharacterIdea[] {
  const arr = firstJson(text, "[");
  if (Array.isArray(arr)) {
    const ideas = arr
      .map((o) => ({
        name: typeof o?.name === "string" ? oneLine(o.name) : "",
        fields: pickFields(o),
      }))
      .filter((i) => i.name && Object.keys(i.fields).length);
    if (ideas.length) return ideas;
  }
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^[-*\d.)\s]+/, ""))
    .filter((l) => !/^["{}[\]]/.test(l))
    .map((l): CharacterIdea | null => {
      const i = l.indexOf(":");
      return i > 0 && i < 40
        ? {
            name: l.slice(0, i).trim().replace(/\*/g, ""),
            fields: { general: l.slice(i + 1).trim() },
          }
        : null;
    })
    .filter((x): x is CharacterIdea => !!x && !!x.fields.general);
}

/** Image view of an outfit shot, stored in `character_images.view`. */
export const outfitView = (name: string, side: OutfitSide) => `outfit:${outfitName(name)}:${side}`;

export function parseOutfitView(view: string): { name: string; side: OutfitSide } | null {
  const m = /^outfit:(.+):(front|side|back)$/.exec(view);
  return m?.[1] && m[2] ? { name: m[1], side: m[2] as OutfitSide } : null;
}
