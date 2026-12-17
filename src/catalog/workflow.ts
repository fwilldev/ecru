/**
 * ComfyUI workflow templates (provider.yaml `local.api: comfyui`, `workflows/<id>.yaml`): the
 * Composer builds a flat input like for any model, `renderWorkflow` writes it into the template's
 * API-format graph (`<node>.inputs.<name>` targets) and chains one LoRA loader per LoRA. The router
 * gets the graph; `readWorkflow` turns it back into the flat fields for the Inspector.
 */
import type { ImageRole } from "./types";

export type Link = [string, number];

export interface WorkflowNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
}

export type Graph = Record<string, WorkflowNode>;

export interface WorkflowInput {
  to: string | string[];
  /** `aspect_ratio`: ratio → [width, height]. */
  options?: Record<string, [number, number]>;
  /** The node gets value × scale + offset (seconds → frames). */
  scale?: number;
  offset?: number;
}

export interface Workflow {
  graph: Graph;
  inputs: Record<string, WorkflowInput>;
  media: Record<string, { to: string; role?: ImageRole; required?: boolean }>;
  lora: { model: Link; clip?: Link | null; max: number; families: string[] } | null;
  /** Node classes the server does not have (custom nodes to install). */
  missingNodes: string[];
  /** Model fields whose choice list is empty on the server. */
  missingModels: string[];
  /** The template's model files with their download page; `missing` = not on the server. */
  downloads?: ModelDownload[];
  /** LoRA files the server lists (`lora_name`), exactly as written there. */
  loraFiles: string[];
  /** A LoRA folder is configured: library files are copied there before a job. */
  loraCopy?: boolean;
}

export interface ModelDownload {
  file: string;
  /** `models/<folder>` on the ComfyUI server. */
  folder: string;
  url: string;
  bytes: number;
  input?: string;
  note?: string;
  missing: boolean;
}

const targets = (to: string | string[]) => [to].flat();

function split(target: string): [string, string] | null {
  const m = /^([^.\s]+)\.inputs\.(\w+)$/.exec(target);
  return m ? [m[1] ?? "", m[2] ?? ""] : null;
}

function put(graph: Graph, target: string, value: unknown) {
  const at = split(target);
  const node = at && graph[at[0]];
  if (at && node) node.inputs[at[1]] = value;
}

function get(graph: Graph, target: string): unknown {
  const at = split(target);
  return at ? graph[at[0]]?.inputs[at[1]] : undefined;
}

const sameLink = (v: unknown, l: Link) => Array.isArray(v) && v[0] === l[0] && v[1] === l[1];

/**
 * One loader per LoRA after the template's MODEL (and CLIP) outputs: LoraLoader when the template
 * names a CLIP output, else LoraLoaderModelOnly. Every input that used those outputs is rewired to
 * the last loader, so samplers, guiders and text encoders all see the patched model.
 */
export function chainLoras(
  graph: Graph,
  lora: NonNullable<Workflow["lora"]>,
  items: { path: string; strength: number }[],
): Graph {
  const g = structuredClone(graph);
  if (!items.length) return g;
  const clip = lora.clip ?? null;
  const users: [WorkflowNode, string, "model" | "clip"][] = [];
  for (const node of Object.values(g))
    for (const [k, v] of Object.entries(node.inputs)) {
      if (sameLink(v, lora.model)) users.push([node, k, "model"]);
      else if (clip && sameLink(v, clip)) users.push([node, k, "clip"]);
    }
  let next = Math.max(0, ...Object.keys(g).map(Number).filter(Number.isFinite)) + 1;
  let model: Link = lora.model;
  let clipOut: Link | null = clip;
  for (const { path, strength } of items.slice(0, lora.max)) {
    const id = String(next++);
    if (clipOut) {
      g[id] = {
        class_type: "LoraLoader",
        inputs: {
          model,
          clip: clipOut,
          lora_name: path,
          strength_model: strength,
          strength_clip: strength,
        },
      };
      clipOut = [id, 1];
    } else {
      g[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: { model, lora_name: path, strength_model: strength },
      };
    }
    model = [id, 0];
  }
  for (const [node, k, kind] of users) node.inputs[k] = kind === "model" ? model : clipOut;
  return g;
}

/** A seed for a job without one, so two runs of the same prompt differ (ComfyUI caches results). */
export const randomSeed = (rand: () => number = Math.random) => Math.floor(rand() * 2 ** 32);

/** The flat Composer input written into the template's graph. */
export function renderWorkflow(
  wf: Workflow,
  flat: Record<string, unknown>,
  rand: () => number = Math.random,
): Graph {
  let g = structuredClone(wf.graph);
  for (const [field, spec] of Object.entries(wf.inputs)) {
    let v = flat[field];
    if (field === "seed" && (v === undefined || v === "")) v = randomSeed(rand);
    if (v === undefined || v === "") continue;
    const to = targets(spec.to);
    if (spec.options) {
      const wh = spec.options[String(v)];
      if (wh) to.forEach((t, i) => put(g, t, wh[i]));
      continue;
    }
    const value =
      spec.scale !== undefined && typeof v === "number"
        ? Math.round(v * spec.scale + (spec.offset ?? 0))
        : v;
    for (const t of to) put(g, t, value);
  }
  for (const [field, slot] of Object.entries(wf.media)) {
    const v = flat[field];
    if (typeof v === "string" && v) put(g, slot.to, v);
  }
  const loras = flat.loras;
  if (wf.lora && Array.isArray(loras))
    g = chainLoras(
      g,
      wf.lora,
      loras.map((l: { path: string; strength: number }) => ({
        path: l.path,
        strength: l.strength,
      })),
    );
  return g;
}

/** The flat fields back from a rendered graph (prompt, seed, sizes, model files) for display. */
export function readWorkflow(
  wf: Workflow,
  graph: Record<string, unknown>,
): Record<string, unknown> {
  const g = graph as Graph;
  const out: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(wf.inputs)) {
    const [first, second] = targets(spec.to);
    const v = first ? get(g, first) : undefined;
    if (v === undefined) continue;
    if (spec.options) {
      const h = second ? get(g, second) : undefined;
      const hit = Object.entries(spec.options).find(([, [w, hh]]) => w === v && hh === h);
      if (hit) out[field] = hit[0];
      continue;
    }
    out[field] = spec.scale && typeof v === "number" ? (v - (spec.offset ?? 0)) / spec.scale : v;
  }
  for (const [field, slot] of Object.entries(wf.media)) {
    const v = get(g, slot.to);
    if (v !== undefined) out[field] = v;
  }
  return out;
}

/** The server's name for a LoRA file: same name (case-insensitive), also inside a subfolder. */
export function matchLoraFile(files: string[], fileName: string): string | null {
  const base = (s: string) => (s.split(/[/\\]/).pop() ?? s).toLowerCase();
  const want = base(fileName);
  if (!want) return null;
  return files.find((f) => f.toLowerCase() === want) ?? files.find((f) => base(f) === want) ?? null;
}

/** Errors in a pasted ComfyUI file, before the core sees it. */
export type WorkflowFormat = "api" | "ui" | "invalid";

export function workflowFormat(v: unknown): WorkflowFormat {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "invalid";
  const o = v as Record<string, unknown>;
  if (Array.isArray(o.nodes) && Array.isArray(o.links)) return "ui";
  const nodes = Object.values(o);
  return nodes.length &&
    nodes.every(
      (n) =>
        !!n &&
        typeof n === "object" &&
        typeof (n as WorkflowNode).class_type === "string" &&
        typeof (n as WorkflowNode).inputs === "object",
    )
    ? "api"
    : "invalid";
}

const isLink = (v: unknown): v is Link =>
  Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "number";

/**
 * A t2i graph and a hires graph as one prompt: the hires graph's ids move past the t2i ones, its
 * LoadImage (`imageNode`) takes the t2i image instead, the t2i SaveImage goes away, and nodes that
 * are the same (class and inputs, after rewiring) are merged, so the shared loaders and LoRAs load
 * once. One job, one result; both samplers report progress.
 */
export function composeHires(t2i: Graph, hires: Graph, imageNode: string): Graph {
  const saves = Object.values(t2i).filter((n) => n.class_type === "SaveImage");
  const image = saves.map((n) => n.inputs.images).find(isLink);
  if (!image) return structuredClone(t2i);
  let g: Graph = structuredClone(
    Object.fromEntries(Object.entries(t2i).filter(([, n]) => n.class_type !== "SaveImage")),
  );
  const base = Math.max(0, ...Object.keys(g).map(Number).filter(Number.isFinite)) + 1;
  const shift = Math.ceil(base / 1000) * 1000;
  const id = (k: string) => (Number.isFinite(Number(k)) ? String(shift + Number(k)) : `h${k}`);
  const rewire = (v: unknown, map: (l: Link) => Link): unknown =>
    isLink(v) ? map(v) : Array.isArray(v) ? v.map((x) => rewire(x, map)) : v;
  for (const [k, n] of Object.entries(hires)) {
    if (k === imageNode) continue;
    const inputs = Object.fromEntries(
      Object.entries(n.inputs).map(([name, v]) => [
        name,
        rewire(v, (l) => (l[0] === imageNode ? image : [id(l[0]), l[1]])),
      ]),
    );
    g[id(k)] = { ...structuredClone(n), inputs };
  }
  // Merge identical nodes until nothing changes; output nodes always stay.
  for (let changed = true; changed;) {
    changed = false;
    const seen = new Map<string, string>();
    for (const [k, n] of Object.entries(g)) {
      if (n.class_type.startsWith("Save")) continue;
      const key = `${n.class_type}|${JSON.stringify(n.inputs)}`;
      const keep = seen.get(key);
      if (!keep) {
        seen.set(key, k);
        continue;
      }
      g = Object.fromEntries(Object.entries(g).filter(([x]) => x !== k));
      for (const m of Object.values(g))
        for (const [name, v] of Object.entries(m.inputs))
          m.inputs[name] = rewire(v, (l) => (l[0] === k ? [keep, l[1]] : l));
      changed = true;
      break;
    }
  }
  return g;
}
