import {
  autoRefsOn,
  compactSlots,
  numberedSlots,
  readReferences,
  setAutoRefs,
  sortMentions,
  tokenOf,
  withReferences,
  type RefPrompt,
  type RefUse,
} from "./refs";
import { useSyncExternalStore } from "react";
import { buildInput, carryValues, defaultValues, type Values } from "../catalog/input";
import {
  loadCatalog,
  modelDetail,
  modelPrice,
  quotePrice,
  visibleModels,
  type Catalog,
} from "../catalog/load";
import { estimateCost } from "../catalog/price";
import { doesTask } from "../catalog/refiner";
import type { CatalogModel, ImageRole, Modality, Task } from "../catalog/types";
import {
  SETTING_LAST_MODEL,
  SETTING_PROVIDER_CHOICE,
  defaultModel,
  defaultModelKey,
  preferredOffer,
  providerChoices,
  restoreLast,
} from "./defaults";
import { refreshArenaPicks } from "../catalog/intel";
import { groupOffers, modelKey } from "../catalog/merge";
import { BG_DIM, SETTING_BG, SETTING_BG_DIM, backgroundOf, type Background } from "./appearance";
import { markFinished, toast } from "../components";
import {
  assetImport,
  assetsTrash,
  assetUpdate,
  assetsExportZip,
  assetsReview,
  assetsSimilar,
  assetsTag,
  collectionAssets,
  collectionDelete,
  collectionRename,
  mediaTool,
  type MediaOp,
  type RouterAsset,
  budgetsGet,
  spendEntries,
  onSpendChanged,
  type SpendEntry,
  charactersList,
  jobCancel,
  jobsDismiss,
  jobPreflight,
  jobRetry,
  jobSubmit,
  libraryPage,
  localTest,
  loraUsage,
  lorasList,
  onTrainingEvent,
  podOrphans,
  trainersList,
  trainingsList,
  onChainEvent,
  onJobEvent,
  onRouterStatus,
  projectCreate,
  providerBalance,
  quoteInput,
  projectsList,
  referencesList,
  settingSet,
  snippetSave,
  snippetsList,
  settingsGet,
  trayLabels,
  trashList,
  trashPurge,
  trashRestore,
  onAssetsPatched,
  appMenu,
  chainCancel,
  chainResume,
  trainingCancel,
  type Activity,
  type ActivityFinish,
  type ActivitySource,
  type TrashKind,
  type BudgetView,
  type Character,
  type JobEvent,
  type JobRequest,
  type LibraryItem,
  type Lora,
  type ProjectInfo,
  type TrainerInfo,
  type Training,
  type Reference,
} from "../core";
import {
  STARTER,
  STARTER_VERSION,
  categoryOf,
  startersToSeed,
  type Preset,
} from "../presets/presets";
import { ANY_CLOTHING, characterOutfits, fillFromCharacter } from "../characters/characters";
import { findModel, isRecreatable, recreateValues, splitSent } from "./recreate";
import { phraseOf, withCharacter } from "../characters/phrase";
import i18n, { type TKey } from "../i18n";
import { navigate } from "../shell/routes";
import { inTauri } from "../shell/window-controls";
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
import { SAMPLE_CATALOG, offerKey } from "./catalog";
import { toAsset } from "./live";
import { NO_FILTER, isActive, matches, queryOf, upsert, type ActivityFilter } from "./activity";
import { activityApi, activityLog, coreActivity, setActivityLive } from "./activity-log";
import { activityMock, seedActivityMock } from "./activity-mock";
import {
  SETTING_TRASH_DAYS,
  characterTag,
  expired,
  restoreAssets,
  trashAssets,
  type TrashItem,
} from "./trash";
import { monthStart } from "./spend";
import { inputKind } from "../features/tools/tools";
import { inGraphHires } from "../features/hires/hires";
import { followUp as hiresFollowUp, hiresRuns, stepError } from "../features/hires/run";
import { hiresState } from "../features/hires/state";
import { SAMPLE_LORA_LIBRARY } from "./prompt-ai";
import { autoTagOn, autoTags, vocabularyOf } from "../prompt-ai/autotag";
import {
  clampScale,
  keepFor,
  loraProblem,
  loraRef,
  withTriggerWords,
  type ComposerLora,
  type LoraProblem,
} from "../loras/loras";

/**
 * The single data source of the UI. `live` (the default inside Ecru) reads the router library, the
 * provider catalogs and job events through the Rust core; the other scenarios are sample data for
 * development, screenshots and the timeline stress fixture (command palette, `?stress=N`).
 */

export type Scenario =
  | "live"
  | "sample"
  | "stress"
  | "stress5000"
  | "empty"
  | "noProvider"
  | "catalogError"
  | "loadError";

export type LoadState = "idle" | "loading" | "ready" | "error";

/** Result of the last preflight in the Composer. */
export interface PreflightState {
  state: "idle" | "checking" | "ok" | "skipped" | "blocked";
  message?: string;
  /** While checking: a local LoRA may be going up to the provider first (minutes for large files). */
  uploading?: boolean;
  /** References the core sends as a downscaled JPEG (provider inline size limit). */
  downscaled?: { assetId: string; longSide: number }[];
}

/** Providers that import private LoRA links server-side (provider.yaml `lora.import`). */
export const loraImporters = (): { id: string; name: string }[] =>
  (fullCatalog?.providers ?? [])
    .filter((p) => p.lora?.import && p.keys.some((k) => k.set))
    .map((p) => ({ id: p.id, name: p.name }));

/** provider.yaml `references.max_inline_bytes` of a provider, when it declares one. */
export const inlineLimit = (provider: string): number | null =>
  fullCatalog?.providers.find((p) => p.id === provider)?.references?.max_inline_bytes ?? null;

export interface Slot {
  /** `mask`: a black/white mask painted in the Composer over the image slot (white = repaint). */
  role: ImageRole | "video" | "mask";
  field: string;
}

/** Slots that take a picked or dropped image (not the painted mask, not a video). */
export const takesImage = (s: Slot) => s.role !== "video" && s.role !== "mask";

export interface ComposerState {
  modality: "image" | "video";
  task: Task;
  /** The model across providers (`merge.ts` `modelKey`); `offer` is one of its offers. */
  modelKey: string;
  /** Selected provider offer, `provider:model`. */
  offer: string;
  prompt: string;
  values: Values;
  /** Video camera move; ignored for image jobs. */
  camera?: string;
  shot?: string;
  filter?: string;
  style?: string;
  /** Asset ids aligned with `slotsOf(model)`. */
  slots: (string | null)[];
  loras: ComposerLora[];
  /** Adding a LoRA puts its trigger words in front of the prompt. */
  autoTrigger: boolean;
  count: number;
  /** Character whose set filled the reference slots. */
  character?: string;
  /** That character's outfit: a name, `ANY_CLOTHING`, or undefined for the base clothing. */
  outfit?: string;
  /**
   * That character's phrase, appended to the prompt on submit when on (`sentPrompt`); `wear` is the
   * chosen outfit's clothing, appended as "wearing …" when `wearOn`.
   */
  phrase?: { text: string; on: boolean; wear?: string; wearOn: boolean };
  /** What a reference image is for, by asset id (`refs.ts`). */
  refUses?: Record<string, RefUse | undefined>;
  /** Name the reference images in the sent prompt; absent = the remembered choice. */
  autoRefs?: boolean;
}

/** The prompt as sent: with the character phrase and the outfit's clothing appended when on. */
export const sentPrompt = (c: ComposerState): string =>
  c.character && c.phrase
    ? withCharacter(
        c.prompt,
        c.phrase.on ? c.phrase.text : "",
        c.phrase.wearOn ? (c.phrase.wear ?? "") : "",
      )
    : c.prompt;

const PHRASE_PREFS = "ecru.characterPhrase";
/** Per character: phrase switch and override, outfit clothing switch, last outfit choice. */
type PhrasePref = { on?: boolean; text?: string; wearOn?: boolean; outfit?: string };
// ponytail: localStorage like the character drafts; move to app.db with the rest of the UI state.
function phrasePrefs(): Record<string, PhrasePref> {
  try {
    return JSON.parse(localStorage.getItem(PHRASE_PREFS) ?? "{}") as Record<string, PhrasePref>;
  } catch {
    return {};
  }
}

function savePref(id: string, patch: PhrasePref) {
  const prefs = phrasePrefs();
  try {
    localStorage.setItem(
      PHRASE_PREFS,
      JSON.stringify({ ...prefs, [id]: { ...prefs[id], ...patch } }),
    );
  } catch {
    // Storage full or blocked: the choice still works for this session.
  }
}

/** The last outfit chosen for a character, if it still exists; else the base clothing. */
function outfitFor(ch: Character): string | undefined {
  const o = phrasePrefs()[ch.id]?.outfit;
  return o === ANY_CLOTHING || characterOutfits(ch).some((x) => x.name === o) ? o : undefined;
}

/** The Composer's phrase for a character: on by default, the user's edit and switches remembered. */
export function phraseFor(
  ch: Character,
  outfit: string | undefined,
): NonNullable<ComposerState["phrase"]> {
  const pref = phrasePrefs()[ch.id] ?? {};
  const wear = characterOutfits(ch)
    .find((o) => o.name === outfit)
    ?.prompt.trim();
  return {
    text: pref.text?.trim() || phraseOf(ch),
    on: pref.on ?? true,
    wear: wear || undefined,
    wearOn: pref.wearOn ?? true,
  };
}

interface State {
  scenario: Scenario;
  assets: Asset[];
  selected: string | null;
  inspector: boolean;
  composer: ComposerState;
  /** Live catalog, already filtered by "Hide explicit models". */
  catalog: CatalogModel[];
  catalogState: LoadState;
  catalogError: string | null;
  /** At least one provider package is usable (key stored, or no key needed). */
  hasProvider: boolean;
  library: LoadState;
  libraryError: string | null;
  hideExplicit: boolean;
  /** "Blur all results": every result thumbnail and preview, whatever its content label. */
  blurAll: boolean;
  /** Results revealed with their eye button; session only. */
  revealed: ReadonlySet<string>;
  /** Settings › Appearance: optional image behind the whole app. */
  background: Background;
  /** Current project (router collection); null = all assets. */
  project: string | null;
  projects: ProjectInfo[];
  budgets: BudgetView[];
  /** Spend ledger rows since the start of the local month (live). */
  spend: SpendEntry[];
  /** Exact price of the current input from the provider's free quote, keyed by the input. */
  quote: { key: string; usd: number } | null;
  /** Account balance in USD per provider (provider.yaml `balance`), when known. */
  balances: Record<string, number>;
  preflight: PreflightState;
  submitting: boolean;
  /** Camera, filter and style presets: router snippets (live) or the starter set (samples). */
  presets: Preset[];
  references: Reference[];
  characters: Character[];
  /** LoRA library (app.db). */
  loras: Lora[];
  /** Job ids per LoRA id ("Used in"). */
  loraUsage: Record<string, string[]>;
  trainers: TrainerInfo[];
  trainings: Training[];
  /** Library "Find similar": the asset (or text) and the result ids, best first. */
  similar: { to: string; source: "router" | "local"; ids: string[] } | null;
  /** A tool opened from a context menu or the Inspector, pre-filled (Tools page). */
  toolRequest: ToolRequest | null;
  /** Deleted assets waiting to be restored or emptied, newest first. */
  trash: TrashItem[];
  /** Assets waiting for the delete dialog's answer. */
  deleting: string[] | null;
  /** "Open in Studio": the timeline selects and centres this asset; `n` changes per request. */
  focus: { id: string; n: number } | null;
  /** Assets whose tags the tag dialog edits (context menus). */
  tagging: string[] | null;
  /** The asset whose prompt the "Edit prompt" dialog rewrites. */
  editingPrompt: string | null;
  /** Counts Recreate requests: the Studio opens the Composer and focuses the prompt. */
  promptFocus: number;
  /** Activity log (`./activity`): every loaded or announced entry, newest first. */
  activities: Activity[];
  activityLoad: LoadState;
  /** The Activity page's filter has older entries than loaded ("Load more"). */
  activityMore: boolean;
  activityFilter: ActivityFilter;
  /** The entry the Activity page shows. */
  activitySelected: string | null;
  /** Failures that ended after this (ms) count as unseen: the popover button's error dot. */
  activitySeenAt: number;
}

/** History entries per `activity_list` page of the Activity page. */
export const ACTIVITY_PAGE = 50;
/** Entries loaded at start for the popover (running, failed, the last done). */
const ACTIVITY_START = 200;
const SEEN_KEY = "ecru.activity.seenAt";

// Declared before `state`, whose initial Composer already reads them.
let fullCatalog: Catalog | null = null;
/** Settings the Composer reads: last model, provider defaults and choices (`./defaults`). */
let composerSettings: Record<string, string> = {};

/** Leftover rented pods are looked for once per app start. */
let leftoversChecked = false;

/** LoRA library of the current scenario. */
export const lorasOf = (s: Pick<State, "scenario" | "loras">): Lora[] =>
  s.scenario === "live" ? s.loras : SAMPLE_LORA_LIBRARY;

/** Library entries known to `withOffer` (kept outside `state`, which it runs before). */
let loraLibrary: Lora[] = [];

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
  else if (m.media.mask && out.length) out.push({ role: "mask", field: m.media.mask.field });
  return out;
}

const NO_CATALOG: CatalogModel[] = [];
export const catalogOf = (s: Pick<State, "scenario" | "catalog">): CatalogModel[] =>
  s.scenario === "live"
    ? s.catalog
    : s.scenario === "noProvider" || s.scenario === "catalogError"
      ? NO_CATALOG
      : SAMPLE_CATALOG;

/** Upscalers sit under the media they take (see `inputKind`), everything else under its modality. */
const modalityFor = (m: CatalogModel, task: Task) =>
  task === "upscale" ? inputKind(m) : m.modality;

/** Offers for a task; prompt-less tools (background removers, colorizers, …) after the real editors. */
export const offersFor = (catalog: CatalogModel[], modality: string, task: Task) =>
  catalog
    .filter((m) => doesTask(m, task) && modalityFor(m, task) === modality)
    .sort((a, b) => Number(a.promptField === null) - Number(b.promptField === null));

/** Hires runs from its own dialog and the Composer toggle, never as a Composer task. */
export const tasksFor = (catalog: CatalogModel[], modality: string) => [
  ...new Set(
    catalog.flatMap((m) => m.tasks.filter((t) => t !== "hires" && modalityFor(m, t) === modality)),
  ),
];

/** Usable media providers in package order (the order defaults are searched in). */
const providerOrder = () =>
  fullCatalog ? fullCatalog.providers.filter(usableMedia).map((p) => p.id) : [];

/** Picks a model (or keeps the current one) and its preferred offer for the task (`preferredOffer`). */
function withModel(c: ComposerState, catalog: CatalogModel[], key?: string): ComposerState {
  const groups = groupOffers(offersFor(catalog, c.modality, c.task), c.task);
  const target = key ?? (groups.some((g) => g.key === c.modelKey) ? c.modelKey : groups[0]?.key);
  // An offer's own name works too (the timeline's dev fixture picks models by name).
  const group =
    groups.find((g) => g.key === target) ??
    groups.find((g) => g.offers.some((m) => m.name === target));
  const offer = group && preferredOffer(group.offers, group.key, composerSettings, providerOrder());
  if (!group || !offer) return { ...c, modelKey: "", offer: "", slots: [] };
  return withOffer({ ...c, modelKey: group.key }, offer);
}

/** `from`: the offer being replaced by another provider's offer of the same model (`carryValues`). */
function withOffer(c: ComposerState, m: CatalogModel, from?: CatalogModel): ComposerState {
  const slots = slotsOf(m, c.task).map((_, i) => c.slots[i] ?? null);
  const keep = Object.fromEntries(Object.entries(c.values).filter(([k]) => k in m.extra));
  return {
    ...c,
    offer: offerKey(m),
    values: from ? carryValues(c.values, from, m) : { ...defaultValues(m), ...keep },
    slots,
    loras: keepFor(c.loras, loraLibrary, m),
  };
}

/** A fresh Composer on exactly this offer (restored last model, provider default). */
function composerOn(m: CatalogModel, task: Task): ComposerState {
  const modality = modalityFor(m, task) === "video" ? "video" : "image";
  return withOffer({ ...liveComposer([]), modality, task, modelKey: modelKey(m, task) }, m);
}

function liveComposer(catalog: CatalogModel[]): ComposerState {
  const base: ComposerState = {
    modality: "image",
    task: "t2i",
    modelKey: "",
    offer: "",
    prompt: "",
    values: {},
    slots: [],
    loras: [],
    autoTrigger: true,
    count: 1,
  };
  return withModel(base, catalog);
}

function initialComposer(catalog: CatalogModel[], assets: Asset[]): ComposerState {
  const c = withModel(
    {
      modality: "video",
      task: "i2v",
      modelKey: "video:wan 2.5",
      offer: "",
      prompt:
        "Slow push-in on the courier under a flickering neon sign, rain sheeting off the awning, reflections pooling on wet asphalt.",
      values: {},
      camera: "camera_dolly_in",
      filter: "filter_kodak_2383",
      slots: [],
      loras: [],
      autoTrigger: true,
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
  if (s === "stress5000") return sampleAssets(5000, 11, Date.now(), SAMPLE_CATALOG, 0.6);
  return [];
}

const stressParam = Number(new URLSearchParams(globalThis.location?.search).get("stress"));
const stressCount = stressParam > 0 ? stressParam : 2000;
const initialScenario: Scenario = stressParam > 0 ? "stress" : inTauri ? "live" : "sample";
const initialAssets = loadAssets(initialScenario);
let state: State = {
  scenario: initialScenario,
  assets: initialAssets,
  selected: null,
  inspector: false,
  composer:
    initialScenario === "live" ? liveComposer([]) : initialComposer(SAMPLE_CATALOG, initialAssets),
  catalog: [],
  catalogState: "idle",
  catalogError: null,
  hasProvider: initialScenario !== "live",
  library: initialScenario === "live" ? "idle" : "ready",
  libraryError: null,
  hideExplicit: false,
  blurAll: false,
  revealed: new Set(),
  background: { on: false, dim: BG_DIM.default },
  project: null,
  projects: [],
  budgets: [],
  spend: [],
  quote: null,
  balances: {},
  preflight: { state: "idle" },
  submitting: false,
  presets: [],
  references: [],
  characters: [],
  loras: [],
  loraUsage: {},
  trainers: [],
  trainings: [],
  similar: null,
  toolRequest: null,
  trash: [],
  deleting: null,
  focus: null,
  tagging: null,
  editingPrompt: null,
  promptFocus: 0,
  activities: [],
  activityLoad: "idle",
  activityMore: false,
  activityFilter: NO_FILTER,
  activitySelected: null,
  activitySeenAt: Number(globalThis.localStorage?.getItem(SEEN_KEY) ?? 0) || 0,
};
const listeners = new Set<() => void>();

export interface ToolRequest {
  /** A media op (`extract_frame`, …) or a provider task (`upscale`, `bg_remove`, `lipsync`). */
  tool: string;
  assetIds: string[];
  options?: Record<string, unknown>;
  /** Changes on every request so the Tools page re-applies it. */
  nonce: number;
}

export const getState = () => state;

/** app.db; replaces `library.blurExplicit` (explicit results only), whose value still counts until the first change. */
export const SETTING_BLUR_ALL = "library.blurAll";
const SETTING_BLUR_LEGACY = "library.blurExplicit";
export const blurAllOf = (settings: Record<string, string>) =>
  (settings[SETTING_BLUR_ALL] ?? settings[SETTING_BLUR_LEGACY]) === "true";

/** Whether a result's thumbnail and preview are blurred right now. */
export const useBlurred = (id: string) => useStudio((s) => s.blurAll && !s.revealed.has(id));

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** Store changes outside React (the startup splash). */
export const subscribeStudio = subscribe;

export function useStudio<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

const NEEDS_INPUT: Task[] = ["edit", "i2v", "v2v", "upscale", "lipsync", "bg_remove"];
export type Blocker =
  "noModel" | "needsInput" | "needsMask" | "needsPrompt" | "budget" | "balance" | "localMissing";

export const currentModel = (s: State) =>
  catalogOf(s).find((m) => offerKey(m) === s.composer.offer);

/** Everything `refs.ts` needs about the current references. */
export function refPrompt(
  s: Pick<State, "composer" | "characters">,
  model: CatalogModel | undefined,
): RefPrompt {
  const c = s.composer;
  const slots = slotsOf(model, c.task);
  // A character's own pictures show the person unless told otherwise.
  const own = s.characters.find((x) => x.id === c.character)?.images ?? [];
  const uses: RefPrompt["uses"] = Object.fromEntries(own.map((x) => [x.assetId, "person"]));
  return {
    slots,
    filled: c.slots,
    uses: { ...uses, ...c.refUses },
    auto: c.autoRefs ?? autoRefsOn(),
    token: tokenOf(model, slots),
  };
}

/** Job input of the current Composer state for one model. */
export function composedInput(s: State, model: CatalogModel): Record<string, unknown> {
  const c = s.composer;
  const slots = slotsOf(model, c.task);
  const images: { assetId: string; role: ImageRole; field: string }[] = [];
  const videos: string[] = [];
  let mask: string | undefined;
  slots.forEach((slot, i) => {
    const id = c.slots[i];
    if (!id) return;
    if (slot.role === "video") videos.push(id);
    else if (slot.role === "mask") mask = id;
    else images.push({ assetId: id, role: slot.role, field: slot.field });
  });
  return buildInput(model, {
    prompt: withReferences(sentPrompt(c), refPrompt(s, model)),
    values: c.values,
    camera: c.modality === "video" ? c.camera : undefined,
    snippets: [c.shot, c.filter, c.style].filter((x): x is string => !!x),
    images,
    videos,
    mask,
    loras: c.loras.map((l) => ({ ref: loraRef(l.id), scale: l.scale })),
  });
}

/** Cost of one job: the provider quote when it answered for exactly this input, else the catalog. */
export function jobEstimate(s: State): number | null {
  const m = currentModel(s);
  if (!m) return null;
  const input = composedInput(s, m);
  if (s.quote && s.quote.key === quoteKey(m, input)) return s.quote.usd;
  return estimateCost(m, input, 1)?.totalUsd ?? null;
}

const quoteKey = (m: CatalogModel, input: Record<string, unknown>) =>
  `${offerKey(m)}|${JSON.stringify(input)}`;

/** Budget left before the tightest budget is hit, or null without budgets. */
export function budgetLeft(s: State): number | null {
  if (!s.budgets.length) return null;
  return Math.min(...s.budgets.map((b) => b.limitUsd - b.spentUsd));
}

/**
 * Whether Generate needs a prompt. Only tasks that start from an input may skip it, and only when the
 * model's schema leaves the prompt field optional (NanoGPT video models list it as required).
 */
export function promptRequired(m: CatalogModel | undefined, task: Task): boolean {
  if (task === "upscale" || m?.promptField === null) return false;
  if (!m?.required || !NEEDS_INPUT.includes(task)) return true;
  return m.required.includes(m.promptField ?? "prompt");
}

/**
 * What keeps Generate from running, if anything: the one source for the button, ⌘↵, the palette and
 * the line under the button. The router's preflight runs on submit and is not part of it.
 */
export function blockerOf(s: State): Blocker | null {
  const c = s.composer;
  if (!catalogOf(s).some((m) => offerKey(m) === c.offer)) return "noModel";
  if (NEEDS_INPUT.includes(c.task) && !c.slots.some(Boolean)) return "needsInput";
  const m = currentModel(s);
  const maskAt = slotsOf(m, c.task).findIndex((x) => x.role === "mask");
  if (maskAt >= 0 && m?.media.mask?.required && !c.slots[maskAt]) return "needsMask";
  if (m?.workflow && (m.workflow.missingNodes.length || m.workflow.missingModels.length))
    return "localMissing";
  if (!sentPrompt(c).trim() && promptRequired(m, c.task)) return "needsPrompt";
  const left = budgetLeft(s);
  const est = s.scenario === "live" ? jobEstimate(s) : null;
  if (left !== null && (left <= 0 || (est !== null && est * c.count > left + 1e-9)))
    return "budget";
  const balance = m ? s.balances[m.provider] : undefined;
  if (balance !== undefined && est !== null && est * c.count > balance + 1e-9) return "balance";
  return null;
}

/** Ledger rows for the top bar; the sample scenarios stand in with their finished assets. */
export function spendOf(s: Pick<State, "scenario" | "spend" | "assets">): SpendEntry[] {
  if (s.scenario === "live") return s.spend;
  return s.assets
    .filter((a) => a.status === "done")
    .map((a) => ({
      key: a.id,
      at: a.createdAt / 1000,
      provider: a.provider,
      model: a.model,
      category: a.kind === "video" ? "video" : "image",
      usd: a.cost,
      estimated: a.costEstimated ?? false,
    }));
}

export const findAsset = (id: string | null) => state.assets.find((a) => a.id === id);
const catalog = () => catalogOf(state);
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
    sampleDone(finished);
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

/** Preview generations: their activity entry and the placeholders still running. */
const sampleRuns = new Map<
  string,
  { act: Promise<string | undefined>; left: Set<string>; all: string[] }
>();

function logSampleRun(created: Asset[], model: CatalogModel) {
  const run = {
    act: activityLog.begin({
      kind: "generate",
      source: "composer",
      provider: model.provider,
      model: model.model,
      count: created.length,
      project: state.project,
    }),
    left: new Set(created.map((a) => a.id)),
    all: created.map((a) => a.id),
  };
  created.forEach((a) => sampleRuns.set(a.id, run));
  void run.act.then((id) => {
    if (!id) return;
    created.forEach((a, i) => {
      const n = { n: i + 1, total: created.length };
      activityLog.step({ id, key: "submit", params: n, state: "done", jobId: a.id });
      activityLog.step({ id, key: "running", state: "running", jobId: a.id });
    });
  });
}

function sampleDone(ids: Set<string>) {
  for (const job of ids) {
    const run = sampleRuns.get(job);
    if (!run) continue;
    sampleRuns.delete(job);
    run.left.delete(job);
    void run.act.then((id) => {
      if (!id) return;
      activityLog.step({ id, key: "saved", params: { n: 1 }, state: "done", jobId: job });
      if (!run.left.size) activityLog.finish({ id, state: "done", outputs: run.all });
    });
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

/** What the Composer prompt, character, outfit and phrase were when this asset was sent. */
export function recreateParts(a: Asset): {
  text: string;
  character?: string;
  outfit?: string;
  phrase?: ComposerState["phrase"];
} {
  const ch = state.characters.find((x) => a.tags.includes(characterTag(x.name)));
  if (!ch) return { text: a.prompt };
  const outfits = characterOutfits(ch);
  const split = splitSent(a.prompt, phraseFor(ch, undefined).text, outfits);
  const phrase = phraseFor(ch, split.outfit);
  return {
    text: split.prompt,
    character: ch.id,
    outfit: split.outfit,
    phrase: { ...phrase, on: split.phraseOn, wearOn: !!split.outfit },
  };
}

export const actions = {
  setScenario(scenario: Scenario) {
    const was = state.scenario === "live";
    setActivityLive(scenario === "live");
    if (was !== (scenario === "live")) set({ activities: [], activitySelected: null });
    if (scenario === "live") {
      set({ scenario, assets: [], selected: null, inspector: false, library: "idle" });
      jobs.clear();
      void live.start();
      return;
    }
    const cat = catalogOf({ scenario, catalog: [] });
    const assets = loadAssets(scenario);
    set({
      scenario,
      assets,
      selected: null,
      inspector: false,
      composer: initialComposer(cat.length ? cat : SAMPLE_CATALOG, assets),
      library: "ready",
      hasProvider: true,
    });
    trackSampleJobs();
    seedActivityMock(state.assets);
    void loadRecentActivity();
  },

  /** Back to the provider's default model (Settings › Providers), else the first model. */
  resetComposer() {
    if (state.scenario !== "live") return actions.setScenario(state.scenario);
    const providers = [
      currentModel(state)?.provider ?? "",
      ...(fullCatalog?.providers.filter(usableMedia).map((p) => p.id) ?? []),
    ];
    const d = defaultModel(catalog(), composerSettings, providers, state.composer.modality);
    set({
      composer: d && d.tasks[0] ? composerOn(d, d.tasks[0]) : liveComposer(catalog()),
      quote: null,
      preflight: { state: "idle" },
    });
    remember();
  },

  /** Settings › Providers: default model of a provider per modality; "" clears it. */
  async setDefaultModel(provider: string, modality: Modality, model: string) {
    const key = defaultModelKey(provider, modality);
    composerSettings = { ...composerSettings, [key]: model };
    await settingSet(key, model);
  },

  /** Live mode: reload catalog and library from the core (Retry buttons, Refresh). */
  reload() {
    if (state.scenario !== "live") return actions.setScenario(state.scenario);
    void live.loadCatalog(true);
    void live.loadLibrary(true);
  },

  async setProject(project: string | null) {
    set({ project, selected: null, inspector: false });
    if (inTauri) void settingSet("project.current", project ?? "").catch(() => undefined);
    if (state.scenario === "live") {
      await live.loadLibrary(true);
      void live.loadBudgets();
    }
  },

  async createProject(name: string) {
    try {
      await projectCreate(name);
      set({ projects: await projectsList() });
      await actions.setProject(name.trim());
    } catch (e) {
      toast({ tone: "err", title: t("project.createFailed"), description: String(e) });
    }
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
    remember();
  },

  setTask(task: Task) {
    set({ composer: withModel({ ...state.composer, task }, catalog()) });
    remember();
  },

  setModel(key: string) {
    set({ composer: withModel(state.composer, catalog(), key) });
    remember();
  },

  /** Models page › "Use in Composer": that exact offer, its first task, Composer open in the Studio. */
  openInComposer(key: string): boolean {
    const m = catalog().find((o) => offerKey(o) === key);
    if (!m) return false;
    const task = m.tasks[0] ?? (m.modality === "video" ? "t2v" : "t2i");
    set({ composer: { ...composerOn(m, task), prompt: state.composer.prompt } });
    remember();
    localStorage.setItem("ecru.composer.open", "1");
    navigate("studio");
    return true;
  },

  /** Switches the provider of the current model; the choice is remembered per model. */
  setOffer(key: string) {
    const m = catalog().find((o) => offerKey(o) === key);
    if (!m) return;
    set({ composer: withOffer(state.composer, m, currentModel(state)) });
    rememberProvider(state.composer.modelKey, m.provider);
    remember();
  },

  async importDropped(file: File, index: number) {
    if (state.scenario !== "live") return actions.importFile(file.name, index);
    const id = await actions.importAsset(file, "composer");
    if (id) actions.setSlot(index, id);
  },

  /**
   * Imports a dropped or pasted file into the library (sample scenarios: a local stand-in). The entry
   * begins here (so it carries the source) and is handed to `asset_import`, which logs into it.
   */
  async importAsset(
    file: File,
    source: ActivitySource = "library",
    tags: string[] = [],
  ): Promise<string | null> {
    if (state.scenario !== "live") {
      const rnd = rng(Date.now());
      const a = localAsset(
        {
          id: newAssetId(rnd),
          createdAt: Date.now(),
          theme: "texture-ice",
          ratio: "3x4",
          refs: [],
          prompt: "",
        },
        "import",
        file.name,
        rnd,
      );
      set((s) => ({ assets: [...s.assets, { ...a, tags: [...a.tags, ...tags] }] }));
      return a.id;
    }
    try {
      const id = await activityLog.begin({
        kind: "import",
        source,
        title: file.name,
        project: state.project,
      });
      const item = await assetImport(file, id).catch((e: unknown) => {
        // The core ends the entry itself; this covers a call that never reached it.
        if (id)
          activityLog.finish({
            id,
            state: "failed",
            error: activityLog.message(e),
            errorStep: "import",
          });
        throw e;
      });
      const a = toAsset(item, catalog(), state.project);
      if (tags.length) {
        a.tags = [...new Set([...a.tags, ...tags])];
        await assetsTag([a.id], tags, []).catch(() => undefined);
      }
      set((s) => ({ assets: [...s.assets.filter((x) => x.id !== a.id), a] }));
      return a.id;
    } catch (e) {
      toast({ tone: "err", title: t("jobs.importFailed"), description: String(e) });
      return null;
    }
  },

  addAssets(list: Asset[]) {
    set((s) => ({ assets: [...s.assets, ...list] }));
  },

  /** Browser preview only: the chat mock's saved characters (the app loads them from the core). */
  setCharacters(characters: Character[]) {
    set({ characters });
  },

  /** Browser preview only: sample trainers and runs for the LoRA wizard (src/loras/mock.ts). */
  setTrainingPreview(trainers: TrainerInfo[], trainings: Training[]) {
    set({ trainers, trainings });
  },

  /**
   * Fills the reference slots from a character set (best images per model and task). A text-only task
   * switches to the matching reference task first.
   */
  useCharacter(id: string | undefined) {
    const ch = state.characters.find((c) => c.id === id);
    if (!ch) {
      actions.composer({ character: undefined, outfit: undefined, phrase: undefined });
      return;
    }
    actions.fillImages(ch.images, ch.id);
  },

  /** Picks the character's outfit (remembered per character) and refills the slots for it. */
  setOutfit(outfit: string | undefined) {
    const id = state.composer.character;
    if (!id) return;
    savePref(id, { outfit: outfit ?? "" });
    actions.useCharacter(id);
  },

  /** Switches or edits the character phrase; remembered per character. Empty text restores the default. */
  setPhrase(patch: { on?: boolean; text?: string; wearOn?: boolean }) {
    const c = state.composer;
    const ch = state.characters.find((x) => x.id === c.character);
    if (!ch || !c.phrase) return;
    savePref(ch.id, patch);
    actions.composer({ phrase: phraseFor(ch, c.outfit) });
  },

  /** "Use in Composer" from the character page. */
  useCharacterNow(id: string) {
    actions.useCharacter(id);
    navigate("studio");
  },

  /** A reference's images in order: the first counts as the main (face) view, then the rest. */
  useReference(assetIds: string[]) {
    const views = ["face", "three_quarter", "body", "side", "profile", "back"];
    actions.fillImages(
      assetIds.map((assetId, i) => ({ view: views[i] ?? `extra${i}`, assetId })),
      undefined,
    );
    navigate("studio");
  },

  fillImages(images: { view: string; assetId: string }[], character: string | undefined) {
    const ch = state.characters.find((x) => x.id === character);
    let c = state.composer;
    if (
      !slotsOf(currentModel(state), c.task).some(
        (x) => x.role === "reference" || x.role === "first",
      )
    ) {
      const task: Task = c.modality === "video" ? "i2v" : "edit";
      c = withModel({ ...c, task, slots: [] }, catalog());
    }
    const model = catalog().find((m) => offerKey(m) === c.offer);
    const slots = slotsOf(model, c.task);
    if (!slots.length) {
      toast({ tone: "warn", title: t("jobs.noSlot") });
      return;
    }
    const outfit = ch && outfitFor(ch);
    // Images of the character itself are re-picked, so an outfit switch drops the old clothing;
    // images of the previously chosen character go too, so a switch never mixes two characters.
    const prev = state.characters.find((x) => x.id === state.composer.character);
    const current = c.slots.map((id, i) =>
      (slots[i]?.role === "reference" || slots[i]?.role === "first") &&
      [ch, prev].some((x) => x?.images.some((img) => img.assetId === id))
        ? null
        : id,
    );
    set({
      composer: {
        ...c,
        character,
        outfit,
        phrase: ch ? phraseFor(ch, outfit) : undefined,
        slots: fillFromCharacter(slots, images, c.task, current, outfit),
      },
    });
  },

  /** Adds a library LoRA at its default strength (clamped to the model) and, when on, its trigger words. */
  addLora(id: string) {
    const c = state.composer;
    const l = lorasOf(state).find((x) => x.id === id);
    const m = currentModel(state);
    if (!l || !m?.lora || c.loras.some((x) => x.id === id)) return;
    const problem = loraProblem(l, m);
    if (problem || c.loras.length >= m.lora.max) {
      toast({
        tone: "warn",
        title: problem
          ? t(`composer.loraProblem.${problem as LoraProblem}`, {
              family: l.baseFamily,
              families: m.lora.baseFamilies.join(", "),
              provider: l.provider ?? "",
            })
          : t("composer.loraFull", { max: m.lora.max }),
      });
      return;
    }
    set({
      composer: {
        ...c,
        loras: [...c.loras, { id, name: l.name, scale: clampScale(l.defaultScale, m.lora) }],
        prompt: c.autoTrigger ? withTriggerWords(c.prompt, l.triggerWords) : c.prompt,
      },
    });
  },

  removeLora(id: string) {
    actions.composer({ loras: state.composer.loras.filter((x) => x.id !== id) });
  },

  setLoraScale(id: string, scale: number) {
    const m = currentModel(state);
    actions.composer({
      loras: state.composer.loras.map((x) =>
        x.id === id ? { ...x, scale: clampScale(scale, m?.lora) } : x,
      ),
    });
  },

  /** "Use in Composer" from the LoRA page: picks a compatible model when the current one is not. */
  useLora(id: string) {
    navigate("studio");
    actions.addLora(id);
  },

  setSlot(index: number, assetId: string | null) {
    const slots = [...state.composer.slots];
    slots[index] = assetId;
    actions.composer({ slots });
  },

  /** Auto Sort: closes the gaps between references; mentions in the prompt follow their image. */
  sortSlots() {
    const c = state.composer;
    const slots = slotsOf(currentModel(state), c.task);
    actions.composer({
      slots: compactSlots(slots, c.slots),
      prompt: sortMentions(c.prompt, slots, c.slots),
    });
  },

  setRefUse(assetId: string, use: RefUse | undefined) {
    actions.composer({ refUses: { ...state.composer.refUses, [assetId]: use } });
  },

  setAutoRefs(on: boolean) {
    setAutoRefs(on);
    actions.composer({ autoRefs: on });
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
    if (state.scenario === "live") {
      void live.generate();
      return;
    }
    const c = state.composer;
    const model = catalog().find((m) => offerKey(m) === c.offer);
    if (!model) return;
    const slots = slotsOf(model, c.task);
    const refs: AssetRef[] = [];
    slots.forEach((s, i) => {
      const id = c.slots[i];
      if (id && findAsset(id) && s.role !== "mask")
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
          prompt: withReferences(sentPrompt(c), refPrompt(state, model)),
          values: c.values,
          camera: c.modality === "video" ? c.camera : undefined,
          snippets: [c.shot, c.filter, c.style].filter((x): x is string => !!x),
          images: refs.filter((r) => !videoFields.includes(r.field)),
          videos: refs.filter((r) => videoFields.includes(r.field)).map((r) => r.assetId),
          loras: c.loras.map((l) => ({ ref: loraRef(l.id), scale: l.scale })),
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
    logSampleRun(created, model);
    for (const a of created) track(a.id, (a.kind === "video" ? 9000 : 3500) + rnd() * 3000);
  },

  useAsReference(id: string) {
    const a = findAsset(id);
    if (!a || a.status !== "done") return;
    let c = state.composer;
    let model = catalog().find((m) => offerKey(m) === c.offer);
    const wants = (s: Slot) => (a.kind === "video" ? s.role === "video" : takesImage(s));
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

  /** Puts an image into the start-frame slot, switching to image-to-video when needed. */
  useAsStartFrame(id: string) {
    const a = findAsset(id);
    if (!a || a.kind !== "image" || a.status !== "done") return;
    let c = state.composer;
    const firstOf = (m: CatalogModel | undefined, task: Task) =>
      slotsOf(m, task).findIndex((s) => s.role === "first");
    let model = catalog().find((m) => offerKey(m) === c.offer);
    if (c.modality !== "video" || firstOf(model, c.task) < 0) {
      const withFirst = offersFor(catalog(), "video", "i2v").find((m) => firstOf(m, "i2v") >= 0);
      c = withModel(
        { ...c, modality: "video", task: "i2v", slots: [] },
        catalog(),
        withFirst && modelKey(withFirst, "i2v"),
      );
      model = catalog().find((m) => offerKey(m) === c.offer);
    }
    const slots = slotsOf(model, c.task);
    const index = Math.max(firstOf(model, c.task), slots.findIndex(takesImage));
    if (index < 0) {
      toast({ tone: "warn", title: t("jobs.noSlot") });
      return;
    }
    const values = [...c.slots];
    values[index] = id;
    set({ composer: { ...c, slots: values } });
  },

  /**
   * Fills the Composer with everything an asset was made with (character, outfit, phrase, model,
   * values incl. seed, references) and opens it. `prompt` replaces the original text (Edit prompt).
   */
  recreate(id: string, prompt?: string) {
    const a = findAsset(id);
    if (!a || !isRecreatable(a)) {
      toast({ tone: "warn", title: t("jobs.noRecreate") });
      return;
    }
    recreateAsset(a, prompt);
  },

  openEditPrompt(id: string) {
    const a = findAsset(id);
    if (!a || !isRecreatable(a)) {
      toast({ tone: "warn", title: t("jobs.noRecreate") });
      return;
    }
    set({ editingPrompt: id });
  },

  closeEditPrompt() {
    set({ editingPrompt: null });
  },

  cancel(id: string) {
    if (state.scenario !== "live") return actions.remove([id]);
    jobCancel(findAsset(id)?.jobId || id).catch((e: unknown) =>
      toast({ tone: "err", title: t("jobs.cancelFailed"), description: String(e) }),
    );
  },

  retry(id: string) {
    const a = findAsset(id);
    if (!a || state.scenario !== "live") return;
    retryJob(a.jobId || id, id).catch((e: unknown) =>
      toast({ tone: "err", title: t("jobs.retryFailed"), description: String(e) }),
    );
  },

  extractLastFrame(id: string) {
    if (state.scenario === "live") {
      actions.openTool("extract_frame", [id], { at: "last" });
      return;
    }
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
    if (state.scenario === "live") {
      // Without a provider upscaler the Hires page still upscales locally (bundled Real-ESRGAN).
      const any = catalog().some((m) => m.tasks.includes("upscale"));
      actions.openTool(any ? "upscale" : "hires", [id]);
      return;
    }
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

  /**
   * Every delete goes through here: finished assets wait for the delete dialog (`confirmDelete`);
   * running or failed jobs without an asset are dismissed right away. Assets outside the loaded
   * project (a character's image) count as finished.
   */
  remove(ids: string[]) {
    const isJob = (id: string) => {
      const a = findAsset(id);
      return !!a && a.status !== "done";
    };
    const jobsOnly = ids.filter(isJob);
    const assets = ids.filter((id) => !isJob(id));
    if (assets.length) set({ deleting: assets });
    if (!jobsOnly.length) return;
    if (state.scenario !== "live") return drop(jobsOnly);
    // A failed cancel (the job just finished) must not keep the item.
    const cancels = jobsOnly
      .filter((id) => findAsset(id)?.status === "running")
      .map((id) => jobCancel(findAsset(id)?.jobId || id).catch(() => null));
    void Promise.all(cancels)
      .then(() => jobsDismiss(jobsOnly))
      .then(() => drop(jobsOnly))
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("jobs.deleteFailed"), description: String(e) }),
      );
  },

  cancelDelete() {
    set({ deleting: null });
  },

  /** The delete dialog's answer: both ways go to the trash first, with an Undo toast. */
  async confirmDelete(kind: TrashKind) {
    const ids = state.deleting ?? [];
    set({ deleting: null });
    if (!ids.length) return;
    try {
      if (state.scenario === "live") {
        await assetsTrash(ids, kind);
        drop(ids, false);
        await live.loadTrash();
        void live.loadReferences();
      } else {
        set((s) => trashAssets(s.assets, s.trash, ids, kind, Date.now()));
        drop(ids, false);
      }
    } catch (e) {
      toast({ tone: "err", title: t("jobs.deleteFailed"), description: String(e) });
      void live.loadTrash();
      return;
    }
    lastDeleted = ids;
    toast({
      tone: "info",
      title: t("trash.deleted", { count: ids.length }),
      action: { label: t("trash.undo"), run: () => void actions.undoDelete() },
      duration: UNDO_MS,
    });
  },

  /** Cmd/Ctrl+Z and the toast's Undo: the last deletion comes back. */
  async undoDelete() {
    const ids = lastDeleted.filter((id) => state.trash.some((x) => x.id === id));
    lastDeleted = [];
    if (ids.length) await actions.restore(ids);
  },

  async restore(ids: string[]) {
    if (state.scenario !== "live") {
      set((s) => restoreAssets(s.assets, s.trash, ids));
      toast({ tone: "ok", title: t("trash.restored", { count: ids.length }) });
      return;
    }
    try {
      const { items, failed } = await trashRestore(ids);
      const project = state.project?.toLowerCase();
      const back = items
        .filter((it) => !project || it.collections?.some((c) => c.toLowerCase() === project))
        .map((it) => toAsset(it, catalog(), state.project));
      set((s) => ({
        assets: [...s.assets.filter((a) => !back.some((b) => b.id === a.id)), ...back].sort(
          (a, b) => a.createdAt - b.createdAt,
        ),
      }));
      if (items.length) toast({ tone: "ok", title: t("trash.restored", { count: items.length }) });
      if (failed.length)
        toast({ tone: "err", title: t("trash.restoreFailed", { count: failed.length }) });
    } catch (e) {
      toast({
        tone: "err",
        title: t("trash.restoreFailed", { count: ids.length }),
        description: String(e),
      });
    }
    await live.loadTrash();
    void live.loadReferences();
  },

  /** Deletes trash entries for good (router entry; the file too for "Delete file"). */
  async purge(ids: string[]) {
    if (state.scenario !== "live") {
      set((s) => ({ trash: s.trash.filter((x) => !ids.includes(x.id)) }));
      return;
    }
    try {
      await trashPurge(ids);
    } catch (e) {
      toast({ tone: "err", title: t("trash.purgeFailed"), description: String(e) });
    }
    await live.loadTrash();
  },

  /** Studio, the asset selected and centred in the timeline; another project switches to all assets. */
  async openInStudio(id: string) {
    if (!findAsset(id) && state.scenario === "live" && state.project)
      await actions.setProject(null);
    if (!findAsset(id)) {
      toast({ tone: "warn", title: t("actions.openInStudioMissing") });
      return;
    }
    navigate("studio");
    set({ selected: id, inspector: false, focus: { id, n: ++focusSeq } });
  },

  /** The timeline has centred on the focused asset; a later visit starts as usual. */
  focusDone() {
    set({ focus: null });
  },

  openTags(ids: string[]) {
    set({ tagging: ids });
  },

  closeTags() {
    set({ tagging: null });
  },

  update(id: string, patch: Partial<Pick<Asset, "rating" | "tags" | "collections">>) {
    set((s) => ({ assets: s.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
    if (state.scenario === "live" && patch.rating)
      void assetsReview([id], { rating: patch.rating }).catch((e: unknown) =>
        toast({ tone: "err", title: t("library.saveFailed"), description: String(e) }),
      );
  },

  /** Tags and notes of one asset, stored in the router (PATCH). */
  async setAssetMeta(id: string, patch: { tags?: string[]; notes?: string }) {
    const local = { ...patch };
    set((s) => ({ assets: s.assets.map((a) => (a.id === id ? { ...a, ...local } : a)) }));
    if (state.scenario !== "live") return;
    try {
      applyRouterAssets([await assetUpdate(id, patch)]);
    } catch (e) {
      toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  /** `quiet`: no toasts (tags the app sets on its own, e.g. editor intermediates). */
  async tagMany(ids: string[], add: string[], remove: string[], quiet = false) {
    const merge = (tags: string[]) => [
      ...new Set([...tags.filter((x) => !remove.includes(x)), ...add]),
    ];
    set((s) => ({
      assets: s.assets.map((a) => (ids.includes(a.id) ? { ...a, tags: merge(a.tags) } : a)),
    }));
    if (state.scenario !== "live") return;
    try {
      applyRouterAssets(await assetsTag(ids, add, remove));
      if (!quiet) toast({ tone: "ok", title: t("library.tagged", { count: ids.length }) });
    } catch (e) {
      if (!quiet) toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  /** Review state and/or rating of several assets (`/v1/review`). */
  async review(ids: string[], patch: { status?: Asset["reviewStatus"]; rating?: number }) {
    set((s) => ({
      assets: s.assets.map((a) =>
        ids.includes(a.id)
          ? {
              ...a,
              ...(patch.status ? { reviewStatus: patch.status } : {}),
              ...(patch.rating ? { rating: patch.rating } : {}),
            }
          : a,
      ),
    }));
    if (state.scenario !== "live") return;
    try {
      applyRouterAssets(await assetsReview(ids, patch));
    } catch (e) {
      toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  async collect(ids: string[], name: string, add: boolean) {
    const n = name.trim();
    set((s) => ({
      assets: s.assets.map((a) =>
        ids.includes(a.id)
          ? {
              ...a,
              collections: add
                ? [...new Set([...a.collections, n])]
                : a.collections.filter((c) => c !== n),
            }
          : a,
      ),
    }));
    if (state.scenario !== "live") return;
    try {
      await collectionAssets(n, ids, add);
      set({ projects: await projectsList() });
      toast({
        tone: "ok",
        title: t(add ? "library.collected" : "library.uncollected", { count: ids.length, name: n }),
      });
    } catch (e) {
      toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  async renameCollection(from: string, to: string) {
    const n = to.trim();
    if (!n || n === from) return;
    try {
      if (state.scenario === "live") await collectionRename(from, n);
      set((s) => ({
        assets: s.assets.map((a) => ({
          ...a,
          collections: a.collections.map((c) => (c === from ? n : c)),
        })),
      }));
      if (state.scenario === "live") set({ projects: await projectsList() });
      if (state.project === from) await actions.setProject(n);
    } catch (e) {
      toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  async deleteCollection(name: string) {
    try {
      if (state.scenario === "live") await collectionDelete(name);
      set((s) => ({
        assets: s.assets.map((a) => ({
          ...a,
          collections: a.collections.filter((c) => c !== name),
        })),
      }));
      if (state.scenario === "live") set({ projects: await projectsList() });
      if (state.project === name) await actions.setProject(null);
    } catch (e) {
      toast({ tone: "err", title: t("library.saveFailed"), description: String(e) });
    }
  },

  async exportZip(ids: string[]) {
    if (state.scenario !== "live") {
      toast({ tone: "info", title: t("library.exportZip"), description: t("prototype.notWired") });
      return;
    }
    try {
      const path = await assetsExportZip(ids);
      toast({ tone: "ok", title: t("library.exported", { count: ids.length }), description: path });
    } catch (e) {
      toast({ tone: "err", title: t("library.exportFailed"), description: String(e) });
    }
  },

  /** Shows the assets most similar to `id` in the Library. */
  async findSimilar(id: string) {
    if (state.scenario !== "live") {
      const a = findAsset(id);
      const words = new Set(
        (a?.prompt ?? "")
          .toLowerCase()
          .split(/\W+/)
          .filter((w) => w.length > 2),
      );
      const ids = state.assets
        .filter(
          (x) =>
            x.id !== id &&
            x.prompt
              .toLowerCase()
              .split(/\W+/)
              .some((w) => words.has(w)),
        )
        .map((x) => x.id);
      set({ similar: { to: id, source: "local", ids } });
      navigate("library");
      return;
    }
    try {
      const r = await assetsSimilar(id, null);
      set({ similar: { to: id, source: r.source, ids: r.items.map((x) => x.id) } });
      navigate("library");
    } catch (e) {
      toast({ tone: "err", title: t("library.similarFailed"), description: String(e) });
    }
  },

  clearSimilar() {
    set({ similar: null });
  },

  /** Opens a tool on the Tools page with these inputs. */
  openTool(tool: string, assetIds: string[], options?: Record<string, unknown>) {
    set({ toolRequest: { tool, assetIds, options, nonce: Date.now() } });
    navigate("tools");
  },

  /** Runs a media tool; the result joins the library (and the timeline of the project). */
  async runMediaTool(op: MediaOp, params: Record<string, unknown>): Promise<Asset> {
    const item = await mediaTool(op, params, state.project);
    const made = toAsset(item, catalog(), state.project);
    set((s) => ({ assets: [...s.assets.filter((a) => a.id !== made.id), made] }));
    return made;
  },

  /** A library item made by the core outside a job (SVG studio), added without a reload. */
  addItem(item: LibraryItem): Asset {
    const made = toAsset(item, catalog(), state.project);
    set((s) => ({ assets: [...s.assets.filter((a) => a.id !== made.id), made] }));
    return made;
  },

  /** "Continue clip": the clip's last frame becomes the start image of a new image-to-video job. */
  async continueClip(id: string) {
    const a = findAsset(id);
    if (!a || a.kind !== "video" || a.status !== "done") return;
    if (state.scenario !== "live") {
      actions.extractLastFrame(id);
      return;
    }
    try {
      const frame = await actions.runMediaTool("extract_frame", { asset_id: id, at: "last" });
      actions.useAsStartFrame(frame.id);
      if (a.prompt && !state.composer.prompt) actions.composer({ prompt: a.prompt });
      navigate("studio");
      toast({ tone: "ok", title: t("tools.continueReady") });
    } catch (e) {
      toast({ tone: "err", title: t("tools.failed"), description: toolError(e) });
    }
  },

  toggleReveal(id: string) {
    set((s) => {
      const revealed = new Set(s.revealed);
      if (!revealed.delete(id)) revealed.add(id);
      return { revealed };
    });
  },

  async setContentSetting(key: "hideExplicit" | "blurAll", on: boolean) {
    set(key === "hideExplicit" ? { hideExplicit: on } : { blurAll: on, revealed: new Set() });
    if (key === "hideExplicit" && state.scenario === "live") live.applyCatalog();
  },

  /** First page of the history for the current filter (merged into what is known). */
  async loadActivity() {
    const f = state.activityFilter;
    set({ activityLoad: "loading" });
    try {
      const page = await activityApi().list(queryOf(f, ACTIVITY_PAGE));
      set((s) => ({
        activities: upsert(s.activities, page ?? []),
        activityLoad: "ready",
        activityMore: (page ?? []).length >= ACTIVITY_PAGE,
      }));
    } catch {
      set({ activityLoad: "error" });
    }
  },

  /** The next page: entries older than the oldest one shown for this filter. */
  async loadMoreActivity() {
    const f = state.activityFilter;
    const shown = state.activities.filter((a) => matches(a, f));
    const before = shown.at(-1)?.createdAt;
    set({ activityLoad: "loading" });
    try {
      const page = (await activityApi().list(queryOf(f, ACTIVITY_PAGE, before))) ?? [];
      set((s) => ({
        activities: upsert(s.activities, page),
        activityLoad: "ready",
        activityMore: page.length >= ACTIVITY_PAGE,
      }));
    } catch {
      set({ activityLoad: "error" });
    }
  },

  setActivityFilter(patch: Partial<ActivityFilter>) {
    set((s) => ({ activityFilter: { ...s.activityFilter, ...patch } }));
    void actions.loadActivity();
  },

  /** The Activity page, at this entry when given. */
  openActivity(id?: string) {
    if (id) set({ activitySelected: id });
    actions.markActivitySeen();
    navigate("activity");
  },

  selectActivity(id: string | null) {
    set({ activitySelected: id });
  },

  /** Popover or Activity page looked at: failures so far no longer light the error dot. */
  markActivitySeen() {
    const now = Date.now();
    set({ activitySeenAt: now });
    globalThis.localStorage?.setItem(SEEN_KEY, String(now));
  },

  /** Hidden from the popover; the history keeps them. */
  async dismissActivity(ids: string[]) {
    if (!ids.length) return;
    set((s) => ({
      activities: s.activities.map((a) => (ids.includes(a.id) ? { ...a, dismissed: true } : a)),
    }));
    await activityApi()
      .dismiss(ids)
      .catch((e: unknown) =>
        toast({ tone: "err", title: t("activity.saveFailed"), description: String(e) }),
      );
  },

  async deleteActivity(ids: string[]) {
    try {
      await activityApi().remove(ids);
      set((s) => ({
        activities: s.activities.filter((a) => !ids.includes(a.id)),
        activitySelected:
          s.activitySelected && ids.includes(s.activitySelected) ? null : s.activitySelected,
      }));
    } catch (e) {
      toast({ tone: "err", title: t("activity.saveFailed"), description: String(e) });
    }
  },

  /** Settings › Clear history: every finished entry goes; running ones stay. */
  async clearActivity() {
    try {
      await activityApi().clear({ finishedOnly: true });
      set((s) => ({ activities: s.activities.filter(isActive), activitySelected: null }));
      toast({ tone: "ok", title: t("activity.cleared") });
    } catch (e) {
      toast({ tone: "err", title: t("activity.saveFailed"), description: String(e) });
    }
  },

  /**
   * Stops what the entry runs: its jobs, chain run or training. While it is still preparing in
   * this window the flow stops before the next submit; an orphan without anything to stop is
   * just marked cancelled.
   */
  async cancelActivity(id: string) {
    const a = state.activities.find((x) => x.id === id);
    if (!a || !isActive(a)) return;
    cancelRequested.add(id);
    try {
      if (state.scenario !== "live") {
        await activityApi().finish({ id, state: "cancelled" });
        return;
      }
      if (a.kind === "training" && a.links?.trainingId) await trainingCancel(a.links.trainingId);
      else if (a.links?.chainRunId) await chainCancel(a.links.chainRunId);
      else if (a.jobIds.length)
        // A job that just finished refuses the cancel; the others still stop.
        await Promise.all(a.jobIds.map((j) => jobCancel(j).catch(() => null)));
      else if (!flows.has(id)) await activityApi().finish({ id, state: "cancelled" });
    } catch (e) {
      toast({ tone: "err", title: t("jobs.cancelFailed"), description: String(e) });
    }
  },

  /**
   * Runs it again: the failed jobs through the router's retry, a chain run from its failed step,
   * a generation that never reached a provider from its stored request.
   */
  async retryActivity(id: string) {
    const a = state.activities.find((x) => x.id === id);
    if (!a) return;
    if (state.scenario !== "live") {
      toast({ tone: "info", title: t("jobs.retry"), description: t("prototype.notWired") });
      return;
    }
    try {
      if (a.kind === "chain" && a.links?.chainRunId) {
        await chainResume(a.links.chainRunId);
        return;
      }
      if (a.jobIds.length) {
        const failed = new Set(
          a.steps.filter((s) => s.jobId && s.state === "failed").map((s) => s.jobId as string),
        );
        const again = failed.size ? [...failed] : a.jobIds;
        await Promise.all(again.map((j) => retryJob(j)));
        return;
      }
      const req = jobRequestOf((await activityApi().get(id)).request);
      if (!req) throw new Error(t("activity.noRequest"));
      await live.run(req, a.count, undefined, undefined, "retry");
    } catch (e) {
      toast({ tone: "err", title: t("jobs.retryFailed"), description: toolError(e) });
    }
  },

  /** "Open in Composer": an output's settings, else the stored request (`recreate`). */
  async activityToComposer(id: string) {
    const a = state.activities.find((x) => x.id === id);
    if (!a) return;
    const out = a.outputs.map(findAsset).find((x) => x && isRecreatable(x));
    if (out && isRecreatable(out)) return recreateAsset(out);
    const req = jobRequestOf(
      await activityApi()
        .get(id)
        .then(
          (d) => d.request,
          () => null,
        ),
    );
    if (!req) {
      toast({ tone: "warn", title: t("jobs.noRecreate") });
      return;
    }
    const as = toAsset(
      {
        id: a.id,
        asset: null,
        job: {
          id: a.id,
          provider: req.provider,
          model: req.model,
          input: req.input,
          status: "waiting",
          error: null,
          progress: null,
          cost: null,
          cost_unit: null,
          created_at: a.createdAt / 1000,
        },
        refs: req.threads ?? [],
        loras: req.loras,
        createdAt: a.createdAt,
      },
      catalog(),
      state.project,
    );
    if (as.task !== "import" && as.task !== "extract") recreateAsset({ ...as, task: as.task });
  },

  /** `persist: false` while a slider is dragged; the commit saves. */
  setBackground(patch: Partial<Background>, persist = true) {
    set((s) => ({ background: { ...s.background, ...patch } }));
    if (!persist || !inTauri) return;
    const { on, dim } = state.background;
    void Promise.all([
      settingSet(SETTING_BG, String(on)),
      settingSet(SETTING_BG_DIM, String(dim)),
    ]).catch((e: unknown) =>
      toast({ tone: "err", title: t("providers.settingFailed"), description: String(e) }),
    );
  },

  refreshBudgets() {
    void live.loadBudgets();
  },
};

/** `recreate` for any asset-shaped record (an activity's request has no asset). */
function recreateAsset(a: Asset & { task: Task }, prompt?: string) {
  const modality = a.kind === "video" ? "video" : "image";
  const { model, exact } = findModel(catalog(), offersFor(catalog(), modality, a.task), a);
  const parts = recreateParts(a);
  const { character, outfit, phrase } = parts;
  // The prompt in plain "Image 2" form, and what each reference was for.
  const token = model && tokenOf(model, slotsOf(model, a.task));
  const text = readReferences(parts.text, token).prompt;
  const sent = model?.promptField === null ? undefined : a.input[model?.promptField ?? "prompt"];
  const { uses } = readReferences(typeof sent === "string" ? sent : "", token);
  const base: ComposerState = {
    ...state.composer,
    modality,
    task: a.task,
    modelKey: model ? modelKey(model, a.task) : "",
    prompt: prompt ?? text,
    camera: a.presets.find((p) => categoryOf(p) === "camera"),
    shot: a.presets.find((p) => categoryOf(p) === "shot"),
    filter: a.presets.find((p) => categoryOf(p) === "filter"),
    style: a.presets.find((p) => categoryOf(p) === "style"),
    slots: [],
    loras: a.loras.flatMap((l) => (l.id ? [{ id: l.id, name: l.name, scale: l.scale }] : [])),
    count: 1,
    character,
    outfit,
    phrase,
  };
  let c = model ? withOffer(base, model) : { ...base, offer: "" };
  let seed: string | undefined;
  if (model) {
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
    const refUses: NonNullable<ComposerState["refUses"]> = {};
    numberedSlots(slots).forEach((i, k) => {
      const id = c.slots[i];
      if (id && uses[k]) refUses[id] = uses[k];
    });
    c = { ...c, refUses };
    const values = recreateValues(model, a.input, a.seed);
    c = { ...c, values: { ...c.values, ...values } };
    const seedField = model.controls.find((x) => x.kind === "seed")?.field;
    seed = seedField && values[seedField] !== undefined ? String(values[seedField]) : undefined;
  }
  localStorage.setItem("ecru.composer.open", "1");
  navigate("studio");
  set({ composer: c, promptFocus: state.promptFocus + 1 });
  toast({
    tone: model ? "info" : "warn",
    title: t(exact ? "jobs.recreated" : model ? "jobs.recreatedOther" : "jobs.recreatedNoModel"),
    description: [exact ? a.modelName : model?.name, seed && t("jobs.seedFixed", { seed })]
      .filter(Boolean)
      .join(" · "),
  });
}

/** Router assets after a PATCH/review replace the cached copies' organisation fields. */
function applyRouterAssets(list: RouterAsset[]) {
  const by = new Map(list.map((a) => [a.id, a]));
  set((s) => ({
    assets: s.assets.map((x) => {
      const a = by.get(x.id);
      return a
        ? {
            ...x,
            tags: a.tags.split(/\s+/).filter(Boolean),
            notes: a.description,
            rating: a.rating ?? 0,
            reviewStatus: (a.status as Asset["reviewStatus"]) ?? "draft",
          }
        : x;
    }),
  }));
}

/** Router retry of one job; its placeholder takes the place of `replace` (the failed asset). */
async function retryJob(jobId: string, replace = jobId) {
  const job = await jobRetry(jobId);
  const refs = findAsset(replace)?.refs ?? [];
  set((s) => ({
    assets: [
      ...s.assets.filter((x) => x.id !== replace),
      {
        ...toAsset(
          { id: job.id, asset: null, job, refs: [], createdAt: job.created_at * 1000 },
          catalog(),
          s.project,
        ),
        refs,
      },
    ],
  }));
}

/** A stored activity request that is a `JobRequest` (Composer, Tools, Character Studio). */
function jobRequestOf(r: unknown): JobRequest | null {
  if (!r || typeof r !== "object") return null;
  const q = r as Partial<JobRequest>;
  if (typeof q.provider !== "string" || typeof q.model !== "string") return null;
  if (!q.input || typeof q.input !== "object") return null;
  const { activityId: _drop, ...rest } = q as JobRequest;
  void _drop;
  return {
    ...rest,
    threads: rest.threads ?? [],
    estimatedCostUsd: rest.estimatedCostUsd ?? null,
    project: rest.project ?? null,
  };
}

/**
 * Auto-tag is a TS-only LLM call: its entry is begun and finished here. A cancel (the generation
 * failed) closes it as cancelled; the run itself never settles then.
 */
function logAutoTag(
  run: { done: Promise<string[]>; cancel: () => void },
  project: string | null,
): { done: Promise<string[]>; cancel: () => void } {
  const act = activityLog.begin({ kind: "autoTag", source: "composer", project });
  void act.then((id) => id && activityLog.step({ id, key: "autoTag", state: "running" }));
  const close = (end: Omit<ActivityFinish, "id">, tags?: string[]) =>
    void act.then((id) => {
      if (!id) return;
      if (tags) activityLog.step({ id, key: "autoTag", state: "done", detail: tags.join(", ") });
      activityLog.finish({ id, ...end });
    });
  run.done.then(
    (tags) => close({ state: "done" }, tags),
    (e: unknown) => {
      const msg = activityLog.message(e);
      close({
        state: "failed",
        error: msg === "noProvider" ? t("autoTag.noProvider") : msg,
        errorStep: "autoTag",
      });
    },
  );
  return {
    done: run.done,
    cancel: () => {
      run.cancel();
      close({ state: "cancelled" });
    },
  };
}

/** An `activity-event` (core) or a change of the preview's log. */
function onActivity(a: Activity) {
  set((s) => ({ activities: upsert(s.activities, [a]) }));
}

/** The newest entries of every project for the popover; the Activity page loads by filter. */
async function loadRecentActivity() {
  try {
    const list = await activityApi().list({ limit: ACTIVITY_START, includeDismissed: true });
    set((s) => ({ activities: upsert(s.activities, list ?? []), activityLoad: "ready" }));
  } catch {
    // Older core or router down: the popover fills from events.
  }
}

/** Activities whose TS flow (preflight, submits) still runs in this window. */
const flows = new Set<string>();
/** Cancel asked while the flow was still preparing: it stops before the next submit. */
const cancelRequested = new Set<string>();
export class ActivityCancelled extends Error {}

/** Core errors start with a source (`router:`, `ffmpeg:`); the UI shows the message. */
export const toolError = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^(router|ffmpeg|budget):/, "");

/** Undo window of the delete toast. */
const UNDO_MS = 10_000;
let lastDeleted: string[] = [];
let focusSeq = 0;

function drop(ids: string[], announce = true) {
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
  if (announce) toast({ tone: "info", title: t("jobs.deleted", { count: ids.length }) });
}

/* Live mode: Rust core commands and events. */

/** Items per `library_page` call; the timeline renders as pages arrive. */
export const PAGE_SIZE = 500;

/** The model the Composer had before the restart, while it is still offered. */
function restored(models: CatalogModel[]): ComposerState | null {
  const r = restoreLast(models, composerSettings[SETTING_LAST_MODEL]);
  return r && r.model.modality !== "audio" ? composerOn(r.model, r.task) : null;
}

const DRAFT_KEY = "ecru.composerDraft";

/** Reload button: the Composer as it is survives the reload (session storage, this window only). */
export function saveDraft() {
  globalThis.sessionStorage?.setItem(DRAFT_KEY, JSON.stringify(state.composer));
}

function takeDraft(): ComposerState | null {
  const raw = globalThis.sessionStorage?.getItem(DRAFT_KEY);
  if (!raw) return null;
  globalThis.sessionStorage.removeItem(DRAFT_KEY);
  try {
    return JSON.parse(raw) as ComposerState;
  } catch {
    return null;
  }
}

/** Saves the Composer's model so it survives restarts (live only). */
function remember() {
  const c = state.composer;
  if (state.scenario !== "live" || !inTauri || !c.offer) return;
  const value = JSON.stringify({ modality: c.modality, task: c.task, offer: c.offer });
  if (composerSettings[SETTING_LAST_MODEL] === value) return;
  composerSettings = { ...composerSettings, [SETTING_LAST_MODEL]: value };
  void settingSet(SETTING_LAST_MODEL, value).catch(() => undefined);
}
/** Remembers the provider picked for a merged model (in memory everywhere, saved when live). */
function rememberProvider(key: string, provider: string) {
  if (!key || providerChoices(composerSettings)[key] === provider) return;
  const value = JSON.stringify({ ...providerChoices(composerSettings), [key]: provider });
  composerSettings = { ...composerSettings, [SETTING_PROVIDER_CHOICE]: value };
  if (state.scenario === "live" && inTauri)
    void settingSet(SETTING_PROVIDER_CHOICE, value).catch(() => undefined);
}
let started = false;
let libraryRun = 0;
let catalogRun = 0;

/**
 * A media package that can run jobs: valid, with a router spec and a key (or none needed). Text-only
 * and trainer-only packages do not count; a local server counts only while it offers templates.
 */
const usableMedia = (p: Catalog["providers"][number]) =>
  p.errors.length === 0 &&
  p.routerSpec.state !== "none" &&
  p.capabilities.some((c) => c === "image" || c === "video" || c === "audio") &&
  (p.auth === "none" || p.keys.some((k) => k.set)) &&
  (!p.local || !!fullCatalog?.states.some((s) => s.provider === p.id && s.entries.length));

let starter: (Preset & { since?: number })[] | null = null;
const samplePresets = (): (Preset & { since?: number })[] =>
  (starter ??= STARTER.map((p) => ({ ...p, label: t(`presets.starter.${p.name}` as TKey) })));

/** Presets of the current scenario. */
export const presetsOf = (s: Pick<State, "scenario" | "presets">) =>
  s.scenario === "live" ? s.presets : samplePresets();

/** Resolves when a submitted job is done (its output assets) or rejects when it fails. */
/** Job id → tags its results get when the job finishes (a character's name, auto-tags). */
const jobTags = new Map<string, string[]>();
/** Jobs still waiting for their auto-tags, and those of them already done (their result ids). */
const autoPending = new Set<string>();
const doneBeforeTags = new Map<string, string[]>();

function tagJob(jobId: string, tags: string[]) {
  autoPending.delete(jobId);
  const made = doneBeforeTags.get(jobId);
  doneBeforeTags.delete(jobId);
  if (!made) {
    if (tags.length) jobTags.set(jobId, [...(jobTags.get(jobId) ?? []), ...tags]);
    return;
  }
  if (made.length && tags.length)
    void assetsTag(made, tags, [])
      .then(applyRouterAssets)
      .catch(() => undefined);
}
const waiters = new Map<string, { resolve: (a: Asset[]) => void; reject: (e: Error) => void }>();
/** Terminal job events, in case one arrives before its waiter is registered. */
const finished = new Map<string, JobEvent>();
export function awaitJob(id: string): Promise<Asset[]> {
  return new Promise<Asset[]>((resolve, reject) => {
    waiters.set(id, { resolve, reject });
    const e = finished.get(id);
    if (e) settle(e);
  });
}
function settle(e: JobEvent) {
  const w = waiters.get(e.id);
  if (!w) {
    finished.set(e.id, e);
    if (finished.size > 200) finished.delete(finished.keys().next().value ?? "");
    return;
  }
  waiters.delete(e.id);
  finished.delete(e.id);
  if (e.phase === "done")
    w.resolve(e.items.map((it: LibraryItem) => toAsset(it, catalog(), state.project)));
  else w.reject(new Error(e.job.error ?? e.phase));
}

export class PreflightError extends Error {}

/** The asset id of a router "no asset `<id>`" error, else null. */
export const missingAsset = (msg: string): string | null =>
  /no asset `([0-9a-f]+)`/.exec(msg)?.[1] ?? null;

export const live = {
  async start() {
    if (!inTauri) return;
    if (!started) {
      started = true;
      void onJobEvent(live.onJob);
      void coreActivity.listen((a) => {
        if (state.scenario === "live") onActivity(a);
      });
      void onSpendChanged(() => void live.loadSpend());
      // Chain steps make assets without a job event (local upscale, edits): reload the library when
      // a run has new results, and report the end of hires runs started here.
      const seen = new Map<string, number>();
      void onChainEvent((run) => {
        const made = run.states.reduce((n, s) => n + s.assetIds.length, 0);
        if (made > (seen.get(run.id) ?? 0)) void live.loadLibrary(true);
        seen.set(run.id, made);
        if (!hiresRuns.has(run.id) || run.state === "running") return;
        hiresRuns.delete(run.id);
        if (run.state === "done") toast({ tone: "ok", title: t("hires.done") });
        else if (run.state === "failed") {
          const err = run.states.find((s) => s.state === "failed")?.error;
          toast({
            tone: "err",
            title: t("hires.failed"),
            description: err ? stepError(err) : undefined,
          });
        }
      });
      void onTrainingEvent((tr) => {
        void live.loadSpend();
        set((s) => ({
          trainings: [tr, ...s.trainings.filter((x) => x.id !== tr.id)],
        }));
        if (tr.state === "succeeded") {
          void live.loadLoras();
          toast({ tone: "ok", title: t("training.done"), description: tr.name });
        } else if (tr.state === "failed") {
          toast({ tone: "err", title: t("training.failed"), description: tr.error ?? tr.name });
        }
      });
      void onRouterStatus((s) => {
        if (s.state === "healthy" && state.scenario === "live" && state.library !== "ready")
          void live.loadLibrary(true);
        if (s.state === "healthy" && state.scenario === "live") {
          void live.loadPresets();
          void live.loadReferences();
        }
      });
      void onAssetsPatched(applyRouterAssets);
      void appMenu(t("nav.settingsMenu")).catch(() => undefined);
      void trayLabels({
        show: t("tray.show"),
        quit: t("tray.quit"),
        running: t("tray.running"),
        idle: t("tray.idle"),
        doneTitle: t("tray.doneTitle"),
        failedTitle: t("tray.failedTitle"),
        doneBody: t("tray.doneBody"),
        keepsRunningTitle: t("tray.keepsRunningTitle"),
        keepsRunningBody: t("tray.keepsRunningBody"),
      }).catch(() => undefined);
    }
    const settings = (await settingsGet().catch(() => null)) ?? {};
    composerSettings = settings;
    set({
      hideExplicit: settings["catalog.hideExplicit"] === "true",
      blurAll: blurAllOf(settings),
      background: backgroundOf(settings),
      project: settings["project.current"] || null,
    });
    void projectsList()
      .then((projects) => set({ projects: projects ?? [] }))
      .catch(() => undefined);
    await live.loadTrash();
    await Promise.all([live.loadCatalog(false), live.loadLibrary(false)]);
    void live.loadBudgets();
    void live.loadSpend();
    void live.loadPresets();
    void live.loadReferences();
    void live.loadLoras();
    void live.loadTrainings();
    void loadRecentActivity();
    const old = expired(state.trash, Number(settings[SETTING_TRASH_DAYS] ?? 0), Date.now());
    if (old.length) void actions.purge(old);
  },

  async loadTrash() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      const list = await trashList();
      set({
        trash: list.map((e) => ({
          id: e.assetId,
          kind: e.kind,
          path: e.originalPath,
          deletedAt: e.deletedAt,
          missing: e.missing,
          asset: e.item ? toAsset(e.item, catalog(), null) : null,
        })),
      });
    } catch {
      // Retried with the next delete or start.
    }
  },

  async loadSpend() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      set({ spend: (await spendEntries(monthStart(new Date()))) ?? [] });
    } catch {
      // app.db is local; the top bar keeps the last sums.
    }
  },

  async loadLoras() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      const [loras, usage] = await Promise.all([lorasList(), loraUsage()]);
      loraLibrary = loras ?? [];
      set({ loras: loraLibrary, loraUsage: usage ?? {} });
    } catch {
      // app.db is local; a failure here only means the list stays as it was.
    }
  },

  async loadTrainings() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      const [trainers, trainings] = await Promise.all([trainersList(), trainingsList()]);
      set({ trainers: trainers ?? [], trainings: trainings ?? [] });
      if (!leftoversChecked) {
        leftoversChecked = true;
        const pods = [
          ...new Set((trainers ?? []).filter((x) => x.spec.pod && x.keySet).map((x) => x.provider)),
        ];
        const found = await Promise.all(pods.map((p) => podOrphans(p).catch(() => [])));
        const count = found.flat().length;
        if (count)
          toast({
            tone: "warn",
            title: t("training.leftoversToast", { count }),
            description: t("training.leftoversToastBody"),
          });
      }
    } catch {
      // Same as above.
    }
  },

  /** Router snippets as presets; each starter version is seeded once (deleted starters stay deleted). */
  async loadPresets() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      let list = (await snippetsList()) ?? [];
      const settings = (await settingsGet().catch(() => null)) ?? {};
      const seeded = settings["presets.seeded"];
      if (seeded !== String(STARTER_VERSION)) {
        const have = new Set(list.map((x) => x.name));
        for (const p of startersToSeed(samplePresets(), seeded, have))
          await snippetSave(p.name, p.text, p.label);
        await settingSet("presets.seeded", String(STARTER_VERSION));
        list = (await snippetsList()) ?? [];
      }
      set({
        presets: list
          .filter((x) => categoryOf(x.name))
          .map((x) => ({ name: x.name, text: x.text, label: x.description || x.name })),
      });
    } catch {
      // The router is not up yet; the healthy event loads them.
    }
  },

  async loadReferences() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      const [references, characters] = await Promise.all([referencesList(), charactersList()]);
      // Images in the trash stay in the character (the core keeps them on save) but are not shown.
      const trashed = new Set(state.trash.map((x) => x.id));
      set({
        references: references ?? [],
        characters: (characters ?? []).map((c) => ({
          ...c,
          images: c.images.filter((i) => !trashed.has(i.assetId)),
        })),
      });
    } catch {
      // Same as above: retried when the router turns healthy.
    }
  },

  /** Reads the ComfyUI server's models again (/object_info) and rebuilds its templates. */
  async refreshLocal(provider: string) {
    await localTest(provider).catch(() => undefined);
    await live.loadCatalog(false);
  },

  /**
   * Also called after keys or packages change (onboarding, Settings), so the Studio needs no
   * restart. Only the newest of overlapping loads lands.
   */
  async loadCatalog(force: boolean) {
    const run = ++catalogRun;
    set({ catalogState: "loading" });
    try {
      const loaded = await loadCatalog(force);
      if (run !== catalogRun) return;
      fullCatalog = loaded;
      void refreshArenaPicks(loaded.models);
      set({
        hasProvider: fullCatalog.providers.some(usableMedia),
        catalogState: "ready",
        // A local server that is off is not an error: its templates just are not offered.
        catalogError:
          fullCatalog.states.find((st) => st.error && !st.entries.length && st.kind !== "workflows")
            ?.error ?? null,
      });
      live.applyCatalog();
      void live.loadBalances();
    } catch (e) {
      if (run !== catalogRun) return;
      set({ catalogState: "error", catalogError: String(e), hasProvider: false });
    }
  },

  /** Usable models: from providers with a key (or none needed), minus explicit ones when hidden. */
  applyCatalog() {
    if (!fullCatalog) return;
    const usable = new Set(fullCatalog.providers.filter(usableMedia).map((p) => p.id));
    const models = visibleModels(
      fullCatalog.models.filter((m) => usable.has(m.provider)),
      state.hideExplicit,
    );
    const draft = takeDraft();
    const keep = models.some((m) => offerKey(m) === state.composer.offer);
    set((s) => ({
      catalog: models,
      composer:
        draft && models.some((m) => offerKey(m) === draft.offer)
          ? draft
          : keep
            ? s.composer
            : (restored(models) ?? withModel(liveComposer(models), models, undefined)),
      assets: s.assets.map((a) => {
        const m = models.find((x) => x.provider === a.provider && x.model === a.model);
        return m ? { ...a, modelName: m.name, content: m.content } : a;
      }),
    }));
    void live.refreshPrice();
  },

  async loadLibrary(refresh: boolean) {
    const run = ++libraryRun;
    const project = state.project;
    set({ library: "loading", libraryError: null });
    try {
      let offset = 0;
      let all: Asset[] = [];
      for (;;) {
        const page = await libraryPage(project, offset, PAGE_SIZE, refresh && offset === 0);
        if (run !== libraryRun) return;
        if (!page) throw new Error("no response from the core");
        all = all.concat(page.items.map((it) => toAsset(it, catalog(), project)));
        offset += page.items.length;
        // Oldest first for the timeline; pages arrive newest first.
        set({ assets: [...all].reverse() });
        if (!page.items.length || offset >= page.total) break;
      }
      for (const a of all) if (a.status === "running") progress.delete(a.id);
      set({ library: "ready" });
    } catch (e) {
      if (run === libraryRun) set({ library: "error", libraryError: String(e) });
    }
  },

  /** Balances of providers with a balance request and a key; a failed request just leaves it out. */
  async loadBalances() {
    if (!fullCatalog || state.scenario !== "live") return;
    const withBalance = fullCatalog.providers.filter((p) => p.balance && p.keys.some((k) => k.set));
    const found = await Promise.all(
      withBalance.map(async (p) => [p.id, await providerBalance(p.id).catch(() => null)] as const),
    );
    const balances: Record<string, number> = {};
    for (const [id, usd] of found) if (typeof usd === "number") balances[id] = usd;
    set({ balances });
  },

  async loadBudgets() {
    if (!inTauri || state.scenario !== "live") return;
    try {
      set({ budgets: (await budgetsGet(state.project)) ?? [] });
    } catch {
      set({ budgets: [] });
    }
  },

  /** The provider's free quote for any model and input (Character Studio steps); null without one. */
  async quote(model: CatalogModel, input: Record<string, unknown>): Promise<number | null> {
    const spec = fullCatalog?.providers.find((p) => p.id === model.provider)?.quote;
    return spec && state.scenario === "live" ? quoteOf(model, spec, input) : null;
  },

  /** Lazy model details and price (OpenRouter images) and the provider's free quote for the exact price. */
  async refreshPrice() {
    const opened = currentModel(state);
    if (!opened || !fullCatalog || state.scenario !== "live") return;
    const full = await modelDetail(fullCatalog, opened);
    // Same promise every call: swap once, or each swap would schedule the next refresh.
    if (full && fullCatalog && !state.catalog.includes(full)) {
      const swap = (x: CatalogModel) => (offerKey(x) === offerKey(full) ? full : x);
      fullCatalog = { ...fullCatalog, models: fullCatalog.models.map(swap) };
      set((s) => ({ catalog: s.catalog.map(swap) }));
    }
    const m = currentModel(state);
    if (!m || !fullCatalog) return;
    if (!m.pricing) {
      const priced = await modelPrice(fullCatalog, m);
      if (priced?.pricing) {
        const swap = (x: CatalogModel) =>
          offerKey(x) === offerKey(priced)
            ? { ...x, pricing: priced.pricing, priceHint: priced.priceHint }
            : x;
        fullCatalog = { ...fullCatalog, models: fullCatalog.models.map(swap) };
        set((s) => ({ catalog: s.catalog.map(swap) }));
      }
    }
    const spec = fullCatalog.providers.find((p) => p.id === m.provider)?.quote;
    if (!spec) return;
    const model = currentModel(state);
    if (!model) return;
    const input = composedInput(state, model);
    const key = quoteKey(model, input);
    if (state.quote?.key === key) return;
    const usd = await quoteOf(model, spec, input);
    if (usd !== null && currentModel(state) === model) set({ quote: { key, usd } });
  },

  async generate() {
    const model = currentModel(state);
    if (!model || state.submitting) return;
    const c = state.composer;
    const input = composedInput(state, model);
    const slots = slotsOf(model, c.task);
    const threads = slots.flatMap((s, i) => {
      const id = c.slots[i];
      return id && s.role !== "mask"
        ? [
            {
              sourceAssetId: id,
              role: s.role === "video" ? "reference" : s.role,
              slotField: s.field,
            },
          ]
        : [];
    });
    // Hires after generation: in the same ComfyUI graph when the family has a template, else a chain
    // on each result once it is done.
    const hires = hiresState();
    const hiresGraph =
      hires.composer && model.modality === "image"
        ? inGraphHires(
            catalog(),
            model,
            input,
            c.values,
            hires.settings,
            sentPrompt(c),
            c.loras.map((l) => ({ ref: loraRef(l.id), scale: l.scale })),
          )
        : null;
    const hiresLater = hires.composer && model.modality === "image" && !hiresGraph;
    const req: JobRequest = {
      provider: model.provider,
      model: model.model,
      input: hiresGraph ?? input,
      estimatedCostUsd: jobEstimate(state),
      project: state.project,
      threads,
      loras: c.loras.map((l) => ({ loraId: l.id, name: l.name, scale: l.scale })),
    };
    const uploading =
      !!model.lora?.source.includes("provider_upload") &&
      c.loras.some((l) => loraLibrary.find((x) => x.id === l.id)?.sourceKind === "localFile");
    const ch = state.characters.find((x) => x.id === c.character);
    const charTag = ch && characterTag(ch.name);
    // Auto-tag runs next to the job and never holds it up; its tags follow the results.
    const auto =
      autoTagOn() && c.prompt.trim()
        ? logAutoTag(
            autoTags(
              c.prompt,
              vocabularyOf(state.assets.flatMap((a) => a.tags)),
              charTag ? [charTag] : [],
            ),
            state.project,
          )
        : null;
    set({ submitting: true, preflight: { state: "checking", uploading } });
    try {
      const ids = await live.run(req, c.count, (preflight) => set({ preflight }), charTag);
      if (hiresLater)
        hiresFollowUp(
          ids.map((id) => awaitJob(id)),
          hires.settings,
          catalog,
          state.project,
          (e) =>
            toast({
              tone: "err",
              title: t("hires.failed"),
              description: e instanceof Error ? e.message : String(e),
            }),
        );
      if (auto) {
        ids.forEach((id) => autoPending.add(id));
        auto.done.then(
          (tags) => ids.forEach((id) => tagJob(id, tags)),
          (err: unknown) => {
            ids.forEach((id) => tagJob(id, []));
            const msg = err instanceof Error ? err.message : String(err);
            toast({
              tone: "info",
              title: t("autoTag.failed"),
              description: msg === "noProvider" ? t("autoTag.noProvider") : msg,
            });
          },
        );
      }
    } catch (e) {
      auto?.cancel();
      if (e instanceof ActivityCancelled) {
        set({ preflight: { state: "idle" } });
        return;
      }
      const msg = String(e instanceof Error ? e.message : e);
      // An input the router no longer has (deleted for good, lost in a restore): empty its slot,
      // drop it from the characters, and say so instead of failing the same way on every run.
      const gone = missingAsset(msg);
      if (gone) {
        set((s) => ({
          preflight: { state: "idle" },
          composer: { ...s.composer, slots: s.composer.slots.map((x) => (x === gone ? null : x)) },
          characters: s.characters.map((ch) => ({
            ...ch,
            images: ch.images.filter((i) => i.assetId !== gone),
          })),
        }));
        void live.loadReferences();
        toast({
          tone: "warn",
          title: t("composer.assetGone"),
          description: t("composer.assetGoneHint"),
        });
        return;
      }
      set({ preflight: { state: "blocked", message: msg } });
      toast({
        tone: "err",
        title: t(
          msg.startsWith("budget:")
            ? "composer.blocker.budget"
            : e instanceof PreflightError
              ? "composer.preflightFailed"
              : "jobs.submitFailed",
        ),
        description: msg.replace(/^(budget|router):/, ""),
      });
    } finally {
      set({ submitting: false });
    }
  },

  /**
   * Preflight, then `count` jobs; adds running placeholders and returns the job ids. `tag`: added
   * to the job's results (a character's name, F5). The activity is begun here, before the
   * preflight, so the popover shows the entry at once; the core appends its steps and job ids and
   * finishes it when the jobs end. Failures before any job exists are finished here.
   */
  async run(
    req: JobRequest,
    count: number,
    onPreflight?: (p: PreflightState) => void,
    tag?: string,
    source: ActivitySource = "composer",
  ): Promise<string[]> {
    const act =
      req.activityId ??
      (await activityLog.begin({
        kind: "generate",
        source,
        provider: req.provider,
        model: req.model,
        count,
        project: req.project,
        request: req,
      }));
    const r: JobRequest = act ? { ...req, activityId: act } : req;
    const ids: string[] = [];
    if (act) flows.add(act);
    try {
      const pf = await jobPreflight(r);
      if (!pf.ready) {
        const message = pf.problems.join(" · ");
        onPreflight?.({ state: "blocked", message });
        throw new PreflightError(message);
      }
      onPreflight?.({ state: pf.skipped ? "skipped" : "ok", downscaled: pf.downscaled });
      for (let k = 0; k < count; k++) {
        if (act && cancelRequested.has(act)) throw new ActivityCancelled();
        const job = await jobSubmit(r);
        ids.push(job.id);
        if (tag) jobTags.set(job.id, [tag]);
        const placeholder = toAsset(
          { id: job.id, asset: null, job, refs: r.threads, createdAt: job.created_at * 1000 },
          catalog(),
          state.project,
        );
        set((s) => ({
          assets: s.assets.some((a) => a.id === job.id) ? s.assets : [...s.assets, placeholder],
        }));
      }
    } catch (e) {
      if (act) {
        const error = activityLog.message(e);
        if (e instanceof ActivityCancelled) {
          if (!ids.length) activityLog.finish({ id: act, state: "cancelled" });
          // The jobs already sent were cancelled; no more come (the core stops waiting for them).
          else activityLog.step({ id: act, key: "submit", state: "failed", detail: "cancelled" });
        } else if (!ids.length)
          activityLog.finish({
            id: act,
            state: "failed",
            error,
            errorStep: String(e).includes("budget:")
              ? "budget"
              : e instanceof PreflightError
                ? "preflight"
                : "submit",
          });
        // Some jobs run: they finish the entry; the missing ones are on record.
        else activityLog.step({ id: act, key: "submit", state: "failed", detail: error });
      }
      throw e;
    } finally {
      if (act) {
        flows.delete(act);
        cancelRequested.delete(act);
      }
    }
    void live.loadBudgets();
    return ids;
  },

  onJob(e: JobEvent) {
    if (state.scenario !== "live") return;
    if (e.phase === "done" || e.phase === "failed" || e.phase === "cancelled") {
      const tags = jobTags.get(e.id);
      jobTags.delete(e.id);
      const made = e.phase === "done" ? e.items.filter((it) => it.asset).map((it) => it.id) : [];
      if (autoPending.has(e.id)) doneBeforeTags.set(e.id, made);
      if (tags?.length && made.length)
        void assetsTag(made, tags, [])
          .then(applyRouterAssets)
          .catch(() => undefined);
      settle(e);
    }
    const ours =
      !state.project || e.job.save_to?.collection?.toLowerCase() === state.project.toLowerCase();
    if (!ours) return;
    if (e.phase === "done" && e.items.length) {
      const made = e.items.map((it: LibraryItem) => toAsset(it, catalog(), state.project));
      markFinished(made.map((m) => m.id));
      set((s) => ({
        assets: [
          ...s.assets.filter((a) => a.id !== e.id && !made.some((m) => m.id === a.id)),
          ...made,
        ],
        selected: s.selected === e.id ? (made[0]?.id ?? null) : s.selected,
      }));
      toast({
        tone: "ok",
        title: t("jobs.finished"),
        description: t("jobs.finishedBody", { model: made[0]?.modelName ?? e.job.model }),
      });
      void live.loadBudgets();
      void live.loadBalances();
      if (e.items.some((it) => it.loras?.length)) void live.loadLoras();
      return;
    }
    const next = toAsset(
      { id: e.id, asset: null, job: e.job, refs: [], createdAt: e.job.created_at * 1000 },
      catalog(),
      state.project,
    );
    set((s) => {
      const prev = s.assets.find((a) => a.id === e.id);
      const merged = prev ? { ...next, refs: prev.refs } : next;
      // A job done without outputs has nothing to show (and is not running).
      if (e.phase === "cancelled" || e.phase === "done")
        return { assets: s.assets.filter((a) => a.id !== e.id) };
      return {
        assets: prev ? s.assets.map((a) => (a.id === e.id ? merged : a)) : [...s.assets, merged],
      };
    });
    if (e.phase === "failed")
      toast({ tone: "err", title: t("jobs.failed"), description: e.job.error ?? e.job.model });
  },
};

void activityMock.listen((a) => {
  if (state.scenario !== "live") onActivity(a);
});
setActivityLive(initialScenario === "live");
if (initialScenario === "live") void live.start();
else {
  seedActivityMock(initialAssets);
  void loadRecentActivity();
}

/**
 * The provider's free quote for an input. Local references are first replaced by what the router's
 * upload returns for this provider (spicy:// URI, data: URI), so edit prices that grow with the
 * references are exact; the router reuses that upload for the job. Null when it cannot be quoted.
 */
export async function quoteOf(
  model: CatalogModel,
  spec: NonNullable<Catalog["providers"][number]["quote"]>,
  input: Record<string, unknown>,
): Promise<number | null> {
  let resolved = input;
  const text = JSON.stringify(input);
  if (text.includes("{{asset:") || text.includes("{{lora:")) {
    try {
      resolved = await quoteInput(model.provider, input);
    } catch {
      return null;
    }
  }
  return quotePrice(model.provider, spec, model.model, resolved);
}

/** Lets the Composer refresh the price after edits without each component wiring it up. */
let priceTimer: ReturnType<typeof setTimeout> | undefined;
subscribe(() => {
  if (state.scenario !== "live") return;
  clearTimeout(priceTimer);
  priceTimer = setTimeout(() => void live.refreshPrice(), 400);
});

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
