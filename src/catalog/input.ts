import { cameraValue } from "../presets/presets";
import type { CatalogModel, Control, ImageRole, MediaSlot } from "./types";
import { renderWorkflow } from "./workflow";

export type Values = Record<string, string | number | boolean | undefined>;

export interface ComposeRequest {
  prompt: string;
  /** Control and Advanced values keyed by the model's field name. */
  values: Values;
  /** Camera preset (snippet name): the model's camera field when a value matches, else a prompt snippet. */
  camera?: string;
  /** Filter and style presets (snippet names), appended as router snippets. */
  snippets: string[];
  /** `field` picks the slot; without it the first slot offering the role (or the first slot) is used. */
  images: { assetId: string; role: ImageRole; field?: string }[];
  videos: string[];
  /** Asset id of the painted mask (`media.mask`). */
  mask?: string;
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

/** Whether a control takes `v` (an option it lists, a duration in range). */
function accepts(c: Control, v: string | number | boolean): boolean {
  switch (c.kind) {
    case "aspect_ratio":
    case "resolution":
      return c.options.includes(String(v));
    case "duration": {
      const n = Number(v);
      return n >= c.min && n <= c.max && (!c.options || c.options.includes(n));
    }
    case "audio":
      return typeof v === "boolean";
    default:
      return true;
  }
}

/**
 * Values after switching from one provider's offer of a model to another's: each common control's
 * value moves to the new provider's field when it accepts it, Advanced fields stay where the new
 * offer has them, everything else takes the new offer's default.
 */
export function carryValues(
  values: Values,
  from: CatalogModel | undefined,
  to: CatalogModel,
): Values {
  const out: Values = { ...defaultValues(to) };
  for (const [k, v] of Object.entries(values)) if (k in to.extra) out[k] = v;
  for (const c of to.controls) {
    const old = from?.controls.find((x) => x.kind === c.kind)?.field ?? c.field;
    const v = old === undefined ? undefined : values[old];
    if (c.field && v !== undefined && accepts(c, v)) out[c.field] = v;
  }
  return out;
}

/** Fills `{{name}}` placeholders in an item template's strings. */
function fill(v: unknown, vars: Record<string, string>): unknown {
  return typeof v === "string"
    ? v.replace(/\{\{(url|role|text)\}\}/g, (m, k: string) => vars[k] ?? m)
    : Array.isArray(v)
      ? v.map((x) => fill(x, vars))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)]))
        : v;
}

/** Fills the slot's item template (`{{url}}`, `{{role}}`) or returns the bare reference. */
function itemOf(slot: MediaSlot, ref: string, role?: ImageRole): unknown {
  if (slot.item === undefined) return ref;
  const roleValue = role ? (slot.roleValues?.[role] ?? role) : "";
  return fill(slot.item, { url: ref, role: roleValue });
}

function putMedia(
  input: Record<string, unknown>,
  slots: MediaSlot[] | undefined,
  refs: { ref: string; role?: ImageRole; field?: string }[],
) {
  const grouped = new Map<MediaSlot, unknown[]>();
  for (const r of refs) {
    const slot =
      slots?.find((s) => s.field === r.field) ??
      (r.field
        ? undefined
        : (slots?.find((s) => r.role && s.roles?.includes(r.role)) ?? slots?.[0]));
    if (!slot) continue;
    const list = grouped.get(slot) ?? [];
    if (list.length < slot.max) list.push(itemOf(slot, r.ref, r.role));
    grouped.set(slot, list);
  }
  for (const [slot, list] of grouped) {
    const prev = input[slot.field];
    input[slot.field] = Array.isArray(prev)
      ? [...(prev as unknown[]), ...list]
      : slot.list || slot.max > 1
        ? list
        : list[0];
  }
}

/** Builds the `input` object for `POST /v1/jobs` from the generic composer state. */
export function buildInput(model: CatalogModel, req: ComposeRequest): Record<string, unknown> {
  const input: Record<string, unknown> = { ...model.fixed };
  const cam = req.camera ? cameraValue(model, { name: req.camera }) : null;
  const parts = [req.prompt.trim()];
  if (req.camera && !cam) parts.push(snippetRef(req.camera));
  parts.push(...req.snippets.map(snippetRef));
  const promptField = model.promptField === undefined ? "prompt" : model.promptField;
  const text = parts.filter(Boolean).join(" ");
  if (model.promptItem) input[model.promptItem.field] = [fill(model.promptItem.item, { text })];
  else if (promptField) input[promptField] = text;

  for (const c of model.controls) {
    if (!c.field) continue;
    const v = c.kind === "camera" ? cam?.value : (req.values[c.field] ?? controlDefault(c));
    if (v === undefined || v === "") continue;
    input[c.field] = c.kind === "seed" ? Number(v) : v;
  }

  for (const [field, spec] of Object.entries(model.extra)) {
    // A required field the user left empty gets its schema default (the API rejects it missing).
    const set = req.values[field];
    const v =
      set === undefined || set === ""
        ? model.required?.includes(field)
          ? spec.default
          : undefined
        : set;
    if (v === undefined || v === "") continue;
    input[field] =
      spec.type === "number" || spec.type === "integer"
        ? Number(v)
        : spec.type === "json" && typeof v === "string"
          ? JSON.parse(v)
          : v;
  }

  putMedia(
    input,
    model.media.images,
    req.images.map((i) => ({ ref: assetRef(i.assetId), role: i.role, field: i.field })),
  );
  putMedia(
    input,
    model.media.videos,
    req.videos.map((id) => ({ ref: assetRef(id) })),
  );

  if (req.mask && model.media.mask) input[model.media.mask.field] = assetRef(req.mask);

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
  return model.workflow ? renderWorkflow(model.workflow, input) : nest(input);
}

/** Expands dotted field names into nested objects (`parameters.duration`), digits into arrays. */
export function nest(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) {
    const path = k.split(".");
    const last = path.pop() ?? k;
    let at: Record<string, unknown> = out;
    path.forEach((seg, i) => {
      const next = /^\d+$/.test(path[i + 1] ?? last) ? [] : {};
      at = (at[seg] ??= next) as Record<string, unknown>;
    });
    at[last] = v;
  }
  return out;
}

/** A field of a built input by its (possibly dotted) name. */
export const fieldOf = (input: Record<string, unknown>, k: string): unknown =>
  k in input
    ? input[k]
    : k
        .split(".")
        .reduce<unknown>(
          (v, s) => (v && typeof v === "object" ? (v as never)[s] : undefined),
          input,
        );
