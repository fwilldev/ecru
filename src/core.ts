import type { ProgressInfo } from "./data/progress";
import type { ModelNotesFile } from "./data/favorites";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { CatalogEntry, Override } from "./catalog/schema";
import type { FetchResult } from "./catalog/source";
import type { ContentLevel } from "./catalog/types";

export type RouterState = "starting" | "healthy" | "restarting" | "failed" | "stopped";

export interface RouterStatus {
  state: RouterState;
  port: number | null;
  version: string | null;
  error: string | null;
  backup: string | null;
}

export interface FfmpegStatus {
  platform: string;
  ffmpeg: { path: string; version: string } | null;
  ffprobe: { path: string; version: string } | null;
}

export const routerStatus = () => invoke<RouterStatus>("router_status");
/** First view ready: the core shows the main window and closes the startup window. */
export const appReady = () => invoke<null>("app_ready");
export const onRouterStatus = (cb: (s: RouterStatus) => void): Promise<UnlistenFn> =>
  listen<RouterStatus>("router-status", (e) => cb(e.payload));
export const ffmpegStatus = () => invoke<FfmpegStatus>("ffmpeg_status");
export const exportDiagnostics = () => invoke<string>("export_diagnostics");

export interface AppInfo {
  version: string;
  commit: string;
  channel: string;
}

export interface UpdateInfo {
  version: string;
  notes: string | null;
  date: string | null;
}

export const appInfo = () => invoke<AppInfo>("app_info");
export const updateCheck = () => invoke<UpdateInfo | null>("update_check");
export const updateInstall = () => invoke<null>("update_install");

export interface KeyStatus {
  name: string;
  set: boolean;
  /** provider.yaml `auth.optional_env`: an extra secret the provider works without. */
  optional?: boolean;
}

export type RouterSpecState =
  | { state: "package" }
  | { state: "builtin" }
  | { state: "none" }
  | { state: "invalid"; error: string };

export type CatalogKind = "static" | "declarative" | "script" | "workflows" | "none";

export interface ProviderInfo {
  id: string;
  name: string;
  origin: "builtin" | "user";
  path: string;
  docs: string | null;
  terms: string | null;
  capabilities: string[];
  /** `key`, `none`, `oauth` (browser sign-in) or `account` (reserved). */
  auth: string | null;
  keys: KeyStatus[];
  /** Resolved by the core: `affiliate` = labelled partner link (package flag and id set). */
  /** `recommendIn`: where "Recommended" shows (`config/affiliates.yaml`); absent = everywhere. */
  signup: { url: string; affiliate: boolean; recommendIn?: RecommendScope[] } | null;
  /** One of the required providers: listed first in onboarding. */
  required?: boolean;
  /** A free key check exists (`providerKeyCheck`). */
  keyCheck?: boolean;
  /** Debug builds only (the mock provider). */
  devOnly?: boolean;
  routerSpec: RouterSpecState;
  catalog: CatalogKind;
  /** catalog.yaml `quote`: one, or one per group of models (`match`). */
  quote: QuoteSpec | QuoteSpec[] | null;
  /** provider.yaml declares a balance request (`providerBalance`). */
  balance: boolean;
  /** provider.yaml `lora`: local LoRA files go through the router's upload. */
  lora?: {
    upload: boolean;
    upload_ttl_secs?: number;
    import?: { url: string; result: string } | null;
  } | null;
  /** provider.yaml `references`: larger reference images go as a downscaled JPEG. */
  references?: { max_inline_bytes: number } | null;
  /** training.yaml: LoRA trainers. */
  training?: { trainers: TrainerSpec[] } | null;
  overrides: Override[];
  /** provider.yaml `content`: level for models no other rule rates. */
  content: ContentLevel | null;
  /** llm.yaml (config/schemas/llm.schema.json): text models for the prompt AI, Phase 5. */
  llm: LlmSpec | null;
  /** provider.yaml `local`: a server the user runs (Settings › Local). */
  local?: { api: string; urlEnv: string; defaultUrl?: string | null } | null;
  /** Workflow templates (ComfyUI packages). */
  workflows?: number;
  errors: string[];
  /** Skipped templates (the package stays usable). */
  warnings?: string[];
}

export interface LlmSpec {
  api: "openai" | "openai-responses" | "claude-code";
  base_url?: string;
  key_env?: string;
  models: { url?: string; items?: string; id?: string; where?: Record<string, string> };
  default_model: string;
  /** Suggestion for the chat (a model that can call tools); missing = `default_model`. */
  chat_default_model?: string;
}

export interface QuoteSpec {
  url: string;
  body: Record<string, unknown>;
  price: string;
  /** Model ids (globs) this quote prices; default every model. */
  match?: string | string[];
  /** Removed from the model id before it is sent (e.g. `video:`). */
  strip_prefix?: string;
}

export interface CatalogState {
  provider: string;
  kind: CatalogKind;
  entries: CatalogEntry[];
  fetchedAt: number | null;
  stale: boolean;
  error: string | null;
}

export const providersList = () => invoke<ProviderInfo[]>("providers_list");

/** Settings › Local: one row per package with `local` (ComfyUI). */
export interface LocalInfo {
  provider: string;
  name: string;
  api: string;
  url: string;
  defaultUrl: string | null;
  lorasDir: string;
  /** Env name of the optional token in the key store. */
  token: string | null;
  tokenSet: boolean;
  templates: number;
  warnings: string[];
  /** `command` tools (local trainers): folder, program, default program, trainers. */
  dir: string;
  program: string;
  defaultProgram: string | null;
  trainers: number;
  /** GPU memory in GB (entered or detected) for the trainer presets. */
  vramGb: number | null;
  /** Ecru's data folder; the ComfyUI LoRA folder must not be in it. */
  dataDir: string;
}

export interface LocalTest {
  version: string | null;
  os: string | null;
  devices: { name: string; kind: string; vramTotal: number; vramFree: number }[];
  models: Record<"checkpoints" | "diffusionModels" | "vae" | "textEncoders" | "loras", number>;
  templates: number;
  /** Template id → node classes the server lacks. */
  missing: Record<string, string[]>;
}

export const localList = () => invoke<LocalInfo[]>("local_list");
/** Saves URL and LoRA folder; true when the router restarted for a new URL. */
export const localSet = (provider: string, url: string, lorasDir: string) =>
  invoke<boolean>("local_set", { provider, url, lorasDir });
export const localToolSet = (
  provider: string,
  dir: string,
  program: string,
  vramGb: number | null,
) => invoke<boolean>("local_set", { provider, dir, program, vramGb });
/** This computer's NVIDIA GPU (`nvidia-smi`), or null. */
export const localVramDetect = () =>
  invoke<{ name: string; vramGb: number } | null>("local_vram_detect");
/** Checks a local tool's folder and program; returns the program's version line. */
export const localCheck = (provider: string, dir: string, program: string) =>
  invoke<string>("local_check", { provider, dir, program });
export const localTest = (provider: string, url?: string) =>
  invoke<LocalTest>("local_test", { provider, url });
/** A folder ComfyUI reads LoRAs from (`/internal/folder_paths`) and whether it exists here. */
export interface LoraFolder {
  path: string;
  exists: boolean;
}
/** LoRA folders of a ComfyUI on this computer; empty for other servers or old ComfyUI versions. */
export const localLoraFolders = (provider: string, url?: string) =>
  invoke<LoraFolder[]>("local_lora_folders", { provider, url });
/** Saves an imported API-format workflow as a template of `provider`; returns its id. */
export const workflowSave = (provider: string, manifest: Record<string, unknown>, graph: unknown) =>
  invoke<string>("workflow_save", { provider, manifest, graph });
export const providersRescan = () => invoke<ProviderInfo[]>("providers_rescan");
export const catalogList = (force = false, provider?: string) =>
  invoke<CatalogState[]>("catalog_list", { force, provider });
/** One model's lazy details (catalog.yaml source `detail`); null when none are pending. */
export const catalogDetail = (provider: string, model: string) =>
  invoke<CatalogEntry | null>("catalog_detail", { provider, model });
export const catalogStore = (provider: string, entries: CatalogEntry[]) =>
  invoke<null>("catalog_store", { provider, entries });
export const providerFetch = (
  provider: string,
  url: string,
  init: { method?: "GET" | "POST"; body?: unknown } = {},
) => invoke<FetchResult>("provider_fetch", { provider, url, ...init });
/** Account balance in USD (provider.yaml `balance`); null without a balance request or key. */
export const providerBalance = (provider: string) =>
  invoke<number | null>("provider_balance", { provider });
/** The input with `{{asset:…}}` replaced by the router's upload for this provider, for a quote. */
export const quoteInput = (provider: string, input: Record<string, unknown>) =>
  invoke<Record<string, unknown>>("quote_input", { provider, input });
export type KeyCheckResult =
  | { result: "valid"; balanceUsd: number | null }
  | { result: "invalid"; error: string }
  | { result: "unchecked" };
/** Free key check (balance or provider.yaml `key_check`), never a paid call. */
export const providerKeyCheck = (provider: string) =>
  invoke<KeyCheckResult>("provider_key_check", { provider });
export type RecommendScope = "media" | "text";

export const providerOpen = (provider: string, link: "signup" | "docs" | "terms") =>
  invoke<null>("provider_open", { provider, link });

/** Opens a ComfyUI template's download page for a model file (the URL comes from the template). */
export const modelPageOpen = (provider: string, model: string, file: string) =>
  invoke<null>("model_page_open", { provider, model, file });
export const keySet = (name: string, value: string) => invoke<null>("key_set", { name, value });
export const keyDelete = (name: string) => invoke<null>("key_delete", { name });
export const settingsGet = () => invoke<Record<string, string>>("settings_get");
/**
 * Starred models (Models page): `media`/`text` with the normalised name or text base model, or
 * `text-variant` with one exact text model id.
 */
export type FavoriteKind = "media" | "text" | "text-variant";
export const modelFavorites = () =>
  invoke<{ kind: FavoriteKind; key: string }[]>("model_favorites");
export const modelFavoriteSet = (kind: FavoriteKind, key: string, on: boolean) =>
  invoke<null>("model_favorite_set", { kind, key, on });
export const settingSet = (key: string, value: string) =>
  invoke<null>("setting_set", { key, value });

/* Studio (Phase 4): jobs, library, projects, budgets. Shapes mirror src-tauri/src/{jobs,library}.rs. */

export interface Thread {
  sourceAssetId: string;
  role: string;
  slotField: string | null;
}

/** Router asset (`GET /v1/assets`), snake_case as the router sends it. */
export interface RouterAsset {
  id: string;
  path: string;
  mime: string | null;
  bytes: number;
  job_id: string | null;
  prompt: string | null;
  tags: string;
  description: string;
  created_at: number;
  status: string;
  rating: number | null;
  review_notes?: string;
  preview: string | null;
  width: number | null;
  height: number | null;
  duration_secs: number | null;
  has_audio: boolean | null;
}

/** Router job (`GET /v1/jobs`), without outputs. */
export interface RouterJob {
  id: string;
  provider: string;
  model: string;
  input: Record<string, unknown>;
  status: "waiting" | "running" | "done" | "failed";
  error: string | null;
  progress: string | null;
  cost: number | null;
  cost_unit: string | null;
  created_at: number;
  save_to?: { collection?: string | null } | null;
  estimate_usd?: number | null;
  retryable?: boolean;
  assets?: RouterAsset[];
  /** While running: ComfyUI steps or queue position, a provider's own percent or queue position. */
  progressInfo?: ProgressInfo | null;
  /** Name of the MCP client that started the job (Ecru's MCP server). */
  mcpClient?: string;
}

export interface LibraryItem {
  id: string;
  asset: RouterAsset | null;
  job: RouterJob | null;
  refs: Thread[];
  /** LoRAs the job used (Phase 7). */
  loras?: JobLora[];
  /** Router collections holding the asset (Phase 9). */
  collections?: string[];
  createdAt: number;
}

export interface JobLora {
  loraId: string;
  name: string;
  scale: number;
}

export interface JobRequest {
  provider: string;
  model: string;
  input: Record<string, unknown>;
  estimatedCostUsd: number | null;
  project: string | null;
  threads: Thread[];
  /** LoRAs referenced as `{{lora:<id>}}` in `input`, with their strength. */
  loras?: JobLora[];
  /** Activity the core appends its steps (preflight, LoRA upload, submit, watcher) and job ids to. */
  activityId?: string;
}

export type JobPhase = "waiting" | "running" | "done" | "failed" | "cancelled";

export interface JobEvent {
  id: string;
  phase: JobPhase;
  job: RouterJob;
  items: LibraryItem[];
}

export interface Preflight {
  skipped: boolean;
  ready: boolean;
  estimateUsd: number | null;
  problems: string[];
  /** References sent as a downscaled JPEG (provider inline size limit). */
  downscaled?: { assetId: string; longSide: number }[];
}

/** One row of the core's spend ledger; `at` in unix seconds. */
export interface SpendEntry {
  key: string;
  at: number;
  provider: string;
  model: string;
  category: "image" | "video" | "audio" | "text" | "training" | "upload" | "tool";
  usd: number;
  estimated: boolean;
  /** The MCP client that started the job, for jobs started over Ecru's MCP server. */
  source?: string;
}

export const spendEntries = (since: number) => invoke<SpendEntry[]>("spend_entries", { since });
export const onSpendChanged = (cb: () => void): Promise<UnlistenFn> =>
  listen("spend-changed", () => cb());

export interface BudgetView {
  scope: string;
  limitUsd: number;
  spentUsd: number;
}

export interface ProjectInfo {
  name: string;
  assets: number;
  budgetUsd: number | null;
}

export interface TrayLabels {
  show: string;
  quit: string;
  running: string;
  idle: string;
  doneTitle: string;
  failedTitle: string;
  doneBody: string;
  keepsRunningTitle: string;
  keepsRunningBody: string;
}

export const libraryPage = (
  project: string | null,
  offset: number,
  limit: number,
  refresh: boolean,
) =>
  invoke<{ items: LibraryItem[]; total: number }>("library_page", {
    project,
    offset,
    limit,
    refresh,
  });
/* Activity log (src-tauri, docs/activity.md): every user action with its steps, persistent. */
export type ActivityKind =
  | "generate"
  | "chain"
  | "upscale"
  | "mediaTool"
  | "training"
  | "import"
  | "export"
  | "dataset"
  | "autoTag"
  | "chat"
  | "edit"
  | "other";
export type ActivitySource =
  | "composer"
  | "chat"
  | "mcp"
  | "chain"
  | "tools"
  | "library"
  | "loras"
  | "editor"
  | "retry"
  | "system";
export type ActivityState = "preparing" | "queued" | "running" | "done" | "failed" | "cancelled";
export type StepState = "running" | "done" | "failed" | "skipped";

export interface ActivityStep {
  /** Suffix of `activity.step.<key>`; unknown keys show `detail ?? key`. */
  key: string;
  params?: Record<string, string | number>;
  state: StepState;
  /** Unix milliseconds. */
  startedAt: number;
  endedAt?: number | null;
  /** 0…1 when known. */
  fraction?: number | null;
  /** Free text from a provider or tool, never translated. */
  detail?: string | null;
  /** Set on per-job steps of multi-job activities. */
  jobId?: string | null;
}

export interface Activity {
  id: string;
  kind: ActivityKind;
  source: ActivitySource;
  title?: string | null;
  state: ActivityState;
  project?: string | null;
  provider?: string | null;
  model?: string | null;
  /** Jobs requested (Composer count), 1 for actions without jobs. */
  count: number;
  jobIds: string[];
  /** Asset ids produced. */
  outputs: string[];
  costUsd?: number | null;
  costEstimated: boolean;
  /** Full message (redacted); multi-job: a summary like "1 of 3 failed: <msg>". */
  error?: string | null;
  errorStep?: string | null;
  links?: { trainingId?: string; chainRunId?: string; loraId?: string } | null;
  /** Hidden from the topbar popover; stays in the history. */
  dismissed: boolean;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number | null;
  steps: ActivityStep[];
}

export interface ActivityDetail extends Activity {
  /** The JobRequest or tool params as sent, secrets redacted. */
  request?: unknown;
  /** Router debug trace (request/response per step). */
  trace?: unknown[] | null;
}

export interface ActivityQuery {
  limit?: number;
  /** Only entries created before this (ms), for "Load more". */
  before?: number;
  state?: ActivityState[];
  kind?: ActivityKind[];
  project?: string;
  search?: string;
  includeDismissed?: boolean;
}

export interface ActivityBegin {
  kind: ActivityKind;
  source: ActivitySource;
  title?: string | null;
  project?: string | null;
  provider?: string | null;
  model?: string | null;
  count?: number;
  request?: unknown;
}

export interface ActivityStepReq {
  id: string;
  key: string;
  params?: Record<string, string | number>;
  state: StepState;
  fraction?: number | null;
  detail?: string | null;
  jobId?: string | null;
}

export interface ActivityFinish {
  id: string;
  state: "done" | "failed" | "cancelled";
  error?: string | null;
  errorStep?: string | null;
  outputs?: string[];
}

export const activityList = (query: ActivityQuery) =>
  invoke<Activity[]>("activity_list", { query });
export const activityGet = (id: string) => invoke<ActivityDetail>("activity_get", { id });
export const activityBegin = (req: ActivityBegin) => invoke<string>("activity_begin", { req });
export const activityStep = (req: ActivityStepReq) => invoke<null>("activity_step", { req });
export const activityFinish = (req: ActivityFinish) => invoke<null>("activity_finish", { req });
export const activityDismiss = (ids: string[]) => invoke<null>("activity_dismiss", { ids });
export const activityDelete = (ids: string[]) => invoke<null>("activity_delete", { ids });
export const activityClear = (req: { finishedOnly: boolean }) =>
  invoke<null>("activity_clear", { req });
/** Full `Activity` (no request/trace) on every change, at most 4 per second and id. */
export const onActivityEvent = (cb: (a: Activity) => void): Promise<UnlistenFn> =>
  listen<Activity>("activity-event", (e) => cb(e.payload));
/** app.db: days finished activities are kept; "0" keeps them forever. */
export const SETTING_ACTIVITY_RETENTION = "activity.retentionDays";

export const jobPreflight = (req: JobRequest) => invoke<Preflight>("job_preflight", { req });
export const jobSubmit = (req: JobRequest) => invoke<RouterJob>("job_submit", { req });
export const jobCancel = (id: string) => invoke<RouterJob>("job_cancel", { id });
export const jobRetry = (id: string) => invoke<RouterJob>("job_retry", { id });
export const onJobEvent = (cb: (e: JobEvent) => void): Promise<UnlistenFn> =>
  listen<JobEvent>("job-event", (e) => cb(e.payload));
export const budgetsGet = (project: string | null) =>
  invoke<BudgetView[]>("budgets_get", { project });
export const budgetSet = (scope: string, usd: number | null) =>
  invoke<null>("budget_set", { scope, usd });
/* Trash (src-tauri/src/trash.rs): deleted assets wait here until the trash is emptied. */
export type TrashKind = "removed" | "file";
export interface TrashEntry {
  assetId: string;
  kind: TrashKind;
  originalPath: string;
  trashPath: string | null;
  /** Unix milliseconds. */
  deletedAt: number;
  /** The file is no longer where the entry expects it. */
  missing: boolean;
  item: LibraryItem | null;
}
export const assetsTrash = (ids: string[], kind: TrashKind) =>
  invoke<null>("assets_trash", { ids, kind });
export const trashList = () => invoke<TrashEntry[]>("trash_list");
export const trashRestore = (ids: string[]) =>
  invoke<{ items: LibraryItem[]; failed: string[] }>("trash_restore", { ids });
export const trashPurge = (ids: string[]) => invoke<null>("trash_purge", { ids });
/** Router assets the core patched on its own (character tags). */
export const onAssetsPatched = (cb: (list: RouterAsset[]) => void): Promise<UnlistenFn> =>
  listen<RouterAsset[]>("assets-patched", (e) => cb(e.payload));
/** macOS app menu "Settings…" entry. */
export const appMenu = (settings: string) => invoke<null>("app_menu", { settings });
export const onOpenSettings = (cb: () => void): Promise<UnlistenFn> =>
  listen("open-settings", () => cb());
export const jobsDismiss = (ids: string[]) => invoke<null>("jobs_dismiss", { ids });
export const assetsRate = (ids: string[], rating: number) =>
  invoke<null>("assets_rate", { ids, rating });
export const assetReveal = (id: string) => invoke<null>("asset_reveal", { id });

/* Library organisation (Phase 9): shapes mirror src-tauri/src/organize.rs. */
export type ReviewStatus = "draft" | "approved" | "rejected";
export const assetUpdate = (id: string, patch: { tags?: string[]; notes?: string }) =>
  invoke<RouterAsset>("asset_update", { id, tags: patch.tags ?? null, notes: patch.notes ?? null });
export const assetsTag = (ids: string[], add: string[], remove: string[]) =>
  invoke<RouterAsset[]>("assets_tag", { ids, add, remove });
export const assetsReview = (
  ids: string[],
  patch: { status?: ReviewStatus; rating?: number; notes?: string },
) =>
  invoke<RouterAsset[]>("assets_review", {
    ids,
    status: patch.status ?? null,
    rating: patch.rating ?? null,
    notes: patch.notes ?? null,
  });
export const collectionAssets = (name: string, ids: string[], add: boolean) =>
  invoke<null>("collection_assets", { name, ids, add });
export const collectionRename = (from: string, to: string) =>
  invoke<null>("collection_rename", { from, to });
export const collectionDelete = (name: string) => invoke<null>("collection_delete", { name });
export const assetsSearch = (query: string, collection: string | null) =>
  invoke<string[]>("assets_search", { query, collection });
export interface LibrarySearchItem {
  id: string;
  kind: string;
  provider: string;
  model: string;
  prompt: string;
}
/** The library search the MCP tool `search_library` uses; `tag`, `prompt`, `providerTerm` are substrings. */
export const librarySearch = (args: Record<string, unknown>) =>
  invoke<{ total: number; items: LibrarySearchItem[] }>("library_search", { args });
export const aboutIssues = () => invoke<null>("about_open", { link: "issues" });
export interface SimilarResult {
  source: "router" | "local";
  items: { id: string; score: number }[];
}
export const assetsSimilar = (id: string | null, query: string | null) =>
  invoke<SimilarResult>("assets_similar", { id, query, collection: null });
export const assetsExportZip = (ids: string[]) => invoke<string>("assets_export_zip", { ids });

/* Media tools and chains (Phase 9): src-tauri/src/{tools,chains}.rs. */
export type MediaOp = "extract_frame" | "reframe" | "trim" | "concat" | "overlay" | "mux_audio";
export const mediaTool = (op: MediaOp, params: Record<string, unknown>, project: string | null) =>
  invoke<LibraryItem>("media_tool", { req: { op, params, project } });

export interface ChainStep {
  label: string;
  kind: "generate" | "edit";
  provider?: string | null;
  model?: string | null;
  /** A media tool, or `local_upscale` (bundled Real-ESRGAN, `src-tauri/src/upscale_local.rs`). */
  op?: MediaOp | "local_upscale" | null;
  input: Record<string, unknown>;
  estimatedCostUsd?: number | null;
  roles?: Record<string, string>;
}
export interface ChainStepState {
  state: "pending" | "running" | "done" | "failed" | "cancelled";
  jobId: string | null;
  assetIds: string[];
  frameId: string | null;
  costUsd: number | null;
  error: string | null;
}
export interface Chain {
  id: string;
  name: string;
  steps: ChainStep[];
  updatedAt: string;
}
export interface ChainRun {
  id: string;
  chainId: string | null;
  name: string;
  project: string | null;
  state: "running" | "done" | "failed" | "cancelled" | "interrupted";
  steps: ChainStep[];
  states: ChainStepState[];
  createdAt: string;
}
/** Bundled Real-ESRGAN: free ×4 upscale on this computer, resized to `height`. */
export const localUpscaleAvailable = () => invoke<boolean>("local_upscale_available");
export const localUpscale = (assetId: string, height: number, project: string | null) =>
  invoke<LibraryItem>("local_upscale", { assetId, height, project });
export const chainsList = () => invoke<Chain[]>("chains_list");
export const chainSave = (chain: { id?: string; name: string; steps: ChainStep[] }) =>
  invoke<string>("chain_save", { chain });
export const chainDelete = (id: string) => invoke<null>("chain_delete", { id });
export const chainRuns = () => invoke<ChainRun[]>("chain_runs");
/** `activityId`: an activity begun in the UI (hires with a description) that the run appends to. */
export const chainStart = (
  chain: { id?: string; name: string; steps: ChainStep[] },
  project: string | null,
  activityId?: string,
) => invoke<ChainRun>("chain_start", { chain, project, activityId });
export const chainCancel = (id: string) => invoke<null>("chain_cancel", { id });
export const chainResume = (id: string) => invoke<ChainRun>("chain_resume", { id });
export const chainRunDelete = (id: string) => invoke<null>("chain_run_delete", { id });
export const onChainEvent = (cb: (r: ChainRun) => void): Promise<UnlistenFn> =>
  listen<ChainRun>("chain-event", (e) => cb(e.payload));
export const projectsList = () => invoke<ProjectInfo[]>("projects_list");
export const projectCreate = (name: string) => invoke<null>("project_create", { name });
export const providersFolderOpen = () => invoke<string>("providers_folder_open");
export const aboutOpen = (link: "repo" | "website" | "kofi") =>
  invoke<null>("about_open", { link });
export const trayLabels = (labels: TrayLabels) => invoke<null>("tray_labels", { labels });

/**
 * Sends a dropped or picked file's bytes; the core imports it into the router library. With
 * `activityId` the core logs into that entry (and ends it) instead of starting its own.
 */
export const assetImport = async (file: File, activityId?: string) =>
  invoke<LibraryItem>("asset_import", new Uint8Array(await file.arrayBuffer()), {
    headers: {
      "x-file-name": encodeURIComponent(file.name),
      ...(activityId ? { "x-activity-id": activityId } : {}),
    },
  });

/** `media://` on macOS/Linux, `http://media.localhost` on Windows (Tauri's custom scheme convention). */
const MEDIA_BASE = /Windows/.test(globalThis.navigator?.userAgent ?? "")
  ? "http://media.localhost"
  : "media://localhost";
export const mediaUrl = (kind: "asset" | "preview", id: string) => `${MEDIA_BASE}/${kind}/${id}`;

/* Prompt AI (Phase 5): shapes mirror src-tauri/src/llm.rs. Keys stay in the core. */

export interface LlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string | null;
  chatDefaultModel?: string | null;
  keyEnv: string | null;
  /** True when no key is needed or one is stored. */
  keySet: boolean;
  local: boolean;
  custom: boolean;
  api: "openai" | "openai-responses" | "claude-code";
  /** `oauth`: browser sign-in; `keySet` then means signed in with plan use. */
  auth: "key" | "oauth" | "none";
}

export interface LlmModel {
  id: string;
  name: string;
  vision: boolean | null;
  /** USD per prompt and per completion token, when the provider lists prices. */
  price?: [number, number] | null;
  /** Can call tools (the chat needs it); null = the list does not say. */
  tools?: boolean | null;
  /** Takes the chat's thinking setting; null = the list does not say. */
  reasoning?: boolean | null;
  /** Context window in tokens; null = unknown. */
  context?: number | null;
  /** Fields the core filled from models.dev because the provider's list left them open. */
  filled?: ("vision" | "tools" | "reasoning" | "context")[];
}

export type LlmPart = { type: "text"; text: string } | { type: "image"; assetId: string };

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string | LlmPart[];
}

export interface LlmChat {
  id: string;
  providerId: string;
  model: string;
  messages: LlmMessage[];
  task?: string;
  maxTokens?: number;
}

export type LlmEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "done"; finishReason: string | null; cancelled: boolean }
  | { type: "error"; message: string };

export interface LlmTaskChoice {
  task: string;
  providerId: string;
  model: string;
}

/** Elo rankings, name aliases and capability tags (src-tauri/src/intel.rs); see src/catalog/intel.ts. */
export const modelIntelGet = () => invoke<unknown>("model_intel");
export const intelSourceOpen = (source?: "models.dev" | "ecru-meta") =>
  invoke<null>("intel_source_open", { source });

export const llmProviders = () => invoke<LlmProvider[]>("llm_providers");
export const llmModels = (providerId: string, force = false) =>
  invoke<LlmModel[]>("llm_models", { providerId, force });
export function llmChat(req: LlmChat, onEvent: (e: LlmEvent) => void) {
  const channel = new Channel<LlmEvent>();
  channel.onmessage = onEvent;
  return invoke<null>("llm_chat", { req, onEvent: channel });
}
export const llmCancel = (id: string) => invoke<null>("llm_cancel", { id });
export const llmEndpointAdd = (name: string, baseUrl: string) =>
  invoke<string>("llm_endpoint_add", { name, baseUrl });
export const llmEndpointDelete = (id: string) => invoke<null>("llm_endpoint_delete", { id });
export const llmVisionSet = (providerId: string, model: string, vision: boolean) =>
  invoke<null>("llm_vision_set", { providerId, model, vision });
export const llmTasksGet = () => invoke<LlmTaskChoice[]>("llm_tasks_get");
export const llmTaskSet = (task: string, providerId: string, model: string) =>
  invoke<null>("llm_task_set", { task, providerId, model });
/** Browser sign-in (provider.yaml `auth.type: oauth`); tokens never leave the core. */
export interface OAuthStatus {
  signedIn: boolean;
  email: string | null;
  /** The plan-use scope was granted. */
  plan: boolean;
  /** A sign-in is waiting for the browser right now. */
  pending: boolean;
  /** Why the last sign-in failed (redacted by the core); absent after a success or cancel. */
  error?: string;
  /** Sign-out only: false when the remote revocation was not confirmed. */
  revoked?: boolean;
}
export const oauthStatus = (providerId: string) =>
  invoke<OAuthStatus>("oauth_status", { providerId });
export const oauthSignIn = (providerId: string, consent = false) =>
  invoke<OAuthStatus>("oauth_sign_in", { providerId, consent });
export const oauthCancel = (providerId: string) => invoke<null>("oauth_cancel", { providerId });
export const oauthSignOut = (providerId: string) =>
  invoke<OAuthStatus>("oauth_sign_out", { providerId });
export const oauthManageOpen = (providerId: string) =>
  invoke<null>("oauth_manage_open", { providerId });

/** The local Claude Code CLI (`claude auth status`); enabled and path live in settings. */
export interface ClaudeCodeStatus {
  enabled: boolean;
  installed: boolean;
  path: string | null;
  loggedIn: boolean;
  plan: string | null;
}
export const claudeCodeStatus = () => invoke<ClaudeCodeStatus>("claude_code_status");
export const CLAUDE_CODE_ENABLED = "claudeCode.enabled";
export const CLAUDE_CODE_PATH = "claudeCode.path";

export const promptOverridesGet = () => invoke<Record<string, string>>("prompt_overrides_get");
export const promptOverrideSet = (promptId: string, text: string | null) =>
  invoke<null>("prompt_override_set", { promptId, text });

/* Presets (router snippets), references, characters. */

export interface Snippet {
  name: string;
  text: string;
  description: string;
  updated_at: number;
}

export type ReferenceKind =
  "character" | "style" | "product" | "environment" | "composition" | "brand";

export interface Reference {
  id: string;
  name: string;
  kind: ReferenceKind;
  description: string;
  tags: string;
  created_at: number;
  updated_at: number;
  /** Router assets in order, each with its role (`front`, `face`, …). */
  assets: (RouterAsset & { role: string | null })[];
}

export interface CharacterImage {
  view: string;
  assetId: string;
}

export interface Character {
  id: string;
  name: string;
  refName: string;
  description: string;
  images: CharacterImage[];
  updatedAt: string;
}

export const snippetsList = () => invoke<Snippet[]>("snippets_list");
export const snippetSave = (name: string, text: string, description: string) =>
  invoke<Snippet>("snippet_save", { name, text, description });
export const snippetDelete = (name: string) => invoke<null>("snippet_delete", { name });
export const referencesList = () => invoke<Reference[]>("references_list");
export const referenceSave = (
  name: string,
  kind: ReferenceKind,
  description: string,
  images: { assetId: string; role: string | null }[],
) => invoke<Reference>("reference_save", { name, kind, description, images });
export const referenceDelete = (name: string) => invoke<null>("reference_delete", { name });
export const charactersList = () => invoke<Character[]>("characters_list");
export const characterSave = (req: {
  id: string | null;
  name: string;
  description: string;
  images: CharacterImage[];
}) => invoke<Character>("character_save", { req });
export const characterDelete = (id: string) => invoke<null>("character_delete", { id });

/* LoRAs and training (Phase 7): shapes mirror src-tauri/src/db.rs, loras.rs and training.rs. */

export type LoraSourceKind = "url" | "localFile" | "providerRef";

export interface Lora {
  id: string;
  name: string;
  baseFamily: string;
  sourceKind: LoraSourceKind;
  url: string | null;
  fileName: string | null;
  filePath: string | null;
  fileSize: number | null;
  routerAssetId: string | null;
  provider: string | null;
  providerRef: string | null;
  triggerWords: string[];
  defaultScale: number;
  previewAssetId: string | null;
  notes: string;
  characterId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewLora {
  name?: string;
  baseFamily: string;
  triggerWords: string[];
  defaultScale: number;
  notes?: string;
  characterId?: string | null;
}

export type LoraEdit = Pick<
  Lora,
  | "name"
  | "baseFamily"
  | "triggerWords"
  | "defaultScale"
  | "previewAssetId"
  | "notes"
  | "characterId"
>;

export const lorasList = () => invoke<Lora[]>("loras_list");
export const loraAddUrl = (url: string, meta: NewLora) =>
  invoke<Lora>("lora_add_url", { url, meta });
/** A gated link with a one-time token: imported by `provider` (provider.yaml `lora.import`) or
 * downloaded by the core. The token is never stored. */
export const loraAddPrivate = (
  url: string,
  token: string,
  provider: string | null,
  meta: NewLora,
) => invoke<Lora>("lora_add_private", { url, token, provider, meta });
export const loraAddRef = (provider: string, reference: string, meta: NewLora) =>
  invoke<Lora>("lora_add_ref", { provider, reference, meta });
export const loraUpdate = (id: string, edit: LoraEdit) => invoke<Lora>("lora_update", { id, edit });
export const loraDelete = (id: string) => invoke<null>("lora_delete", { id });
export const loraReveal = (id: string) => invoke<null>("lora_reveal", { id });
export const loraUsage = () => invoke<Record<string, string[]>>("lora_usage");

/** Chunk size for local LoRA files: big enough to be quick, small enough to keep memory flat. */
const CHUNK = 8 * 1024 * 1024;

/** Streams a picked or dropped `.safetensors` file to the core in chunks; `onProgress` gets 0…1. */
export async function loraImport(
  file: File,
  meta: NewLora,
  onProgress?: (share: number) => void,
): Promise<Lora> {
  const token = await invoke<string>("lora_import_begin", { name: file.name, size: file.size });
  try {
    for (let at = 0; at < file.size; at += CHUNK) {
      const part = new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer());
      await invoke<number>("lora_import_chunk", part, { headers: { "x-import": token } });
      onProgress?.(Math.min(1, (at + part.length) / file.size));
    }
    return await invoke<Lora>("lora_import_finish", { token, meta });
  } catch (e) {
    void invoke("lora_import_cancel", { token }).catch(() => undefined);
    throw e;
  }
}

export interface TrainerSpec {
  id: string;
  name: string;
  base_family: string;
  /** Provider-hosted trainers: the starter base models (engines/starters.yaml ids) they train on. */
  bases?: string[];
  /** Provider-hosted trainers: the request body; `{{lr}}` etc. mark the Advanced fields it takes. */
  submit?: { body?: unknown };
  docs?: string;
  min_images: number;
  max_images?: number;
  steps?: { default: number; min?: number; max?: number };
  /** Provider and local trainers; rented-GPU trainers are priced by GPU time instead. */
  price?: { usd: number; per: "run" | "step"; min_usd?: number };
  duration?: string;
  /** Local presets: GPU memory they need (GB). */
  vram_gb?: number;
  /** Engine trainers (engines/<engine>/engine.yaml): the architecture they train from a base model. */
  engine?: string;
  engine_arch?: string;
  arch?: string;
  variant?: string | null;
  /** Base model forms it takes: a diffusers repo, or one file. */
  sources?: ("hf_repo" | "file")[];
  repo_file?: string | null;
  vram_note?: string | null;
  dataset_note?: string | null;
  /** Runs on a rented GPU (training.yaml `pod`). */
  pod?: {
    min_vram_gb: number;
    default_gpu: string;
    seconds_per_step: number;
    overhead_min: number;
    needs_env?: string[];
    /** ai-toolkit: sample images and step checkpoints come along. */
    samples?: string | null;
  };
  local?: { samples?: string | null };
}

/** One GPU a rented-GPU trainer can run on (list or live prices, USD per hour per cloud). */
export interface GpuOffer {
  id: string;
  name: string;
  vramGb: number;
  usdPerHr: Partial<Record<"SECURE" | "COMMUNITY", number>>;
  speed: number;
  live: boolean;
  /** Stock right now from the live list (per GPU, not per cloud); null without it. */
  availability: "NONE" | "LOW" | "MEDIUM" | "HIGH" | null;
}

export interface PodOffers {
  gpus: GpuOffer[];
  clouds: ("SECURE" | "COMMUNITY")[];
  defaultGpu: string | null;
}

export interface PodChoice {
  gpu: string;
  cloud: "SECURE" | "COMMUNITY";
  maxUsd: number;
}

export interface TrainerInfo {
  /** Runs on this computer (training.yaml `local`); `keySet` then means "folder set in Settings › Local". */
  local?: boolean;
  provider: string;
  providerName: string;
  keySet: boolean;
  /** Local trainers: GPU memory set in Settings › Local (GB). */
  vramGb?: number | null;
  /** Rented-GPU trainers: secrets still to add (e.g. HF_TOKEN). */
  missingEnv?: string[];
  /** A Hugging Face token is stored (gated base models need it). */
  hfToken?: boolean;
  /** A Civitai key is stored (Civitai checkpoints that need a login). */
  civitaiKey?: boolean;
  spec: TrainerSpec;
}

export type TrainingState =
  "uploading" | "queued" | "running" | "downloading" | "succeeded" | "failed" | "cancelled";

export interface Training {
  id: string;
  characterId: string | null;
  provider: string;
  trainer: string;
  name: string;
  triggerWord: string;
  baseFamily: string;
  state: TrainingState;
  request: Record<string, unknown>;
  estimateUsd: number | null;
  error: string | null;
  loraId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaptionedImage {
  assetId: string;
  caption: string;
}

export const trainersList = () => invoke<TrainerInfo[]>("trainers_list");

/** A LoRA wizard draft as stored: `data` is the JSON of src/loras/wizard-draft.ts. */
export interface LoraDraftRow {
  characterId: string;
  data: string;
  /** Unix milliseconds. */
  updatedAt: number;
}
export const loraDraftsList = () => invoke<LoraDraftRow[]>("lora_drafts_list");
export const loraDraftSave = (characterId: string, data: string) =>
  invoke("lora_draft_save", { characterId, data });
export const loraDraftDelete = (characterId: string) =>
  invoke("lora_draft_delete", { characterId });
export const trainingsList = () => invoke<Training[]>("trainings_list");
export const trainingStart = (req: {
  characterId: string | null;
  provider: string;
  trainer: string;
  name: string;
  triggerWord: string;
  steps: number | null;
  images: CaptionedImage[];
  confirmedUsd: number;
  pod?: PodChoice;
  baseModel?: string;
  advanced?: { rank?: number; lr?: number; resolution?: number };
  captionStyle?: CaptionStyle;
}) => invoke<Training>("training_start", { req });

export type CaptionStyle = "natural" | "tags";

export interface TrainingFiles {
  samples: { step: number | null; name: string; dataUrl: string }[];
  checkpoints: { step: number; name: string; bytes: number }[];
  /** The checkpoint the library LoRA holds now; null: the final file. */
  chosen: string | null;
}

/** Sample images and step checkpoints of a run (ai-toolkit). */
export const trainingFiles = (id: string) =>
  trainingInvoke<TrainingFiles>("training_files", { id });
/** Makes a step checkpoint (null: the final file) the run's library LoRA. */
export const trainingUseCheckpoint = (id: string, name: string | null) =>
  invoke<null>("training_use_checkpoint", { id, name });

export type BaseSource =
  | { kind: "hf_repo"; repo: string }
  | { kind: "hf_file"; repo: string; file: string }
  | { kind: "url"; url: string }
  | { kind: "file"; path: string }
  | { kind: "civitai"; model_id?: number | null; version_id: number; file: string; url: string };

/** A trainable base model: the user's entry (architecture detected and confirmed) or a starter. */
export interface BaseModel {
  id: string;
  name: string;
  source: BaseSource;
  arch: string;
  variant?: string | null;
  baseFamily: string;
  gated: boolean;
  license?: string | null;
  bytes?: number | null;
  suggested: boolean;
  /** The Civitai base-model name it was added as (picks the caption style). */
  civitaiBase?: string | null;
}

export interface ArchCandidate {
  arch: string;
  name: string;
  baseFamily: string;
  score: number;
  reasons: string[];
  variant: string | null;
}

export interface DetectedBase {
  source: BaseSource;
  name: string;
  candidates: ArchCandidate[];
  gated: boolean;
  license: string | null;
  bytes: number | null;
  notes: string[];
  /** Civitai: the version's model files, primary first. */
  files: { name: string; url: string; bytes: number | null; primary: boolean; label: string }[];
  civitaiBase: string | null;
}

/** engines/base-models.yaml: a Civitai base-model name and what Ecru trains for it. */
export interface BaseEntry {
  name: string;
  group: "image" | "video";
  arch: string | null;
  variant: string | null;
  starter: string | null;
  captionStyle: CaptionStyle | null;
  note: string | null;
}

export interface EnginesInfo {
  engines: {
    id: string;
    name: string;
    docs: string;
    pod: boolean;
    local: boolean;
    architectures: { key: string; arch: string; vramGb: number; sources: string[] | null }[];
  }[];
  architectures: {
    id: string;
    name: string;
    baseFamily: string;
    captionStyle: CaptionStyle;
    resolution: number;
  }[];
  baseModels: BaseEntry[];
  errors: string[];
}

/** Training reads: the core in the app, a sample mock in the browser preview (src/loras/mock.ts). */
const trainingInvoke = <T>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
    ? invoke<T>(cmd, args)
    : import("./loras/mock").then((m) => m.mockCall(cmd, args) as T);

export const baseModelsList = () => trainingInvoke<BaseModel[]>("base_models_list");
/** Reads the Hugging Face record and one safetensors header (never the weights). */
export const baseModelDetect = (source: string) =>
  invoke<DetectedBase>("base_model_detect", { source });
export const baseModelSave = (model: BaseModel) => invoke<BaseModel>("base_model_save", { model });
export const baseModelDelete = (id: string) => invoke<null>("base_model_delete", { id });
export const enginesList = () => trainingInvoke<EnginesInfo>("engines_list");
export const podOffers = (provider: string, trainerId: string) =>
  trainingInvoke<PodOffers>("pod_offers", { provider, trainerId });
/** Ecru-named pods no unfinished run owns (left over after a crash). */
export const podOrphans = (provider: string) =>
  invoke<{ id: string; name: string; usdPerHr: number | null }[]>("pod_orphans", { provider });
export const podTerminate = (provider: string, podId: string) =>
  invoke<null>("pod_terminate", { provider, podId });
export const trainingCancel = (id: string) => invoke<null>("training_cancel", { id });
export const datasetExport = (name: string, triggerWord: string, images: CaptionedImage[]) =>
  invoke<string>("dataset_export", { name, triggerWord, images });

/** An image of an imported dataset ZIP, now a library asset; `caption`: its same-name `.txt`. */
export interface ImportedImage {
  assetId: string;
  name: string;
  caption: string | null;
}
/** Streams a dataset ZIP to the core (the data import's chunked upload), which imports its images. */
export async function datasetZipImport(file: File): Promise<ImportedImage[]> {
  if (!(typeof window !== "undefined" && "__TAURI_INTERNALS__" in window))
    return trainingInvoke<ImportedImage[]>("dataset_zip_import", { name: file.name });
  const token = await dataImportUpload(file);
  return invoke<ImportedImage[]>("dataset_zip_import", { token });
}
export const onTrainingEvent = (cb: (t: Training) => void): Promise<UnlistenFn> =>
  listen<Training>("training-event", (e) => cb(e.payload));

/* MCP server (src-tauri/src/mcp.rs) */

export interface McpConfig {
  enabled: boolean;
  port: number;
  confirm: boolean;
}

export interface McpStatus {
  config: McpConfig;
  running: boolean;
  error: string | null;
  clients: { name: string; version: string; lastSeen: number }[];
  calls: { at: number; client: string; tool: string; ok: boolean; ms: number }[];
}

/** `any`: plain setup instructions for any agent (URL, transport, header, config snippets). */
export type McpClientKind = "claude-desktop" | "claude-code" | "cursor" | "any";

export interface McpBridgeCall {
  id: string;
  op: string;
  args: Record<string, unknown>;
}

export const mcpStatus = () => invoke<McpStatus>("mcp_status");
export const mcpConfigure = (patch: Partial<McpConfig>) =>
  invoke<McpStatus>("mcp_configure", patch);
/** The token itself, only for showing or copying on request; `renew` replaces it. */
export const mcpToken = (renew: boolean) => invoke<string>("mcp_token", { renew });
export const mcpClientConfig = (client: McpClientKind) =>
  invoke<string>("mcp_client_config", { client });
export const mcpBridgeReply = (id: string, result: unknown, error: string | null) =>
  invoke<null>("mcp_bridge_reply", { id, result: error ? null : result, error });
export const onMcpBridge = (cb: (c: McpBridgeCall) => void): Promise<UnlistenFn> =>
  listen<McpBridgeCall>("mcp-bridge", (e) => cb(e.payload));

/* Data export and import (`.ecru`, src-tauri/src/data_transfer.rs) */

export interface DataExportOptions {
  videos: boolean;
  loras: boolean;
  chats: boolean;
}
export interface DataSize {
  count: number;
  bytes: number;
}
export interface DataEstimate {
  images: DataSize;
  videos: DataSize;
  loras: DataSize;
  fonts: DataSize;
  chats: number;
}
export interface DataExportResult {
  path: string;
  bytes: number;
  counts: Record<string, number>;
}
export interface DataManifest {
  format: number;
  appVersion: string;
  dbVersion: number;
  routerVersion: string | null;
  /** Unix milliseconds. */
  createdAt: number;
  device: string;
  counts: Record<string, number>;
  totalBytes: number;
  options: DataExportOptions;
}
export interface DataKindCount {
  new: number;
  present: number;
  updated: number;
  renamed: number;
}
export interface DataRename {
  kind: "character" | "reference" | "snippet";
  from: string;
  to: string;
}
/** `code` is an i18n key below `data.warning.`. */
export interface DataWarning {
  code: "loraFilesMissing" | "mediaMissing" | "routerVersion" | "idMismatch";
  count: number;
}
export interface DataImportPlan {
  manifest: DataManifest;
  kinds: Record<string, DataKindCount>;
  renames: DataRename[];
  warnings: DataWarning[];
  bytes: number;
  hasSettings: boolean;
}
export interface DataImportSummary {
  kinds: Record<string, DataKindCount>;
  renames: DataRename[];
  warnings: DataWarning[];
  cancelled: boolean;
  backup: string | null;
}
export interface DataBackup {
  name: string;
  createdAt: number;
  bytes: number;
}
export interface DataProgress {
  phase: "export" | "import";
  step: string;
  done: number;
  total: number;
}

/** The core in the app, a sample mock in the browser preview (features/settings/data-mock.ts). */
const dataInvoke = <T>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array,
  opts?: { headers: Record<string, string> },
): Promise<T> =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
    ? invoke<T>(cmd, args, opts)
    : import("./features/settings/data-mock").then((m) => m.dataMock(cmd, args) as T);

/** Model notes in use (src-tauri/src/model_notes.rs): built-in or a newer signed file from `ecru-meta`. */
export interface ModelNotesState {
  source: "builtin" | "updated";
  version: number;
  updated: string;
  /** Unix ms of the last check against the repo. */
  checkedAt: number | null;
  repo: string;
  notes: ModelNotesFile;
}
export const modelNotesGet = () => dataInvoke<ModelNotesState>("model_notes");
export const modelNotesCheck = () =>
  dataInvoke<{ newer: boolean; state: ModelNotesState }>("model_notes_check");
export const onModelNotes = (cb: (s: ModelNotesState) => void) =>
  listen<ModelNotesState>("model-notes", (e) => cb(e.payload));

export const dataExportEstimate = () => dataInvoke<DataEstimate>("data_export_estimate");
export const dataExport = (options: DataExportOptions) =>
  dataInvoke<DataExportResult>("data_export", { options });
export const dataExportReveal = (path: string) => dataInvoke<null>("data_export_reveal", { path });
export const dataTransferCancel = () => dataInvoke<null>("data_transfer_cancel");
export const dataImportAnalyze = (token: string) =>
  dataInvoke<DataImportPlan>("data_import_analyze", { token });
export const dataImportApply = (token: string, settings: boolean) =>
  dataInvoke<DataImportSummary>("data_import_apply", { token, settings });
export const dataImportDiscard = (token: string) =>
  dataInvoke<null>("data_import_discard", { token });
export const dataBackupsList = () => dataInvoke<DataBackup[]>("data_backups_list");
/** Restarts Ecru, which restores the backup before it opens anything. */
export const dataBackupRestore = (name: string) =>
  dataInvoke<null>("data_backup_restore", { name });
export const dataBackupDelete = (name: string) => dataInvoke<null>("data_backup_delete", { name });
export const onDataProgress = (cb: (p: DataProgress) => void): Promise<UnlistenFn> =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
    ? listen<DataProgress>("data-transfer", (e) => cb(e.payload))
    : Promise.resolve(() => undefined);

/** Streams a picked `.ecru` file to the core in chunks; returns the token for analyze and apply. */
export async function dataImportUpload(
  file: File,
  onProgress?: (share: number) => void,
): Promise<string> {
  const token = await dataInvoke<string>("data_import_begin", { size: file.size });
  try {
    for (let at = 0; at < file.size; at += CHUNK) {
      const part = new Uint8Array(await file.slice(at, at + CHUNK).arrayBuffer());
      await dataInvoke<number>("data_import_chunk", part, { headers: { "x-import": token } });
      onProgress?.(Math.min(1, (at + part.length) / file.size));
    }
    await dataInvoke<null>("data_import_finish", { token });
    return token;
  } catch (e) {
    void dataImportDiscard(token).catch(() => undefined);
    throw e;
  }
}
