import { describe, expect, it } from "vitest";
import { canSaveAsTemplate, planTexts, templateFromPlan, type SaveChoices } from "./saveTemplate";
import type { PlanStepArgs } from "./api";

const steps: PlanStepArgs[] = [
  {
    action: "local_edit",
    source: "img1",
    reason: "x",
    ops: [
      { op: "canvas", width: 1080, height: 1920, fit: "cover" },
      { op: "text", text: "Sommerfest", font: "fraunces" },
      { op: "text", text: "@acme" },
      { op: "overlay_image", asset: "logo1", anchor: "bottom-right" },
    ],
  },
];

const choices = (c: Partial<SaveChoices> = {}): SaveChoices => ({
  name: " Story ",
  textSlots: [true, false],
  withBrand: true,
  brandId: "b1",
  video: false,
  size: [800, 600],
  labels: { image: "Image", video: "Video", text: (n) => `Text ${n}` },
  ...c,
});

describe("save as template", () => {
  it("turns the source, chosen texts and the logo into slots and brand placeholders", () => {
    expect(canSaveAsTemplate(steps)).toBe(true);
    expect(planTexts(steps)).toEqual(["Sommerfest", "@acme"]);
    const { template, logos } = templateFromPlan(steps, choices());
    expect(template.name).toBe("Story");
    expect([template.width, template.height, template.kind]).toEqual([1080, 1920, "image"]);
    expect(template.brand_id).toBe("b1");
    expect(template.slots.map((s) => [s.key, s.type, s.default ?? null])).toEqual([
      ["image", "image", null],
      ["headline", "text", "Sommerfest"],
    ]);
    const s = template.steps[0];
    expect(s?.source).toBe("{{slot:image}}");
    expect(s?.reason).toBeUndefined();
    const ops = s?.ops ?? [];
    expect(ops.map((o) => o.id)).toEqual(["canvas", "headline", "text-2", "logo"]);
    expect(ops[1]).toMatchObject({ text: "{{slot:headline}}", font: "fraunces" });
    expect(ops[2]).toMatchObject({ text: "@acme" });
    expect(ops[3]).toMatchObject({ asset: "{{brand.logo}}", anchor: "bottom-right" });
    expect(logos).toEqual(["logo1"]);
    // The plan itself is untouched.
    expect(steps[0]?.source).toBe("img1");
  });

  it("keeps the logo fixed without a brand kit and takes the result size without a canvas", () => {
    const plain: PlanStepArgs[] = [
      { action: "local_edit", source: "v1", ops: [{ op: "overlay_image", asset: "logo1" }] },
    ];
    const { template, logos } = templateFromPlan(plain, choices({ withBrand: false, video: true }));
    expect(template.kind).toBe("video");
    expect(template.slots[0]?.key).toBe("video");
    expect(template.steps[0]?.ops?.[0]).toMatchObject({ asset: "logo1", id: "logo" });
    expect([template.width, template.height]).toEqual([800, 600]);
    expect(template.brand_id).toBeNull();
    expect(logos).toEqual([]);
    expect(canSaveAsTemplate([{ action: "generate", model: "m" }])).toBe(false);
  });
});
