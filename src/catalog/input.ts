import type { CatalogModel, Control, ImageRole } from "./types";

export type Values = Record<string, string | number | boolean | undefined>;

export interface ComposeRequest {
  prompt: string;
  /** Control and Advanced values keyed by the model's field name. */
  values: Values;
  /** Camera preset id; becomes a field value or a prompt snippet. */
  camera?: string;
  /** Filter and style preset ids, appended as router snippets. */
  snippets: string[];
  images: { assetId: string; role: ImageRole }[];
  videos: string[];
  loras: { ref: string; scale: number }[];
}

export const assetRef = (id: string) => `{{asset:${id}}}`;
export const snippetRef = (id: string) => `{{snippet:${id}}}`;

export function controlDefault(c: Control): string | number | boolean | undefined {
  switch (c.kind) {
    case "aspect_ratio":
    case "resolution":
      return c.default ?? c.options[0];
    case "duration":
      return c.options?.[0] ?? c.min;
    case "audio":
      return c.default ?? false;
    default:
      return undefined;
  }
}

export function defaultValues(model: CatalogModel): Values {
  const v: Values = {};
  for (const c of model.controls) if (c.field) v[c.field] = controlDefault(c);
  return v;
}

const many = (list: string[], max: number) => (max === 1 ? list[0] : list);

/** Builds the `input` object for `POST /v1/jobs` from the generic composer state. */
export function buildInput(model: CatalogModel, req: ComposeRequest): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  const camera = model.controls.find((c) => c.kind === "camera");
  const parts = [req.prompt.trim()];
  if (req.camera && camera && !camera.field) parts.push(snippetRef(req.camera));
  parts.push(...req.snippets.map(snippetRef));
  input.prompt = parts.filter(Boolean).join(" ");

  for (const c of model.controls) {
    if (!c.field) continue;
    const v = c.kind === "camera" ? req.camera : (req.values[c.field] ?? controlDefault(c));
    if (v === undefined || v === "") continue;
    input[c.field] = c.kind === "seed" ? Number(v) : v;
  }

  for (const [field, spec] of Object.entries(model.extra)) {
    const v = req.values[field];
    if (v === undefined || v === "") continue;
    input[field] = spec.type === "number" || spec.type === "integer" ? Number(v) : v;
  }

  const { images, videos } = model.media;
  if (images && req.images.length) {
    input[images.field] = many(
      req.images.slice(0, images.max).map((i) => assetRef(i.assetId)),
      images.max,
    );
  }
  if (videos && req.videos.length) {
    input[videos.field] = many(req.videos.slice(0, videos.max).map(assetRef), videos.max);
  }

  const lora = model.lora;
  if (lora && req.loras.length) {
    input[lora.field] = req.loras.slice(0, lora.max).map(({ ref, scale }) => {
      if (lora.itemShape === "url_scale") return { url: ref, scale };
      if (lora.itemShape === "id_scale") return { id: ref, scale };
      return Object.fromEntries(
        Object.entries(lora.template ?? {}).map(([k, tpl]) => [
          k,
          tpl === "{{scale}}" ? scale : tpl.replace("{{url}}", ref).replace("{{id}}", ref),
        ]),
      );
    });
  }
  return input;
}
