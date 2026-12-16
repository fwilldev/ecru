import type { LoraFolder } from "../../core";

export type LoraFolderAdvice = {
  /** `suggest`: no folder set yet; `unread`: the set folder is not one ComfyUI reads. */
  kind: "suggest" | "unread";
  /** The one existing folder ComfyUI reports, offered as a one-click fix. */
  path: string | null;
  paths: string[];
};

// ponytail: case-insensitive like Windows/macOS; a case-only mismatch on Linux passes unnoticed.
const norm = (p: string) => p.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

/** ComfyUI scans its LoRA folders recursively, so a subfolder counts too. */
const inside = (dir: string, root: string) => {
  const d = norm(dir);
  const r = norm(root);
  return d === r || d.startsWith(`${r}/`);
};

/** What Settings › Local says about the LoRA folder, given the folders ComfyUI reports. */
export function loraFolderAdvice(dir: string, folders: LoraFolder[]): LoraFolderAdvice | null {
  if (!folders.length) return null;
  const existing = folders.filter((f) => f.exists);
  const path = existing.length === 1 ? (existing[0]?.path ?? null) : null;
  if (!dir.trim()) return path ? { kind: "suggest", path, paths: [] } : null;
  if (folders.some((f) => inside(dir, f.path))) return null;
  return { kind: "unread", path, paths: folders.map((f) => f.path) };
}
