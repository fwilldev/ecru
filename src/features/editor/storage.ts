/**
 * Editor documents in app.db (`editor_documents`) and their pixel files in the app data dir
 * (`editor/<doc id>/<file id>`), through the core (`editor.rs`). A row without a saved asset is an
 * autosaved draft; a saved one belongs to the asset it rendered. The browser preview keeps both in
 * memory.
 */
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "../../shell/window-controls";

export interface DocRow {
  id: string;
  sourceAssetId: string | null;
  savedAssetId: string | null;
  /** Unix milliseconds. */
  updatedAt: number;
  /** Only from `docGet`. */
  data?: string;
}

/** Draft thumbnail: a small JPEG beside the document's pixel files. */
export const THUMB_FILE = "thumb.jpg";
export const THUMB = 320;

const mem = { docs: new Map<string, DocRow>(), blobs: new Map<string, Blob>() };

export const docList = (): Promise<DocRow[]> =>
  inTauri
    ? invoke<DocRow[]>("editor_docs_list")
    : Promise.resolve(
        [...mem.docs.values()]
          .map((r) => ({ ...r, data: undefined }))
          .sort((a, b) => b.updatedAt - a.updatedAt),
      );

export const docGet = (id: string): Promise<DocRow | null> =>
  inTauri
    ? invoke<DocRow | null>("editor_doc_get", { id })
    : Promise.resolve(mem.docs.get(id) ?? null);

export async function docPut(id: string, source: string | null, data: string) {
  if (inTauri) return invoke("editor_doc_put", { id, source, data });
  const prev = mem.docs.get(id);
  mem.docs.set(id, {
    id,
    sourceAssetId: source,
    savedAssetId: prev?.savedAssetId ?? null,
    updatedAt: Date.now(),
    data,
  });
}

/** Marks a document as the one behind a saved asset (it stops being a draft). */
export async function docSaved(id: string, assetId: string) {
  if (inTauri) return invoke("editor_doc_saved", { id, assetId });
  const d = mem.docs.get(id);
  if (d) mem.docs.set(id, { ...d, savedAssetId: assetId });
}

/** A new draft with the same data and files (reopening a saved result edits a copy). */
export async function docCopy(from: string): Promise<string> {
  if (inTauri) return invoke<string>("editor_doc_copy", { from });
  const d = mem.docs.get(from);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  if (d) mem.docs.set(id, { ...d, id, savedAssetId: null, updatedAt: Date.now() });
  for (const [k, b] of [...mem.blobs])
    if (k.startsWith(`${from}/`)) mem.blobs.set(`${id}/${k.slice(from.length + 1)}`, b);
  return id;
}

export async function docDelete(id: string) {
  if (inTauri) return invoke("editor_doc_delete", { id });
  mem.docs.delete(id);
  for (const k of [...mem.blobs.keys()]) if (k.startsWith(`${id}/`)) mem.blobs.delete(k);
}

/** Raw bytes as the IPC body, ids in headers (never JSON). */
export async function blobPut(doc: string, file: string, blob: Blob) {
  if (!inTauri) {
    mem.blobs.set(`${doc}/${file}`, blob);
    return;
  }
  await invoke("editor_blob_put", new Uint8Array(await blob.arrayBuffer()), {
    headers: { "x-doc": doc, "x-file": file },
  });
}

export async function blobGet(doc: string, file: string): Promise<Blob> {
  if (!inTauri) {
    const b = mem.blobs.get(`${doc}/${file}`);
    if (!b) throw new Error(`missing file ${file}`);
    return b;
  }
  const buf = await invoke<ArrayBuffer>("editor_blob_get", { doc, file });
  return new Blob([buf]);
}
