/**
 * Dev check (smoke): every prompt action × mask mode leaves the pixels outside its blend mask
 * byte-identical. Runs each action on the open document's selection with a stand-in result that
 * changes every pixel (inverted crop), compares full-size exports before and after, then undoes it.
 */
import type { Ctx } from "../actions";
import type { CatalogModel } from "../../../catalog/types";
import { growSel, invertSel, isEmpty, type Sel } from "../selection/selection";
import { ctx2d } from "../pixels";
import { growFor } from "./region";
import { regionFor, runAction } from "./run";
import { selBounds } from "../selection/selection";
import { standIn } from "./mock";
import { EDITOR_SAMPLES } from "./samples";
import type { ActionId } from "./actions";

const ACTIONS: ActionId[] = [
  "instruct",
  "fill",
  "remove",
  "bg_replace",
  "relight",
  "detail",
  "face",
  "upscale",
];

function models(): Record<"field" | "in_image" | "composite", CatalogModel> {
  const base = EDITOR_SAMPLES.find((m) => m.model === "fal-ai/nano-banana/edit") as CatalogModel;
  const images = [{ field: "image_url", max: 1, roles: ["reference" as const], required: true }];
  return {
    field: { ...base, model: "check/field", media: { images, mask: { field: "mask_url" } } },
    in_image: {
      ...base,
      model: "check/in-image",
      media: { images, mask: { field: "image_url", format: "alpha_in_image" } },
    },
    composite: base,
  };
}

export interface PreserveRow {
  action: ActionId;
  mode: string;
  changedInside: number;
  changedOutside: number;
}

export async function checkPreserve(c: Ctx): Promise<PreserveRow[]> {
  const sel = c.store.s.sel;
  if (!sel || isEmpty(sel)) throw new Error("select an area first");
  const pixels = () => {
    const cv = c.comp.exportCanvas(c.store.s.doc);
    const d = ctx2d(cv).getImageData(0, 0, cv.width, cv.height).data;
    cv.width = cv.height = 0;
    return d;
  };
  const rows: PreserveRow[] = [];
  standIn.invert = true;
  try {
    for (const action of ACTIONS)
      for (const [mode, model] of Object.entries(models())) {
        const { width: W, height: H } = c.store.s.doc;
        const b = selBounds(sel);
        const region = b ? regionFor(action, b, W, H) : { x: 0, y: 0, w: W, h: H };
        // What may change: the selection (the background for Replace background) grown by the
        // blend mask's reach, one pixel of resampling slack.
        const area: Sel = action === "bg_replace" ? invertSel(sel) : sel;
        const reach = growSel(area, growFor(action === "bg_replace" ? { w: W, h: H } : region) + 1);
        const before = pixels();
        await runAction(c, {
          action,
          model,
          prompt: "check",
          count: 1,
          references: [],
          strength: 0.3,
        });
        const after = pixels();
        let inside = 0;
        let outside = 0;
        for (let i = 0; i < W * H; i++) {
          const o = i * 4;
          const same =
            before[o] === after[o] &&
            before[o + 1] === after[o + 1] &&
            before[o + 2] === after[o + 2] &&
            before[o + 3] === after[o + 3];
          if (same) continue;
          if (reach.data[i]) inside++;
          else outside++;
        }
        rows.push({ action, mode, changedInside: inside, changedOutside: outside });
        c.store.undo();
      }
  } finally {
    standIn.invert = false;
  }
  return rows;
}
