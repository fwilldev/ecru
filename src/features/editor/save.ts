import { invoke } from "@tauri-apps/api/core";
import { settingsGet, type LibraryItem } from "../../core";
import { defaultRecipe, parseRecipe, serializeRecipe, type Recipe } from "./recipe";

/** app.db setting that holds the recipe of an edited asset (mirrors `editor::RECIPE_PREFIX`). */
export const RECIPE_KEY = (assetId: string) => `editor.recipe.${assetId}`;

/** Slot field of the `edit` thread from an edited asset to its source. */
export const EDIT_FIELD = "edit";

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
    project: string | null;
    name: string;
  },
): Promise<LibraryItem> {
  const ext = blob.type === "image/jpeg" ? "jpg" : "png";
  const recipe = meta.local
    ? JSON.stringify({ v: 1, kind: "local_edit", ops: meta.local.ops })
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

export async function storedRecipe(assetId: string): Promise<Recipe | null> {
  const json = (await settingsGet())[RECIPE_KEY(assetId)];
  return json ? parseRecipe(json) : null;
}
