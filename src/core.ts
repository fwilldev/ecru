import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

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
