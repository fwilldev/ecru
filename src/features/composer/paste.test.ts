import { describe, expect, it } from "vitest";
import type { Slot } from "../../data/store";
import { planPaste } from "./paste";

const img = (name: string) => new File(["x"], name, { type: "image/png" });
const vid = (name: string) => new File(["x"], name, { type: "video/mp4" });
const ref: Slot = { role: "reference", field: "image_urls" };

describe("planPaste", () => {
  it("fills free image slots in order and skips filled ones and the mask", () => {
    const slots: Slot[] = [ref, ref, ref, { role: "mask", field: "mask_url" }];
    const a = img("a.png");
    const b = img("b.png");
    const c = img("c.png");
    const plan = planPaste(slots, ["x", null, null, null], [a, b, c]);
    expect(plan.fills).toEqual([
      { index: 1, file: a },
      { index: 2, file: b },
    ]);
    expect(plan.left).toBe(1);
  });

  it("puts videos only into video slots and ignores other files", () => {
    const slots: Slot[] = [{ role: "video", field: "video_url" }];
    const v = vid("v.mp4");
    const plan = planPaste(slots, [], [img("a.png"), new File(["x"], "t.txt"), v]);
    expect(plan.fills).toEqual([{ index: 0, file: v }]);
    expect(plan.left).toBe(1);
  });

  it("reports everything as left when the model takes no references", () => {
    expect(planPaste([], [], [img("a.png")])).toEqual({ fills: [], left: 1 });
  });
});
