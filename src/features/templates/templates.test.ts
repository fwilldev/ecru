import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import type { ChainRun } from "../../core";
import { emptyTemplate, type Slot, type Template } from "./api";
import {
  initialValues,
  logoLayer,
  move,
  previewFromRun,
  previewKind,
  previewStep,
  sampleVars,
  varsFrom,
} from "./preview";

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

describe("follow-up 2: logo override, previews", () => {
  const withLogo = (over: Partial<Template> = {}): Template => ({
    ...emptyTemplate(),
    steps: [
      {
        action: "local_edit",
        source: "{{slot:image}}",
        ops: [
          { op: "canvas", id: "canvas", width: 1080, height: 1350 },
          { op: "overlay_image", id: "logo", asset: "{{brand.logo}}" },
        ],
      },
    ],
    ...over,
  });

  it("finds the logo layer for the position override", () => {
    expect(logoLayer(withLogo())).toBe("logo");
    expect(logoLayer(emptyTemplate())).toBeNull();
  });

  it("takes the last result of a finished run as preview, only once", () => {
    const run = (state: ChainRun["state"]): Pick<ChainRun, "state" | "states"> => ({
      state,
      states: [
        {
          state: "done" as const,
          jobId: null,
          assetIds: ["a1"],
          frameId: null,
          costUsd: 0,
          error: null,
        },
        {
          state: "done" as const,
          jobId: null,
          assetIds: ["a2"],
          frameId: null,
          costUsd: 0,
          error: null,
        },
      ],
    });
    expect(previewFromRun(withLogo(), run("done"))).toBe("a2");
    expect(previewFromRun(withLogo(), run("running"))).toBeNull();
    expect(previewFromRun(withLogo({ preview_asset_id: "p" }), run("done"))).toBeNull();
    expect(previewFromRun(withLogo(), null)).toBeNull();
  });

  it("says what the preview pane can show", () => {
    expect(previewKind(withLogo(), {})).toBe("pick");
    expect(previewKind(withLogo(), { image: "i1" })).toBe("live");
    expect(previewKind(withLogo({ kind: "video" }), { image: "i1" })).toBe("video");
    const gen = withLogo({ steps: [{ action: "generate", task: "image-to-image" }] });
    expect(previewKind(gen, { image: "i1" })).toBe("model");
  });
});
