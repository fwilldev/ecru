/**
 * The window's part of Ecru's MCP server (src-tauri/src/mcp_tools.rs): the core asks over the
 * `mcp-bridge` event for what only the frontend knows (catalog models, the Composer's input and
 * estimate, characters, the ledger's local-day sums) and gets the answer through `mcp_bridge_reply`.
 * Everything goes through the same helpers the Composer uses; nothing here is MCP-specific logic
 * except the argument mapping.
 */
import { loadIntel, modelIntel } from "../../catalog/intel";
import { buildInput, defaultValues, type Values } from "../../catalog/input";
import { cheapestFirst, estimateCost } from "../../catalog/price";
import { doesTask, refinerOf } from "../../catalog/refiner";
import type { CatalogModel, Control, ImageRole, Task } from "../../catalog/types";
import { characterOutfits, fillFromCharacter, maxRefs } from "../../characters/characters";
import { parseCharacter } from "../../characters/fields";
import { withCharacter } from "../../characters/phrase";
import { applyCharacterStep, findCharacter, type CharacterStepArgs } from "../../characters/step";
import {
  characterSave,
  mcpBridgeReply,
  onMcpBridge,
  settingsGet,
  type Character,
  type JobRequest,
  type LibraryItem,
  type McpBridgeCall,
} from "../../core";
import { offerKey } from "../../data/catalog";
import { defaultModel } from "../../data/defaults";
import {
  actions,
  catalogOf,
  getState,
  live,
  phraseFor,
  promptRequired,
  slotsOf,
  spendOf,
  type ComposerState,
} from "../../data/store";
import { spendSummary } from "../../data/spend";
import { characterTag } from "../../data/trash";
import { loraRef } from "../../loras/loras";
import {
  GENERATOR_PROMPT,
  hiresLoras,
  hiresPrompt,
  reachableHeight,
  refineValues,
  resolved,
  sizeInput,
  targetSize,
} from "../hires/hires";
import { sourceOf } from "../hires/run";
import { hiresState } from "../hires/state";
import { askConfirm } from "./confirm";
import { markFinished } from "../../components/motion";
import { toAsset } from "../../data/live";
import { invoke } from "@tauri-apps/api/core";
import {
  previewDesign,
  renderLocalEdit,
  renderVideoLayers,
  type LocalOp,
} from "../editor/localEdit";
import { fontInfo, reloadFonts } from "../editor/fonts";
import { saveEdit } from "../editor/save";
import { fullOf } from "../references/common";
import type { ChatOp, StepArgs } from "../editor/chat";

export const MCP_TASKS = {
  "text-to-image": "t2i",
  "image-to-image": "edit",
  "text-to-video": "t2v",
  "image-to-video": "i2v",
  upscale: "upscale",
  // Only the chat's tool schema offers these; the public MCP schema keeps the five above.
  hires: "hires",
  "remove-background": "bg_remove",
} as const satisfies Record<string, Task>;
export type McpTask = keyof typeof MCP_TASKS;

const taskName = (t: Task): McpTask | undefined =>
  (Object.keys(MCP_TASKS) as McpTask[]).find((k) => MCP_TASKS[k] === t);

/** Tasks that start from an input image (the Composer's `needsInput` blocker). */
const NEEDS_INPUT: Task[] = ["edit", "i2v", "upscale", "bg_remove", "hires"];

const control = <K extends Control["kind"]>(m: CatalogModel, kind: K) =>
  m.controls.find((c): c is Extract<Control, { kind: K }> => c.kind === kind);

/** What list_models shows of a model: everything a client needs to call generate with it. */
export function modelInfo(m: CatalogModel) {
  const duration = control(m, "duration");
  const intel = modelIntel(m);
  return {
    id: offerKey(m),
    name: m.name,
    provider: m.provider,
    family: m.family ?? null,
    modality: m.modality,
    tasks: m.tasks.map(taskName).filter(Boolean),
    content: m.content,
    price: m.priceHint ? { usd: m.priceHint.usd, unit: m.priceHint.unit } : null,
    aspectRatios: control(m, "aspect_ratio")?.options ?? null,
    resolutions: control(m, "resolution")?.options ?? null,
    duration: duration
      ? { min: duration.min, max: duration.max, options: duration.options ?? null }
      : null,
    seed: !!control(m, "seed"),
    negativePrompt: !!control(m, "negative"),
    maxReferences: maxRefs(m),
    elo: intel.elo
      ? {
          board: intel.elo.board,
          value: intel.elo.value,
          ci95: intel.elo.ci95,
          rank: intel.elo.rank,
          // Arena ranked only this named variant; the offer may score differently.
          upTo: intel.elo.upTo ?? null,
        }
      : null,
    tags: intel.tags,
    // Hires: a denoise/strength control (a real refine pass); without one it is an edit refine.
    strength: !!refinerOf(m),
  };
}

export interface ListArgs {
  task?: McpTask;
  provider?: string;
  query?: string;
  limit?: number;
}

/** The usable catalog (keys set, "Hide explicit models" applied), filtered, cheapest first. */
export function listModels(catalog: CatalogModel[], a: ListArgs) {
  const words = (a.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const list = catalog.filter((m) => {
    if (a.task && !doesTask(m, MCP_TASKS[a.task])) return false;
    if (a.provider && m.provider.toLowerCase() !== a.provider.toLowerCase()) return false;
    const hay = `${m.name} ${m.model} ${m.provider} ${m.family ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return {
    total: list.length,
    models: cheapestFirst(list)
      .slice(0, a.limit ?? 30)
      .map(modelInfo),
  };
}

export interface PlanArgs {
  prompt?: string;
  model?: string;
  task?: McpTask;
  aspect_ratio?: string;
  /** Templates: the format's ratio; the model's nearest ratio is used, none when it has no setting. */
  aspect_hint?: string;
  resolution?: string;
  duration?: number;
  negative_prompt?: string;
  seed?: number;
  count?: number;
  references?: string[];
  character?: string;
  outfit?: string;
  project?: string;
  tags?: string[];
}

export interface PlanContext {
  catalog: CatalogModel[];
  characters: Character[];
  /** The Composer's current offer (`provider:model`), i.e. the model last used there. */
  lastOffer: string | null;
  settings: Record<string, string>;
  project: string | null;
  phrase: (ch: Character, outfit: string | undefined) => NonNullable<ComposerState["phrase"]>;
}

export interface Plan {
  model: CatalogModel;
  request: JobRequest;
  count: number;
  tags: string[];
}

/**
 * `auto`: the Composer's model when it does the task (the user's latest choice), else the
 * provider default from Settings › Providers, else the cheapest model for the task (unpriced ones last).
 */
export function autoModel(task: Task, ctx: PlanContext): CatalogModel | undefined {
  const fits = ctx.catalog.filter((m) => doesTask(m, task));
  const last = fits.find((m) => offerKey(m) === ctx.lastOffer);
  if (last) return last;
  const modality = task === "t2v" || task === "i2v" ? "video" : "image";
  const providers = [...new Set(fits.map((m) => m.provider))];
  return defaultModel(fits, ctx.settings, providers, modality) ?? cheapestFirst(fits)[0];
}

const ratio = (s: string) => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[:x]\s*(\d+(?:\.\d+)?)\s*$/i.exec(s);
  return m ? Number(m[1]) / Number(m[2]) : NaN;
};

/** The option closest to the ratio `want` (`4:5`); undefined when no option is a ratio. */
export function nearestAspect(options: string[], want: string): string | undefined {
  const w = ratio(want);
  if (!Number.isFinite(w) || w <= 0) return undefined;
  let best: string | undefined;
  let gap = Infinity;
  for (const o of options) {
    const r = ratio(o);
    if (!Number.isFinite(r) || r <= 0) continue;
    const d = Math.abs(Math.log(r / w));
    if (d < gap) [best, gap] = [o, d];
  }
  return best;
}

const norm = (v: string) => v.replace(/\s+/g, "").replace(/x/gi, ":").toLowerCase();

/** The model's value for a requested option (`16:9` also matches `16x9`), or an error. */
function option(m: CatalogModel, label: string, options: string[], asked: string): string {
  const hit = options.find((o) => o === asked) ?? options.find((o) => norm(o) === norm(asked));
  if (!hit) throw new Error(`${m.name} takes ${label} ${options.join(", ")}, not ${asked}`);
  return hit;
}

/** The Composer's request for MCP arguments; throws with a message the AI client can act on. */
export function planGenerate(a: PlanArgs, ctx: PlanContext): Plan {
  const refs = a.references ?? [];
  const ch = a.character
    ? ctx.characters.find((c) => c.name.toLowerCase() === a.character?.toLowerCase())
    : undefined;
  if (a.character && !ch) throw new Error(`unknown character ${a.character}; see list_characters`);
  const fromImage = refs.length > 0 || !!ch;

  let model: CatalogModel | undefined;
  let task: Task;
  if (a.model && a.model !== "auto") {
    model = ctx.catalog.find((m) => offerKey(m) === a.model);
    if (!model)
      throw new Error(
        `model ${a.model} is not available (no key, hidden, or unknown); see list_models`,
      );
    const video = model.modality === "video";
    task = a.task
      ? MCP_TASKS[a.task]
      : video
        ? fromImage
          ? "i2v"
          : "t2v"
        : fromImage
          ? "edit"
          : "t2i";
    if (!doesTask(model, task))
      throw new Error(`${model.name} cannot do ${taskName(task) ?? task}`);
  } else {
    task = a.task ? MCP_TASKS[a.task] : fromImage ? "edit" : "t2i";
    // Hires: the refiner remembered from the Hires dialog, else the usual automatic choice.
    const refiner =
      task === "hires"
        ? resolved(hiresState().settings, ctx.catalog, { width: 1152, height: 1536 }).refiner
        : "";
    model = ctx.catalog.find((m) => refiner && offerKey(m) === refiner) ?? autoModel(task, ctx);
    if (!model) throw new Error(`no model for ${taskName(task) ?? task}; see list_models`);
  }

  let outfit: string | undefined;
  if (a.outfit) {
    if (!ch) throw new Error("an outfit needs a character");
    outfit = characterOutfits(ch).find(
      (o) => o.name.toLowerCase() === a.outfit?.toLowerCase(),
    )?.name;
    if (!outfit) throw new Error(`${ch.name} has no outfit ${a.outfit}; see list_characters`);
  }

  // References fill the image slots in order; a character fills the slots left empty.
  const slots = slotsOf(model, task).filter((s) => s.role !== "video");
  const usable = slots.filter((s) => s.role !== "mask");
  if (refs.length > usable.length)
    throw new Error(`${model.name} takes at most ${usable.length} reference images`);
  const filled: (string | null)[] = slots.map(() => null);
  let next = 0;
  slots.forEach((s, i) => {
    if (s.role !== "mask" && next < refs.length) filled[i] = refs[next++] ?? null;
  });
  if (ch) {
    const fromSet = fillFromCharacter(slots, ch.images, task, [], outfit);
    fromSet.forEach((id, i) => {
      if (!filled[i] && id && !filled.includes(id)) filled[i] = id;
    });
  }
  if (NEEDS_INPUT.includes(task) && !filled.some(Boolean))
    throw new Error(`${taskName(task) ?? task} needs at least one image in references`);
  const maskAt = slots.findIndex((s) => s.role === "mask");
  if (maskAt >= 0 && model.media.mask?.required)
    throw new Error(`${model.name} needs a painted mask, which MCP cannot send`);

  const values: Values = { ...defaultValues(model) };
  const set = (kind: Control["kind"], what: string, v: string | number | undefined) => {
    if (v === undefined) return;
    const c = model.controls.find((x) => x.kind === kind);
    if (!c?.field) throw new Error(`${model.name} has no ${what} setting`);
    if (c.kind === "aspect_ratio" || c.kind === "resolution")
      values[c.field] = option(model, what, c.options, String(v));
    else if (c.kind === "duration") {
      const n = Number(v);
      if (n < c.min || n > c.max || (c.options && !c.options.includes(n)))
        throw new Error(
          `${model.name} takes ${c.options ? c.options.join(", ") : `${c.min} to ${c.max}`} seconds, not ${n}`,
        );
      values[c.field] = n;
    } else values[c.field] = v;
  };
  set("aspect_ratio", "aspect ratio", a.aspect_ratio);
  const aspect = model.controls.find((x) => x.kind === "aspect_ratio");
  if (!a.aspect_ratio && a.aspect_hint && aspect?.kind === "aspect_ratio" && aspect.field) {
    const near = nearestAspect(aspect.options, a.aspect_hint);
    if (near) values[aspect.field] = near;
  }
  set("resolution", "resolution", a.resolution);
  set("duration", "duration", a.duration);
  set("seed", "seed", a.seed);
  set("negative", "negative prompt", a.negative_prompt);

  // Hires: the remembered size and denoise, on the size of the first reference.
  const source =
    task === "hires" ? getState().assets.find((x) => x.id === filled.find(Boolean)) : undefined;
  if (source) Object.assign(values, refineValues(model, hiresState().settings, sourceOf(source)));

  let prompt = (a.prompt ?? "").trim();
  // A model without a strength refines as an edit with the fixed instruction (generator refine).
  const editRefine = !!source && !model.workflow && !refinerOf(model);
  if (source && !prompt)
    prompt = editRefine
      ? hiresState().settings.genPrompt?.trim() || GENERATOR_PROMPT
      : hiresPrompt(hiresState().settings, sourceOf(source));
  if (ch) {
    const p = ctx.phrase(ch, outfit);
    prompt = withCharacter(prompt, p.on ? p.text : "", p.wearOn ? (p.wear ?? "") : "");
  }
  if (!prompt && promptRequired(model, task)) throw new Error(`${model.name} needs a prompt`);

  const images: { assetId: string; role: ImageRole; field: string }[] = [];
  slots.forEach((s, i) => {
    const id = filled[i];
    if (id && s.role !== "mask" && s.role !== "video")
      images.push({ assetId: id, role: s.role, field: s.field });
  });
  const loras = source && !editRefine ? hiresLoras(hiresState().settings, sourceOf(source)) : [];
  const input = buildInput(model, {
    prompt,
    values,
    snippets: [],
    images,
    videos: [],
    loras: model.lora ? loras.map((l) => ({ ref: loraRef(l.id), scale: l.scale })) : [],
  });
  if (source && !model.workflow && !editRefine) {
    const [w, h] = targetSize(
      source.width,
      source.height,
      reachableHeight(model, source, hiresState().settings.height),
    );
    sizeInput(model, input, w, h);
  }
  const tags = [...(ch ? [characterTag(ch.name)] : []), ...(a.tags ?? [])]
    .map((t) => t.trim().split(/\s+/).join("-"))
    .filter((t, i, all) => t && all.indexOf(t) === i);
  return {
    model,
    count: Math.min(4, Math.max(1, a.count ?? 1)),
    tags,
    request: {
      provider: model.provider,
      model: model.model,
      input,
      estimatedCostUsd: estimateCost(model, input, 1)?.totalUsd ?? null,
      project: a.project?.trim() || ctx.project,
      threads: images.map((i) => ({
        sourceAssetId: i.assetId,
        role: i.role,
        slotField: i.field,
      })),
      loras: model.lora ? loras.map((l) => ({ loraId: l.id, name: l.name, scale: l.scale })) : [],
    },
  };
}

/** Characters as list_characters shows them; `fields`, `phrase` and outfit `sides` are for editing. */
export function characterList(characters: Character[]) {
  return {
    characters: characters.map((c) => {
      const spec = parseCharacter(c.description);
      return {
        name: c.name,
        description: c.description.slice(0, 600),
        fields: spec.fields,
        phrase: spec.phrase ?? "",
        outfits: characterOutfits(c).map((o) => ({
          name: o.name,
          prompt: o.prompt,
          assetIds: o.images.map((i) => i.assetId),
          sides: Object.fromEntries(o.images.map((i) => [i.side, i.assetId])),
        })),
        images: c.images.map((i) => ({ view: i.view, assetId: i.assetId })),
      };
    }),
  };
}

/** The catalog may still be loading right after start. */
async function readyCatalog(): Promise<CatalogModel[]> {
  for (let i = 0; i < 150 && ["idle", "loading"].includes(getState().catalogState); i++)
    await new Promise((r) => setTimeout(r, 200));
  return catalogOf(getState());
}

async function context(): Promise<PlanContext> {
  const s = getState();
  return {
    catalog: await readyCatalog(),
    characters: getState().characters,
    lastOffer: s.composer.offer || null,
    settings: (await settingsGet().catch(() => null)) ?? {},
    project: getState().project,
    phrase: phraseFor,
  };
}

async function answer(op: string, args: Record<string, unknown>): Promise<unknown> {
  switch (op) {
    case "list_models":
      await loadIntel();
      return listModels(await readyCatalog(), args as ListArgs);
    case "list_characters":
      return characterList(getState().characters);
    case "prepare_generate": {
      const plan = planGenerate(args as PlanArgs, await context());
      // The provider's free quote when it has one, as in the Composer; else the catalog price.
      const quoted = await live.quote(plan.model, plan.request.input).catch(() => null);
      const estimate = quoted ?? plan.request.estimatedCostUsd;
      return {
        request: { ...plan.request, estimatedCostUsd: estimate },
        count: plan.count,
        tags: plan.tags,
        model: { id: offerKey(plan.model), name: plan.model.name, content: plan.model.content },
        floor: quoted === null && !!estimateCost(plan.model, plan.request.input, 1)?.floor,
        priceSource: quoted !== null ? "quote" : estimate !== null ? "catalog" : null,
      };
    }
    case "spend_status":
      return spendSummary(spendOf(getState()), new Date());
    case "confirm":
      return { approved: await askConfirm(args) };
    case "local_edit":
      return localEdit(args as unknown as LocalEditArgs);
    case "preview_design":
      return preview(args as unknown as PreviewArgs);
    case "character":
      return saveCharacterStep(args as unknown as CharacterStepArgs);
    case "editor_step":
      return import("../editor/chat").then((m) => m.editorStep(args as unknown as StepArgs));
    case "editor_quote":
      return import("../editor/chat").then((m) =>
        m.editorQuote(String(args.source ?? ""), (args.ops ?? []) as ChatOp[]),
      );
    case "editor_get":
      return import("../editor/chat").then((m) => m.editorGet(String(args.asset_id ?? "")));
    case "editor_preview":
      return import("../editor/chat").then((m) =>
        m.editorPreview(
          String(args.asset_id ?? ""),
          (args.ops ?? []) as ChatOp[],
          Number(args.max ?? 768),
        ),
      );
    default:
      throw new Error(`unknown bridge op ${op}`);
  }
}

export interface LocalEditArgs {
  source: string;
  ops: LocalOp[];
  project: string | null;
  name: string;
  /** The design version this one revises (an `edit` thread, slot `revision`). */
  revisionOf?: string | null;
}

interface PreviewArgs {
  source: string;
  ops: LocalOp[];
  max: number;
}

/** Fonts the core just installed from the catalog are not in the window's list yet. */
async function knowFonts(ops: LocalOp[]) {
  if (ops.some((o) => o.op === "text" && o.font && !fontInfo(o.font))) await reloadFonts();
}

/** `preview_design`: the draft for the chat LLM as a small JPEG and its layout report. */
async function preview(a: PreviewArgs) {
  const url = fullOf(a.source);
  if (!url) throw new Error(`no asset ${a.source}`);
  await knowFonts(a.ops);
  return previewDesign(url, a.ops, fullOf, a.max);
}

/**
 * A chat `local_edit` step: rendered here, saved like an editor edit (new asset, `edit` thread). On a
 * video only the layers are drawn here; the core composites them over the clip with ffmpeg.
 */
export async function localEdit(a: LocalEditArgs) {
  const url = fullOf(a.source);
  if (!url) throw new Error(`no asset ${a.source}`);
  await knowFonts(a.ops);
  const known = getState().assets.find((x) => x.id === a.source);
  const video = known ? known.kind === "video" : await isVideo(url);
  if (video) {
    const layers = await renderVideoLayers(url, a.ops, fullOf);
    const spec = {
      ...layers.spec,
      source: a.source,
      refs: layers.logos,
      ops: a.ops,
      project: a.project,
      name: a.name,
      revisionOf: a.revisionOf ?? null,
    };
    const item = await invoke<LibraryItem>(
      "video_layers_save",
      new Uint8Array(await layers.blob.arrayBuffer()),
      { headers: { "x-spec": encodeURIComponent(JSON.stringify(spec)) } },
    );
    const made = toAsset(item, catalogOf(getState()), a.project);
    markFinished([made.id]);
    actions.addAssets([made]);
    return { assetId: item.id, missingFonts: layers.missingFonts };
  }
  const out = await renderLocalEdit(url, a.ops, fullOf);
  const item = await saveEdit(out.blob, {
    sourceId: a.source,
    recipe: null,
    local: { ops: a.ops, refs: out.logos, revisionOf: a.revisionOf ?? undefined },
    project: a.project,
    name: a.name,
  });
  const made = toAsset(item, catalogOf(getState()), a.project);
  markFinished([made.id]);
  actions.addAssets([made]);
  return { assetId: item.id, missingFonts: out.missingFonts };
}

/** Content type of a library file not in the timeline (headers only; the body is not read). */
async function isVideo(url: string) {
  const ctl = new AbortController();
  const type = await fetch(url, { signal: ctl.signal }).then(
    (r) => r.headers.get("content-type") ?? "",
    () => "",
  );
  ctl.abort();
  return type.startsWith("video/");
}

/** A chat `character` step: the Studio's serialiser and save path, then the list reloads. */
async function saveCharacterStep(a: CharacterStepArgs) {
  const ch = findCharacter(getState().characters, a.character);
  if (!ch && a.character_op !== "create")
    throw new Error(`unknown character ${a.character}; see list_characters`);
  const saved = await characterSave(applyCharacterStep(ch, a));
  await live.loadReferences();
  return { id: saved.id, name: saved.name };
}

export async function handleBridge(call: McpBridgeCall) {
  try {
    await mcpBridgeReply(call.id, await answer(call.op, call.args), null);
  } catch (e) {
    await mcpBridgeReply(call.id, null, e instanceof Error ? e.message : String(e)).catch(
      () => undefined,
    );
  }
}

/** Starts answering the core; returns the unlisten function. */
export const startMcpBridge = () => onMcpBridge((c) => void handleBridge(c));
