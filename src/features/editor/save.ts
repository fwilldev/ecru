import { invoke } from "@tauri-apps/api/core";
import { settingsGet, type LibraryItem } from "../../core";
import { defaultRecipe, parseRecipe, serializeRecipe, type Recipe } from "./recipe";

/** app.db setting that holds the recipe of an edited asset (mirrors `editor::RECIPE_PREFIX`). */
export const RECIPE_KEY = (assetId: string) => `editor.recipe.${assetId}`;

/** Slot field of the `edit` thread from an edited asset to its source. */
export const EDIT_FIELD = "edit";

export type SaveFormat = "image/png" | "image/jpeg" | "image/webp";

/** Lossless sources stay PNG; lossy ones become a high-quality JPEG (WebKit cannot encode WebP). */
export const exportType = (mime: string): "image/png" | "image/jpeg" =>
  /png|gif|bmp|tiff/i.test(mime) || !mime ? "image/png" : "image/jpeg";

/**
 * The bytes go as the raw IPC body, never as JSON; the metadata rides in headers. A chat local edit
 * passes `local` instead of an editor recipe: its ops are stored apart (`editor.local.<id>`) and its
 * logos get reference threads.
 */
export async function saveEdit(
  blob: Blob,
  meta: {
    sourceId: string;
    recipe: Recipe | null;
    local?: { ops: unknown[]; refs: string[]; revisionOf?: string };
    /** An editor document id: stored instead of a recipe, reopens the layers. */
    doc?: string;
    /** WebP: the blob is a PNG that the core re-encodes losslessly. */
    webp?: boolean;
    project: string | null;
    name: string;
  },
): Promise<LibraryItem> {
  const ext = meta.webp ? "webp" : blob.type === "image/jpeg" ? "jpg" : "png";
  const recipe = meta.local
    ? JSON.stringify({ v: 1, kind: "local_edit", ops: meta.local.ops })
    : meta.doc
      ? JSON.stringify({ v: 2, kind: "document", doc: meta.doc })
      : serializeRecipe(meta.recipe ?? defaultRecipe());
  const headers: Record<string, string> = {
    "x-file-name": `edit.${ext}`,
    "x-source-id": meta.sourceId,
    "x-recipe": encodeURIComponent(recipe),
    "x-name": encodeURIComponent(meta.name),
  };
  if (meta.local) {
    headers["x-kind"] = "local";
    headers["x-refs"] = encodeURIComponent(meta.local.refs.join(","));
    if (meta.local.revisionOf) headers["x-revision-of"] = encodeURIComponent(meta.local.revisionOf);
  }
  if (meta.project) headers["x-project"] = encodeURIComponent(meta.project);
  return invoke<LibraryItem>("asset_edit_save", new Uint8Array(await blob.arrayBuffer()), {
    headers,
  });
}

/** app.db setting of a chat local edit's ops (mirrors `local_edit::OPS_PREFIX`). */
export const LOCAL_KEY = (assetId: string) => `editor.local.${assetId}`;

export type StoredEdit =
  | { kind: "recipe"; recipe: Recipe }
  | { kind: "document"; doc: string }
  | { kind: "local"; ops: unknown[] };

/** What reopens an edited asset: a recipe v1, an editor document or a chat design's ops. */
export function parseStoredEdit(recipeJson?: string, localJson?: string): StoredEdit | null {
  if (recipeJson) {
    try {
      const v = JSON.parse(recipeJson) as { kind?: unknown; doc?: unknown };
      if (v?.kind === "document" && typeof v.doc === "string")
        return { kind: "document", doc: v.doc };
    } catch {
      return null;
    }
    const recipe = parseRecipe(recipeJson);
    return recipe ? { kind: "recipe", recipe } : null;
  }
  if (localJson) {
    try {
      const v = JSON.parse(localJson) as { ops?: unknown };
      if (Array.isArray(v?.ops)) return { kind: "local", ops: v.ops };
    } catch {
      return null;
    }
  }
  return null;
}

export async function storedEdit(assetId: string): Promise<StoredEdit | null> {
  const all = await settingsGet();
  return parseStoredEdit(all[RECIPE_KEY(assetId)], all[LOCAL_KEY(assetId)]);
}

export async function storedRecipe(assetId: string): Promise<Recipe | null> {
  const e = await storedEdit(assetId);
  return e?.kind === "recipe" ? e.recipe : null;
}
