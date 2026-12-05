import { useSyncExternalStore } from "react";
import { defaultValues, type Values } from "../catalog/input";
import type { CatalogModel, ImageRole, Task } from "../catalog/types";
import { toast } from "../components";
import i18n, { type TKey } from "../i18n";
import {
  localAsset,
  makeAsset,
  newAssetId,
  rng,
  sampleAssets,
  type Asset,
  type AssetRef,
  type Ratio,
} from "./assets";
import { CAMERA_PRESETS, FILTER_PRESETS, SAMPLE_CATALOG, STYLE_PRESETS, offerKey } from "./catalog";

/**
 * Prototype data source. Everything here is sample data; Phase 2 swaps `loadAssets` and the
 * catalog for the Rust core (router assets, jobs and the catalog cache) behind the same store.
 */

export type Scenario = "sample" | "stress" | "empty" | "noProvider" | "catalogError" | "loadError";

export interface Slot {
  role: ImageRole | "video";
  field: string;
}

export interface ComposerState {
  modality: "image" | "video";
  task: Task;
  /** Model group across providers (same display name). */
  modelName: string;
  /** Selected provider offer, `provider:model`. */
  offer: string;
  prompt: string;
  values: Values;
  camera?: string;
  filter?: string;
  style?: string;
  /** Asset ids aligned with `slotsOf(model)`. */
  slots: (string | null)[];
  loras: { name: string; ref: string; scale: number }[];
  count: number;
}

interface State {
  scenario: Scenario;
  assets: Asset[];
  selected: string | null;
  inspector: boolean;
  composer: ComposerState;
}

/** Reference slots for a model and task: none for text-only tasks, the video slot only for V2V. */
export function slotsOf(m: CatalogModel | undefined, task: Task): Slot[] {
  if (!m || task === "t2i" || task === "t2v") return [];
  const out: Slot[] = [];
  if (task !== "v2v")
    for (const img of m.media.images ?? []) {
      const roles = img.roles ?? ["reference"];
      for (let i = 0; i < img.max; i++)
        out.push({ role: roles[i] ?? "reference", field: img.field });
    }
  if (task === "v2v")
    for (const vid of m.media.videos ?? [])
      for (let i = 0; i < vid.max; i++) out.push({ role: "video", field: vid.field });
  return out;
}

const NO_CATALOG: CatalogModel[] = [];
export const catalogOf = (s: Scenario): CatalogModel[] =>
  s === "noProvider" || s === "catalogError" ? NO_CATALOG : SAMPLE_CATALOG;

export const offersFor = (catalog: CatalogModel[], modality: string, task: Task) =>
  catalog.filter((m) => m.modality === modality && m.tasks.includes(task));

export const tasksFor = (catalog: CatalogModel[], modality: string) => [
  ...new Set(catalog.filter((m) => m.modality === modality).flatMap((m) => m.tasks)),
];

const price = (m: CatalogModel) => m.priceHint?.usd ?? Infinity;

/** Picks a model group (or keeps the current one) and its cheapest offer for the task. */
function withModel(c: ComposerState, catalog: CatalogModel[], name?: string): ComposerState {
  const offers = offersFor(catalog, c.modality, c.task);
  const target =
    name ?? (offers.some((m) => m.name === c.modelName) ? c.modelName : offers[0]?.name);
  const cheapest = offers.filter((m) => m.name === target).sort((a, b) => price(a) - price(b))[0];
  if (!cheapest) return { ...c, modelName: "", offer: "", slots: [] };
  return withOffer({ ...c, modelName: cheapest.name }, cheapest);
}

function withOffer(c: ComposerState, m: CatalogModel): ComposerState {
  const slots = slotsOf(m, c.task).map((_, i) => c.slots[i] ?? null);
  const keep = Object.fromEntries(Object.entries(c.values).filter(([k]) => k in m.extra));
  return {
    ...c,
    offer: offerKey(m),
    values: { ...defaultValues(m), ...keep },
    slots,
    loras: m.lora ? c.loras : [],
  };
}

function initialComposer(catalog: CatalogModel[], assets: Asset[]): ComposerState {
  const c = withModel(
    {
      modality: "video",
      task: "i2v",
      modelName: "Wan 2.5",
      offer: "",
      prompt:
        "Slow push-in on the courier under a flickering neon sign, rain sheeting off the awning, reflections pooling on wet asphalt.",
      values: {},
      camera: "dolly_in",
      filter: "kodak_2383",
      slots: [],
      loras: [],
      count: 1,
    },
    catalog,
  );
  // Start with the newest finished image as start frame, so the prototype opens ready to generate.
  const start = [...assets].reverse().find((a) => a.kind === "image" && a.status === "done");
  if (start && c.slots.length) c.slots[0] = start.id;
  return c;
}

function loadAssets(s: Scenario): Asset[] {
  if (s === "sample" || s === "catalogError") return sampleAssets();
  if (s === "stress") return sampleAssets(stressCount, 11, Date.now(), SAMPLE_CATALOG, 0.6);
  return [];
}

const stressParam = Number(new URLSearchParams(globalThis.location?.search).get("stress"));
const stressCount = stressParam > 0 ? stressParam : 2000;
const initialScenario: Scenario = stressParam > 0 ? "stress" : "sample";
const initialAssets = loadAssets(initialScenario);
let state: State = {
  scenario: initialScenario,
  assets: initialAssets,
  selected: null,
  inspector: false,
  composer: initialComposer(SAMPLE_CATALOG, initialAssets),
};
const listeners = new Set<() => void>();

export const getState = () => state;

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useStudio<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

const NEEDS_INPUT: Task[] = ["i2i", "edit", "i2v", "v2v", "upscale", "lipsync"];
export type Blocker = "noModel" | "needsInput" | "needsPrompt";

/** Preflight in the prototype: what keeps Generate from running, if anything. */
export function blockerOf(s: State): Blocker | null {
  const c = s.composer;
  if (!catalogOf(s.scenario).some((m) => offerKey(m) === c.offer)) return "noModel";
  if (NEEDS_INPUT.includes(c.task) && !c.slots.some(Boolean)) return "needsInput";
  if (!c.prompt.trim() && c.task !== "upscale") return "needsPrompt";
  return null;
}

/** Spend of finished jobs since local midnight, for the top bar. */
export function spendToday(s: State): number {
  const midnight = new Date().setHours(0, 0, 0, 0);
  return s.assets.reduce(
    (sum, a) => (a.status === "done" && a.createdAt >= midnight ? sum + a.cost : sum),
    0,
  );
}

export const findAsset = (id: string | null) => state.assets.find((a) => a.id === id);
const catalog = () => catalogOf(state.scenario);
const t = (key: TKey, opts?: Record<string, unknown>) => i18n.t(key, opts ?? {});

/* Simulated jobs: progress ticks until the job completes into a finished asset. */

const jobs = new Map<string, { start: number; ms: number; from: number }>();
let timer: ReturnType<typeof setInterval> | undefined;

function track(id: string, ms: number, from = 0) {
  jobs.set(id, { start: Date.now(), ms, from });
  timer ??= setInterval(tick, 200);
}

/* Progress lives outside the asset list so ticks only re-render the progress readouts. */
const progress = new Map<string, number>();
const progressListeners = new Set<() => void>();
const subscribeProgress = (l: () => void) => {
  progressListeners.add(l);
  return () => progressListeners.delete(l);
};

export function useProgress(id: string, fallback = 0): number {
  return useSyncExternalStore(subscribeProgress, () => progress.get(id) ?? fallback);
}

function tick() {
  const now = Date.now();
  const finished = new Set<string>();
  for (const [id, job] of jobs) {
    const p = Math.min(1, job.from + ((now - job.start) / job.ms) * (1 - job.from));
    progress.set(id, p);
    if (p >= 1) finished.add(id);
  }
  progressListeners.forEach((l) => l());
  if (finished.size) {
    for (const id of finished) {
      jobs.delete(id);
      progress.delete(id);
    }
    set((s) => ({
      assets: s.assets.map((a) =>
        finished.has(a.id) ? { ...a, status: "done" as const, progress: undefined } : a,
      ),
    }));
    for (const a of state.assets.filter((x) => finished.has(x.id))) {
      toast({
        tone: "ok",
        title: t("jobs.finished"),
        description: t("jobs.finishedBody", { model: a.modelName }),
      });
    }
  }
  if (!jobs.size && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

function trackSampleJobs() {
  jobs.clear();
  progress.clear();
  for (const a of state.assets) {
    // Sample jobs keep running for a while so the placeholders are visible when the app opens.
    if (a.status === "running") track(a.id, a.kind === "video" ? 150_000 : 60_000, a.progress ?? 0);
  }
}
trackSampleJobs();

/* Actions */

export const actions = {
  setScenario(scenario: Scenario) {
    const cat = catalogOf(scenario);
    const assets = loadAssets(scenario);
    set({
      scenario,
      assets,
      selected: null,
      inspector: false,
      composer: initialComposer(cat.length ? cat : SAMPLE_CATALOG, assets),
    });
    trackSampleJobs();
  },

  select(id: string | null, inspector?: boolean) {
    set((s) => ({ selected: id, inspector: inspector ?? (id ? s.inspector : false) }));
  },

  closeInspector() {
    set({ inspector: false });
  },

  composer(patch: Partial<ComposerState>) {
    set((s) => ({ composer: { ...s.composer, ...patch } }));
  },

  setModality(modality: "image" | "video") {
    const c = state.composer;
    if (c.modality === modality) return;
    const task = tasksFor(catalog(), modality)[0] ?? (modality === "image" ? "t2i" : "t2v");
    set({ composer: withModel({ ...c, modality, task, slots: [] }, catalog()) });
  },

  setTask(task: Task) {
    set({ composer: withModel({ ...state.composer, task }, catalog()) });
  },

  setModel(name: string) {
    set({ composer: withModel(state.composer, catalog(), name) });
  },

  setOffer(key: string) {
    const m = catalog().find((o) => offerKey(o) === key);
    if (m) set({ composer: withOffer(state.composer, m) });
  },

  setSlot(index: number, assetId: string | null) {
    const slots = [...state.composer.slots];
    slots[index] = assetId;
    actions.composer({ slots });
  },

  /** Imports a dropped file as a local asset so it can be referenced and threaded. */
  importFile(name: string, index: number) {
    const rnd = rng(Date.now());
    const kw = name.toLowerCase();
    const theme = /city|street/.test(kw)
      ? "city-neon"
      : /face|portrait/.test(kw)
        ? "portrait-red"
        : "texture-ice";
    const a = localAsset(
      { id: newAssetId(rnd), createdAt: Date.now(), theme, ratio: "3x4", refs: [], prompt: "" },
      "import",
      name,
      rnd,
    );
    set((s) => ({ assets: [...s.assets, a] }));
    actions.setSlot(index, a.id);
  },

  generate() {
    const blocker = blockerOf(state);
    if (blocker) {
      toast({ tone: "warn", title: t(`composer.blocker.${blocker}`) });
      return;
    }
    const c = state.composer;
    const model = catalog().find((m) => offerKey(m) === c.offer);
    if (!model) return;
    const slots = slotsOf(model, c.task);
    const refs: AssetRef[] = [];
    slots.forEach((s, i) => {
      const id = c.slots[i];
      if (id && findAsset(id))
        refs.push({ assetId: id, role: s.role === "video" ? "reference" : s.role, field: s.field });
    });
    const videoFields = (model.media.videos ?? []).map((v) => v.field);
    const first = findAsset(refs[0]?.assetId ?? null);
    const rnd = rng(Date.now());
    const created: Asset[] = [];
    for (let k = 0; k < c.count; k++) {
      const a = makeAsset({
        model,
        task: c.task,
        request: {
          prompt: c.prompt,
          values: c.values,
          camera: c.camera,
          snippets: [c.filter, c.style].filter((x): x is string => !!x),
          images: refs.filter((r) => !videoFields.includes(r.field)),
          videos: refs.filter((r) => videoFields.includes(r.field)).map((r) => r.assetId),
          loras: c.loras.map((l) => ({ ref: l.ref, scale: l.scale })),
        },
        refs,
        theme: first?.theme ?? themeFromPrompt(c.prompt, rnd),
        ratio: first?.ratio,
        createdAt: Date.now() + k,
        id: newAssetId(rnd),
        seed: Math.floor(rnd() * 999_999),
        rnd,
        loraNames: c.loras.map((l) => l.name),
      });
      created.push({ ...a, status: "running", progress: 0 });
    }
    set((s) => ({ assets: [...s.assets, ...created] }));
    for (const a of created) track(a.id, (a.kind === "video" ? 9000 : 3500) + rnd() * 3000);
  },

  useAsReference(id: string) {
    const a = findAsset(id);
    if (!a || a.status !== "done") return;
    let c = state.composer;
    let model = catalog().find((m) => offerKey(m) === c.offer);
    const wants = (s: Slot) => (a.kind === "video" ? s.role === "video" : s.role !== "video");
    if (!slotsOf(model, c.task).some(wants)) {
      // Switch to a task that takes this kind of input, keeping the modality where possible.
      const task: Task = a.kind === "video" ? "v2v" : c.modality === "video" ? "i2v" : "edit";
      const modality = a.kind === "video" ? "video" : c.modality;
      c = withModel({ ...c, modality, task, slots: [] }, catalog());
      model = catalog().find((m) => offerKey(m) === c.offer);
    }
    const slots = slotsOf(model, c.task);
    if (!slots.some(wants)) {
      toast({ tone: "warn", title: t("jobs.noSlot") });
      return;
    }
    const values = [...c.slots];
    let index = slots.findIndex((s, i) => wants(s) && !values[i]);
    if (index < 0) {
      index = slots.map(wants).lastIndexOf(true);
      toast({ tone: "info", title: t("jobs.slotReplaced") });
    }
    values[index] = id;
    set({ composer: { ...c, slots: values } });
  },

  remix(id: string) {
    const a = findAsset(id);
    const model = catalog().find((m) => m.provider === a?.provider && m.model === a?.model);
    if (!a || !model || a.task === "import" || a.task === "extract") {
      toast({ tone: "warn", title: t("jobs.noRemix") });
      return;
    }
    const values: Values = {};
    for (const [k, v] of Object.entries(a.input)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") values[k] = v;
    }
    const base: ComposerState = {
      ...state.composer,
      modality: model.modality === "video" ? "video" : "image",
      task: a.task,
      modelName: model.name,
      prompt: a.prompt,
      camera: a.presets.find((p) => CAMERA_PRESETS.includes(p)),
      filter: a.presets.find((p) => FILTER_PRESETS.includes(p)),
      style: a.presets.find((p) => STYLE_PRESETS.includes(p)),
      slots: [],
      loras: a.loras.map((l) => ({ name: l.name, ref: l.name, scale: l.scale })),
      count: 1,
    };
    const c = withOffer(base, model);
    const slots = slotsOf(model, a.task);
    const used = new Set<number>();
    for (const r of a.refs) {
      const i = slots.findIndex(
        (s, k) =>
          !used.has(k) && (s.role === r.role || (s.role === "video" && r.field === s.field)),
      );
      if (i >= 0) {
        used.add(i);
        c.slots[i] = r.assetId;
      }
    }
    set({ composer: { ...c, values: { ...c.values, ...values } } });
    toast({ tone: "info", title: t("jobs.remixed"), description: a.modelName });
  },

  extractLastFrame(id: string) {
    const a = findAsset(id);
    if (!a || a.kind !== "video" || a.status !== "done") return;
    const rnd = rng(Date.now());
    const frame = localAsset(
      {
        id: newAssetId(rnd),
        createdAt: Date.now(),
        theme: a.theme,
        ratio: a.ratio,
        refs: [{ assetId: a.id, role: "reference", field: "asset" }],
        prompt: "",
      },
      "extract",
      t("jobs.extractModel"),
      rnd,
    );
    set((s) => ({ assets: [...s.assets, { ...frame, status: "running", progress: 0 }] }));
    track(frame.id, 1200);
  },

  upscale(id: string) {
    const a = findAsset(id);
    const model = SAMPLE_CATALOG.find((m) => m.tasks.includes("upscale"));
    if (!a || !model || a.kind !== "image" || a.status !== "done") return;
    const rnd = rng(Date.now());
    const up = makeAsset({
      model,
      task: "upscale",
      request: {
        prompt: "",
        values: {},
        snippets: [],
        images: [{ assetId: a.id, role: "reference" }],
        videos: [],
        loras: [],
      },
      refs: [
        { assetId: a.id, role: "reference", field: model.media.images?.[0]?.field ?? "image_url" },
      ],
      theme: a.theme,
      ratio: a.ratio,
      createdAt: Date.now(),
      id: newAssetId(rnd),
      seed: 0,
      rnd,
    });
    set((s) => ({ assets: [...s.assets, { ...up, status: "running", progress: 0 }] }));
    track(up.id, 4000);
  },

  remove(ids: string[]) {
    const gone = new Set(ids);
    for (const id of ids) jobs.delete(id);
    set((s) => ({
      assets: s.assets.filter((a) => !gone.has(a.id)),
      selected: s.selected && gone.has(s.selected) ? null : s.selected,
      inspector: s.selected && gone.has(s.selected) ? false : s.inspector,
      composer: {
        ...s.composer,
        slots: s.composer.slots.map((x) => (x && gone.has(x) ? null : x)),
      },
    }));
    toast({ tone: "info", title: t("jobs.deleted", { count: ids.length }) });
  },

  update(id: string, patch: Partial<Pick<Asset, "rating" | "tags" | "collections">>) {
    set((s) => ({ assets: s.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
  },
};

function themeFromPrompt(prompt: string, rnd: () => number): string {
  const p = prompt.toLowerCase();
  if (/city|street|skyline|tower/.test(p)) return rnd() < 0.5 ? "city-neon" : "city-dusk";
  if (/portrait|woman|man|face|courier/.test(p))
    return rnd() < 0.5 ? "portrait-neon" : "portrait-red";
  if (/bottle|product|flacon/.test(p)) return rnd() < 0.5 ? "product-amber" : "product-cream";
  if (/mountain|valley|landscape|ridge/.test(p))
    return rnd() < 0.5 ? "landscape-teal" : "landscape-ice";
  if (/rain|glass|texture/.test(p)) return "texture-ice";
  return "abstract-amber";
}

export type { Ratio };
