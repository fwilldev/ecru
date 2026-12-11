/**
 * "Save as template" on a finished plan card, without the LLM: the plan's steps become a template.
 * The edited image (or video) becomes the slot `image` (`video`), chosen texts become text slots
 * with their text as default, logos go to the brand kit (`{{brand.logo}}`) when one is chosen, and
 * every layer gets an id so later runs can override it.
 */
import { emptyTemplate, type Slot, type Template } from "../templates/api";
import type { LocalOp } from "../editor/localEdit";
import type { PlanStepArgs } from "./api";

export interface SaveChoices {
  name: string;
  /** Per text op of the plan (in step and op order): becomes a slot. */
  textSlots: boolean[];
  /** A brand kit (existing id, or one about to be created): logos become `{{brand.logo}}`. */
  withBrand: boolean;
  brandId: string | null;
  video: boolean;
  /** Format when the plan has no canvas op (the result's size). */
  size: [number, number];
  labels: { image: string; video: string; text: (n: number) => string };
}

const plain = (s: string | undefined): s is string => !!s && !s.includes("{{");

/** The texts of a plan's local edits, in order (what `textSlots` refers to). */
export const planTexts = (steps: PlanStepArgs[]): string[] =>
  steps.flatMap((s) => (s.ops ?? []).flatMap((o) => (o.op === "text" ? [o.text] : [])));

export const canSaveAsTemplate = (steps: PlanStepArgs[]) =>
  steps.some((s) => s.action === "local_edit" && (s.ops?.length ?? 0) > 0);

/** The template, and the logo asset ids a new brand kit should get. */
export function templateFromPlan(
  steps: PlanStepArgs[],
  c: SaveChoices,
): { template: Template; logos: string[] } {
  const slots: Slot[] = [];
  const logos: string[] = [];
  const used = new Set<string>();
  const idOf = (base: string) => {
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
  let sourced = false;
  let textN = 0;
  let size: [number, number] = c.size;
  const out: PlanStepArgs[] = steps.map((st) => {
    const s: PlanStepArgs = structuredClone(st);
    delete s.reason;
    if (!sourced && plain(s.source) && (s.action === "local_edit" || s.action === "vectorize")) {
      const key = c.video ? "video" : "image";
      slots.push({
        key,
        label: c.video ? c.labels.video : c.labels.image,
        type: key,
        required: true,
      });
      s.source = `{{slot:${key}}}`;
      sourced = true;
    }
    if (s.ops) {
      s.ops = s.ops.map((o): LocalOp => {
        const op = { ...o };
        if (op.op === "canvas") size = [op.width, op.height];
        if (op.op === "text") {
          const n = textN++;
          op.id ??= idOf(n === 0 ? "headline" : `text-${n + 1}`);
          if (c.textSlots[n]) {
            const key = n === 0 ? "headline" : `text_${n + 1}`;
            slots.push({
              key,
              label: c.labels.text(n + 1),
              type: "text",
              required: false,
              default: op.text,
            });
            op.text = `{{slot:${key}}}`;
          }
        } else if (op.op === "overlay_image") {
          op.id ??= idOf("logo");
          if (c.withBrand && plain(op.asset)) {
            if (!logos.includes(op.asset)) logos.push(op.asset);
            op.asset = "{{brand.logo}}";
          }
        } else op.id ??= idOf(op.op);
        used.add(op.id);
        return op;
      });
    }
    return s;
  });
  return {
    template: {
      ...emptyTemplate(),
      name: c.name.trim(),
      kind: c.video ? "video" : "image",
      width: size[0],
      height: size[1],
      brand_id: c.withBrand ? c.brandId : null,
      slots,
      steps: out,
    },
    logos,
  };
}
