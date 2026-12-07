/**
 * Importing a user's ComfyUI workflow (API format) as a template: every scalar node input is a
 * candidate target, `suggest` guesses the usual roles from the graph's wiring, `manifestOf` turns the
 * chosen mapping into a `workflows/<id>.yaml` (config/schemas/workflow.schema.json) that the core
 * validates and saves.
 */
import type { Graph, Link } from "./workflow";

/** Flat fields the import dialog maps; they become Composer controls or Advanced fields. */
export const ROLES = [
  "prompt",
  "negative_prompt",
  "seed",
  "steps",
  "cfg",
  "denoise",
  "sampler_name",
  "scheduler",
  "width",
  "height",
  "length",
  "model",
  "image",
] as const;
export type Role = (typeof ROLES)[number];

export interface Candidate {
  /** `<node>.inputs.<name>` */
  target: string;
  node: string;
  classType: string;
  input: string;
  value: string | number | boolean;
}

const VIDEO_OUT =
  /^(SaveVideo|SaveWEBM|VHS_VideoCombine|SaveAnimatedWEBP|SaveAnimatedPNG|CreateVideo)$/;
const isLink = (v: unknown): v is Link =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "number";

const byId = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b);

/** Every scalar input of every node, in node order. */
export function candidates(graph: Graph): Candidate[] {
  return Object.keys(graph)
    .sort(byId)
    .flatMap((node) => {
      const n = graph[node];
      if (!n) return [];
      return Object.entries(n.inputs).flatMap(([input, value]) =>
        typeof value === "string" || typeof value === "number" || typeof value === "boolean"
          ? [{ target: `${node}.inputs.${input}`, node, classType: n.class_type, input, value }]
          : [],
      );
    });
}

/** The text input a conditioning link comes from, through guidance or zero-out nodes. */
function textOf(graph: Graph, link: unknown): string | undefined {
  let at = link;
  for (let hop = 0; hop < 6 && isLink(at); hop++) {
    const node = graph[at[0]];
    if (!node || node.class_type === "ConditioningZeroOut") return undefined;
    if (typeof node.inputs.text === "string") return `${at[0]}.inputs.text`;
    at = node.inputs.conditioning ?? node.inputs.positive;
  }
  return undefined;
}

export interface Suggestion {
  mapping: Partial<Record<Role, string>>;
  lora: { model: Link; clip?: Link } | null;
  modality: "image" | "video";
  /** The graph has an output node at all (SaveImage, SaveVideo, …). */
  hasOutput: boolean;
}

/** Guesses the usual roles: prompts through the sampler's conditioning, sampler settings, size, model file, LoadImage. */
export function suggest(graph: Graph): Suggestion {
  const ids = Object.keys(graph).sort(byId);
  const find = (re: RegExp) => ids.find((id) => re.test(graph[id]?.class_type ?? ""));
  const at = (id: string | undefined, input: string) =>
    id !== undefined && graph[id]?.inputs[input] !== undefined && !isLink(graph[id]?.inputs[input])
      ? `${id}.inputs.${input}`
      : undefined;
  const mapping: Suggestion["mapping"] = {};
  const sampler = find(/^KSampler(Advanced)?$/);
  const s = sampler ? graph[sampler] : undefined;
  if (s) {
    mapping.prompt = textOf(graph, s.inputs.positive);
    mapping.negative_prompt = textOf(graph, s.inputs.negative);
    mapping.seed = at(sampler, "seed") ?? at(sampler, "noise_seed");
    for (const k of ["steps", "cfg", "denoise", "sampler_name", "scheduler"] as const)
      mapping[k] = at(sampler, k);
  }
  mapping.prompt ??= candidates(graph).find(
    (c) => c.classType.startsWith("CLIPTextEncode") && c.input === "text",
  )?.target;
  const sized = ids.find((id) => at(id, "width") && at(id, "height"));
  mapping.width = at(sized, "width");
  mapping.height = at(sized, "height");
  mapping.length = at(
    ids.find((id) => at(id, "length")),
    "length",
  );
  mapping.model = candidates(graph).find((c) => /^(ckpt_name|unet_name)$/.test(c.input))?.target;
  mapping.image = at(find(/^LoadImage$/), "image");
  const found = Object.fromEntries(
    Object.entries(mapping).filter(([, v]) => v !== undefined),
  ) as Suggestion["mapping"];

  const ckpt = find(/^CheckpointLoader/);
  const unet = find(/^UNETLoader$/);
  const lora = ckpt
    ? { model: [ckpt, 0] as Link, clip: [ckpt, 1] as Link }
    : unet
      ? { model: [unet, 0] as Link }
      : null;
  const classes = ids.map((id) => graph[id]?.class_type ?? "");
  return {
    mapping: found,
    lora,
    modality: classes.some((c) => VIDEO_OUT.test(c)) ? "video" : "image",
    hasOutput: classes.some((c) => /^(Save|VHS_VideoCombine)/.test(c)),
  };
}

/** The template manifest for a mapping; `model` keeps the input's own name (`ckpt_name`, `unet_name`). */
export function manifestOf(opts: {
  name: string;
  family?: string;
  modality: "image" | "video";
  mapping: Partial<Record<Role, string>>;
  lora: Suggestion["lora"];
}): Record<string, unknown> {
  const { mapping } = opts;
  const inputs: Record<string, { to: string }> = {};
  for (const role of ROLES) {
    const to = mapping[role];
    if (!to || role === "image") continue;
    const field = role === "model" ? (to.split(".inputs.")[1] ?? "model") : role;
    inputs[field] = { to };
  }
  const image = mapping.image;
  const video = opts.modality === "video";
  return {
    name: opts.name.trim(),
    modality: opts.modality,
    tasks: [video ? (image ? "i2v" : "t2v") : image ? "edit" : "t2i"],
    ...(opts.family?.trim() ? { family: opts.family.trim() } : {}),
    inputs,
    ...(image
      ? {
          media: {
            [video ? "start_image" : "image"]: { to: image, role: video ? "first" : "reference" },
          },
        }
      : {}),
    ...(opts.lora ? { lora: { ...opts.lora, max: 4 } } : {}),
  };
}
