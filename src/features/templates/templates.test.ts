import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import { emptyTemplate, type Slot } from "./api";
import { initialValues, move, previewStep, sampleVars, varsFrom } from "./preview";

const slots: Slot[] = [
  { key: "image", label: "Image", type: "image", required: true },
  { key: "headline", label: "Headline", type: "text", required: false },
  {
    key: "fit",
    label: "Fit",
    type: "choice",
    required: true,
    default: "contain",
    choices: ["contain", "cover"],
  },
];

describe("templates tab", () => {
  it("turns the form into vars: empty slots out, several images a batch", () => {
    expect(varsFrom(slots, { image: ["a"], headline: [" "], fit: ["cover"] })).toEqual({
      image: "a",
      fit: "cover",
    });
    expect(varsFrom(slots, { image: ["a", "b"], headline: ["Hi"] })).toEqual({
      image: ["a", "b"],
      headline: "Hi",
    });
    expect(initialValues(slots)).toEqual({ image: [], headline: [], fit: ["contain"] });
  });

  it("fills sample values for the editor preview", () => {
    const t = { ...emptyTemplate(), slots };
    expect(sampleVars(t, "s1")).toEqual({ image: "s1", headline: "Headline", fit: "contain" });
    expect(sampleVars(t, null)).not.toHaveProperty("image");
  });

  it("previews the first local edit on an asset and reorders layers", () => {
    expect(
      previewStep([{ action: "generate" }, { action: "local_edit", source: "{{step:1}}" }]),
    ).toBeUndefined();
    expect(previewStep([{ action: "local_edit", source: "a1", ops: [] }])?.source).toBe("a1");
    expect(move([1, 2, 3], 0, 1)).toEqual([2, 1, 3]);
    expect(move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(move([1, 2, 3], 2, -1)).toEqual([1, 3, 2]);
  });

  it("has every layer kind and slot type labelled", () => {
    for (const k of ["canvas", "shape", "text", "overlay_image", "adjust"])
      expect(en.templates.ops).toHaveProperty(k);
    for (const k of ["image", "video", "text", "choice", "color"])
      expect(en.templates.slotTypes).toHaveProperty(k);
  });
});
