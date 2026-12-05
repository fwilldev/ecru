import { invoke } from "@tauri-apps/api/core";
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
}

export type RouterSpecState =
  | { state: "package" }
  | { state: "builtin" }
  | { state: "none" }
  | { state: "invalid"; error: string };

export type CatalogKind = "static" | "declarative" | "script" | "none";

export interface ProviderInfo {
  id: string;
  name: string;
  origin: "builtin" | "user";
  path: string;
  docs: string | null;
  terms: string | null;
  capabilities: string[];
  /** `key`, `none` or `account` (reserved). */
  auth: string | null;
  keys: KeyStatus[];
  signup: { url: string; affiliate: boolean } | null;
  routerSpec: RouterSpecState;
  catalog: CatalogKind;
  quote: QuoteSpec | null;
  overrides: Override[];
  /** provider.yaml `content`: level for models no other rule rates. */
  content: ContentLevel | null;
  /** llm.yaml (config/schemas/llm.schema.json): text models for the prompt AI, Phase 5. */
  llm: LlmSpec | null;
  errors: string[];
}

export interface LlmSpec {
  api: "openai";
  base_url: string;
  key_env?: string;
  models: { url: string; items?: string; id?: string; where?: Record<string, string> };
  default_model: string;
}

export interface QuoteSpec {
  url: string;
  body: Record<string, unknown>;
  price: string;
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
export const providersRescan = () => invoke<ProviderInfo[]>("providers_rescan");
export const catalogList = (force = false, provider?: string) =>
  invoke<CatalogState[]>("catalog_list", { force, provider });
export const catalogStore = (provider: string, entries: CatalogEntry[]) =>
  invoke<null>("catalog_store", { provider, entries });
export const providerFetch = (
  provider: string,
  url: string,
  init: { method?: "GET" | "POST"; body?: unknown } = {},
) => invoke<FetchResult>("provider_fetch", { provider, url, ...init });
export const providerOpen = (provider: string, link: "signup" | "docs" | "terms") =>
  invoke<null>("provider_open", { provider, link });
export const keySet = (name: string, value: string) => invoke<null>("key_set", { name, value });
export const keyDelete = (name: string) => invoke<null>("key_delete", { name });
export const settingsGet = () => invoke<Record<string, string>>("settings_get");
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
}

export interface LibraryItem {
  id: string;
  asset: RouterAsset | null;
  job: RouterJob | null;
  refs: Thread[];
  createdAt: number;
}

export interface JobRequest {
  provider: string;
  model: string;
  input: Record<string, unknown>;
  estimatedCostUsd: number | null;
  project: string | null;
  threads: Thread[];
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
}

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
export const assetsDelete = (ids: string[]) => invoke<null>("assets_delete", { ids });
export const assetsRate = (ids: string[], rating: number) =>
  invoke<null>("assets_rate", { ids, rating });
export const assetReveal = (id: string) => invoke<null>("asset_reveal", { id });
export const projectsList = () => invoke<ProjectInfo[]>("projects_list");
export const projectCreate = (name: string) => invoke<null>("project_create", { name });
export const providersFolderOpen = () => invoke<string>("providers_folder_open");
export const trayLabels = (labels: TrayLabels) => invoke<null>("tray_labels", { labels });

/** Sends a dropped or picked file's bytes; the core imports it into the router library. */
export const assetImport = async (file: File) =>
  invoke<LibraryItem>("asset_import", new Uint8Array(await file.arrayBuffer()), {
    headers: { "x-file-name": encodeURIComponent(file.name) },
  });

/** `media://` on macOS/Linux, `http://media.localhost` on Windows (Tauri's custom scheme convention). */
const MEDIA_BASE = /Windows/.test(globalThis.navigator?.userAgent ?? "")
  ? "http://media.localhost"
  : "media://localhost";
export const mediaUrl = (kind: "asset" | "preview", id: string) => `${MEDIA_BASE}/${kind}/${id}`;
