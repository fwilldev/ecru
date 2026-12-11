/**
 * Pure helpers of the Templates tab (slot form → vars, sample values, layer reorder) and the live
 * preview: the core expands the template (`templateExpand`), the first local edit on an asset is
 * rendered by the local renderer at preview size. Free; nothing is saved.
 */
import { useEffect, useState } from "react";
import type { ChainRun } from "../../core";
import type { PlanStepArgs } from "../chat/api";
import { renderLocalEdit } from "../editor/localEdit";
import { fullOf } from "../references/common";
import { templateExpand, templateSave, type Slot, type Template, type Vars } from "./api";
import { reloadTemplates } from "./store";

/** Form state of one slot: asset ids for image/video slots (several = a batch), else one value. */
export type SlotValues = Record<string, string[]>;

/** The form's values as `vars`: empty slots left out, several assets as a list (a batch). */
export function varsFrom(slots: Slot[], values: SlotValues): Vars {
  const out: Vars = {};
  for (const s of slots) {
    const v = (values[s.key] ?? []).map((x) => x.trim()).filter(Boolean);
    if (!v.length) continue;
    const media = s.type === "image" || s.type === "video";
    out[s.key] = media && v.length > 1 ? v : (v[0] ?? "");
  }
  return out;
}

/** Initial form values: the slots' defaults. */
export const initialValues = (slots: Slot[]): SlotValues =>
  Object.fromEntries(slots.map((s) => [s.key, s.default ? [s.default] : []]));

/** Values for an editor preview: the sample image, labels as texts, defaults or the first choice. */
export function sampleVars(t: Template, sample: string | null): Vars {
  const out: Vars = {};
  for (const s of t.slots) {
    if (s.type === "image") {
      if (sample) out[s.key] = sample;
    } else if (s.type === "text") out[s.key] = s.default || s.label;
    else if (s.type === "choice") out[s.key] = s.default || s.choices?.[0] || "";
    else if (s.default) out[s.key] = s.default;
  }
  return out;
}

/** The step a preview renders: the first local edit whose source is a library asset. */
export const previewStep = (steps: PlanStepArgs[]) =>
  steps.find((s) => s.action === "local_edit" && !!s.source && !s.source.includes("{{"));

/** `list` with item `i` moved by `by` (−1 up, +1 down); out of range: unchanged. */
export function move<T>(list: T[], i: number, by: number): T[] {
  const j = i + by;
  if (i < 0 || j < 0 || i >= list.length || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j] as T, out[i] as T];
  return out;
}

/** Any CSS colour as `#rrggbb` for a colour input (the canvas normalises it); undefined if unknown. */
export function hexOf(color: string | undefined): string | undefined {
  if (!color || typeof document === "undefined") return undefined;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return undefined;
  ctx.fillStyle = color;
  return /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : undefined;
}

export interface Preview {
  url: string | null;
  /** The asset the preview was rendered from (for blur). */
  source: string | null;
  missingFonts: string[];
  error: string | null;
  busy: boolean;
}

const EMPTY: Preview = { url: null, source: null, missingFonts: [], error: null, busy: false };

/**
 * A rendered preview as a data URL: the app's CSP allows `data:` images but not `blob:`, so an
 * object URL would show as a broken image in the desktop app.
 */
export const dataUrl = (b: Blob) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error ?? new Error("read"));
    r.readAsDataURL(b);
  });

/** Live preview of an image template with these values (debounced); `url` is a data URL. */
export function usePreview(
  template: Template | null,
  vars: Vars,
  brand: string | null,
  max = 640,
  overrides?: Record<string, unknown>,
): Preview {
  const [p, setP] = useState<Preview>(EMPTY);
  const key = JSON.stringify([template, vars, brand, overrides]);
  const active = !!template && template.kind === "image";
  useEffect(() => {
    if (!template || !active) return;
    let live = true;
    const timer = setTimeout(() => {
      setP((x) => ({ ...x, busy: true }));
      templateExpand(template, vars, brand, overrides)
        .then(async (steps) => {
          const step = previewStep(steps);
          const src = step?.source && fullOf(step.source);
          if (!step?.source || !src) return { ...EMPTY };
          const out = await renderLocalEdit(src, step.ops ?? [], fullOf, max);
          const url = await dataUrl(out.blob);
          return { ...EMPTY, url, source: step.source, missingFonts: out.missingFonts };
        })
        .then(
          (next) => live && setP(next),
          (e: unknown) =>
            live && setP({ ...EMPTY, error: String(e instanceof Error ? e.message : e) }),
        );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `key` stands for the template, values and brand kit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, max]);
  return active ? p : EMPTY;
}

/** Id of the template's first logo layer (an `overlay_image` with an id), if it has one. */
export const logoLayer = (t: Template): string | null =>
  t.steps.flatMap((s) => s.ops ?? []).find((o) => o.op === "overlay_image" && !!o.id)?.id ?? null;

/** The result that becomes a template's preview after a run: the last asset, only if none is set. */
export function previewFromRun(
  t: Template,
  run: Pick<ChainRun, "state" | "states"> | null,
): string | null {
  if (t.preview_asset_id || run?.state !== "done") return null;
  const ids = run.states.flatMap((s) => s.assetIds);
  return ids[ids.length - 1] ?? null;
}

/**
 * What the preview pane can show: a live render (layout templates with an image), a note that the
 * result comes from the model (templates starting with a generate step) or that videos have no live
 * preview, else a request for a sample image.
 */
export function previewKind(t: Template, vars: Vars): "live" | "model" | "video" | "pick" {
  if (t.kind === "video") return "video";
  if (t.steps[0]?.action === "generate") return "model";
  const image = t.slots.find((s) => s.type === "image");
  return !image || vars[image.key] ? "live" : "pick";
}

/** Stores `assetId` as the template's card preview (the template stays otherwise unchanged). */
export async function setPreview(t: Template, assetId: string): Promise<void> {
  await templateSave({ ...t, preview_asset_id: assetId });
  await reloadTemplates();
}
