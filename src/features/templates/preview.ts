/**
 * Pure helpers of the Templates tab (slot form → vars, sample values, layer reorder) and the live
 * preview: the core expands the template (`templateExpand`), the first local edit on an asset is
 * rendered by the local renderer at preview size. Free; nothing is saved.
 */
import { useEffect, useState } from "react";
import type { PlanStepArgs } from "../chat/api";
import { renderLocalEdit } from "../editor/localEdit";
import { fullOf } from "../references/common";
import { templateExpand, type Slot, type Template, type Vars } from "./api";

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

/** Live preview of an image template with these values (debounced); `url` is an object URL. */
export function usePreview(
  template: Template | null,
  vars: Vars,
  brand: string | null,
  max = 640,
): Preview {
  const [p, setP] = useState<Preview>(EMPTY);
  const key = JSON.stringify([template, vars, brand]);
  const active = !!template && template.kind === "image";
  useEffect(() => {
    if (!template || !active) return;
    let live = true;
    let made: string | null = null;
    const timer = setTimeout(() => {
      setP((x) => ({ ...x, busy: true }));
      templateExpand(template, vars, brand)
        .then(async (steps) => {
          const step = previewStep(steps);
          const src = step?.source && fullOf(step.source);
          if (!step?.source || !src) return { ...EMPTY };
          const out = await renderLocalEdit(src, step.ops ?? [], fullOf, max);
          made = URL.createObjectURL(out.blob);
          if (!live) URL.revokeObjectURL(made);
          return { ...EMPTY, url: made, source: step.source, missingFonts: out.missingFonts };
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
      if (made) URL.revokeObjectURL(made);
    };
    // `key` stands for the template, values and brand kit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, max]);
  return active ? p : EMPTY;
}
