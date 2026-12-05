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
