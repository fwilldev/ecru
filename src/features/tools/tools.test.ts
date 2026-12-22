import { describe, expect, it } from "vitest";
import mock from "../../catalog/__snapshots__/mock.models.json";
import type { CatalogModel } from "../../catalog/types";
import type { MediaOp } from "../../core";
import {
  TEMPLATES,
  buildSteps,
  canSwap,
  chainFrom,
  emptyStep,
  type BuilderStep,
  fromSteps,
  insertStep,
  removeStep,
  stepKinds,
  swapSteps,
  starterChain,
  stepModels,
} from "./chain";
import { offersFor, tasksFor } from "../../data/store";
import {
  DEFAULT_FORM,
  accepts,
  inputKind,
  inputKinds,
  isToolTask,
  mediaParams,
  mediaTool,
  missingSlot,
  providerTools,
  toolInput,
  toolSlots,
} from "./tools";

const catalog = mock as unknown as CatalogModel[];
const upscaler: CatalogModel = {
  provider: "mock",
  model: "x/upscale",
  name: "Upscale",
  modality: "image",
  tasks: ["upscale"],
  controls: [],
  extra: { scale: { type: "integer", enum: ["2", "4"] } },
  media: { images: [{ field: "image_url", max: 1 }] },
  content: "filtered",
  promptField: null,
  priceHint: { unit: "image", usd: 0.001 },
};
const lipsync: CatalogModel = {
  ...upscaler,
  model: "x/lipsync",
  name: "Lipsync",
  modality: "video",
  tasks: ["lipsync"],
  extra: {},
  media: {
    videos: [{ field: "video_url", max: 1, required: true }],
    audio: [{ field: "audio_url", max: 1, required: true }],
  },
};
const tool = (id: MediaOp) => mediaTool(id);

describe("media tools", () => {
  it("builds router parameters and names what is missing", () => {
    expect(mediaParams(tool("extract_frame"), DEFAULT_FORM)).toEqual({ missing: "asset_id" });
    const f = { ...DEFAULT_FORM, assets: { asset_id: ["v1"] } };
    expect(mediaParams(tool("extract_frame"), f)).toEqual({
      params: { asset_id: "v1", at: "last" },
    });
    expect(mediaParams(tool("extract_frame"), { ...f, at: "time", seconds: 1.5 })).toEqual({
      params: { asset_id: "v1", at: 1.5 },
    });
    expect(mediaParams(tool("reframe"), { ...f, aspect: "1:1", mode: "pad" })).toEqual({
      params: { asset_id: "v1", aspect: "1:1", mode: "pad" },
    });
    expect(mediaParams(tool("trim"), { ...f, start: 2, end: 1 })).toEqual({ missing: "end" });
    expect(mediaParams(tool("trim"), { ...f, start: 0.5, end: 2 })).toEqual({
      params: { asset_id: "v1", start: 0.5, end: 2 },
    });
    expect(mediaParams(tool("concat"), { ...DEFAULT_FORM, assets: { asset_ids: ["a"] } })).toEqual({
      missing: "asset_ids",
    });
    expect(
      mediaParams(tool("overlay"), {
        ...DEFAULT_FORM,
        assets: { base_asset_id: ["b"], overlay_asset_id: ["l"] },
        x: 10.4,
        y: 3,
        width: 0,
      }),
    ).toEqual({ params: { base_asset_id: "b", overlay_asset_id: "l", x: 10, y: 3 } });
    expect(accepts("sound", { kind: "video" })).toBe(true);
    expect(accepts("video", { kind: "image" })).toBe(false);
    expect(accepts("visual", { kind: "image" })).toBe(true);
  });
});

describe("provider tools from the catalog", () => {
  it("lists tool tasks, never generation tasks", () => {
    const tools = providerTools([...catalog, upscaler, lipsync]);
    // The mock package's own upscale-2x and cutout (background-removal) models appear as tools too.
    expect(tools.map((t) => t.task)).toEqual(["bg_remove", "lipsync", "upscale"]);
    expect(tools.find((t) => t.task === "upscale")?.models.map((m) => m.model)).toEqual([
      "mock/upscale-2x",
      "x/upscale",
    ]);
    expect(isToolTask("bg_remove") && !isToolTask("i2v")).toBe(true);
  });

  it("fills media fields and the controls", () => {
    expect(toolSlots(upscaler)).toEqual([
      { field: "image_url", kind: "image", index: 0, required: true },
    ]);
    expect(missingSlot(upscaler, [null])?.field).toBe("image_url");
    expect(toolInput(upscaler, ["a1"], { scale: "4" })).toEqual({
      image_url: "{{asset:a1}}",
      scale: 4,
    });
    expect(toolInput(lipsync, ["v1", "s1"], {})).toEqual({
      video_url: "{{asset:v1}}",
      audio_url: "{{asset:s1}}",
    });
    expect(missingSlot(lipsync, ["v1", null])?.field).toBe("audio_url");
  });
});

describe("chain builder", () => {
  it("builds the starter chain with placeholders, roles and a total", () => {
    const b = starterChain(catalog, "a lantern");
    const r = buildSteps(b, catalog);
    if ("error" in r) throw new Error(r.error);
    expect(r.steps.map((s) => s.kind)).toEqual(["generate", "generate", "generate", "edit"]);
    expect(r.steps[0]?.model).toBe("mock/still-fast");
    expect(r.steps[1]?.input.start_image).toBe("{{step:1}}");
    expect(r.steps[2]?.input.start_image).toBe("{{step:2:last_frame}}");
    expect(r.steps[1]?.roles).toEqual({ start_image: "first" });
    expect(r.steps[3]?.input).toEqual({ asset_ids: ["{{step:2}}", "{{step:3}}"] });
    expect(r.total).toBeGreaterThan(0);
    expect(fromSteps(r.steps, catalog)).toEqual(
      b.map((s) => ({ ...s, values: {}, join: s.kind === "concat" ? s.join : [] })),
    );
  });

  it("keeps sources right when steps are inserted, removed and swapped", () => {
    const b = starterChain(catalog, "x");
    const shape = (s: BuilderStep[]) =>
      s.map((x) => (x.kind === "concat" ? x.join : `${x.from}${x.lastFrame ? "L" : ""}`));
    expect(shape(b)).toEqual(["0", "1", "2L", [2, 3]]);
    expect(shape(insertStep(b, 1, emptyStep()))).toEqual(["0", "0", "1", "3L", [3, 4]]);
    // The third step falls back to what the removed one used.
    expect(shape(removeStep(b, 1))).toEqual(["0", "1", [2]]);
    expect(shape(removeStep(b, 0))).toEqual(["0", "1L", [1, 2]]);
    expect(canSwap(b, 0)).toBe(false);
    const two = insertStep(b, 4, emptyStep({ from: 1 }));
    expect(canSwap(two, 3)).toBe(true);
    expect(shape(swapSteps(two, 3))).toEqual(["0", "1", "2L", "1", [2, 3]]);
    expect(stepKinds(b, catalog)).toEqual(["image", "video", "video", "video"]);
    for (const k of TEMPLATES)
      expect(
        "steps" in
          buildSteps(
            chainFrom(k, catalog, "x").map((s) => ({ ...s, prompt: s.prompt || "x" })),
            catalog,
          ),
      ).toBe(true);
  });

  it("restores changed settings of a saved chain, not the defaults", () => {
    const b = starterChain(catalog, "x");
    const m = catalog.find((x) => `${x.provider}:${x.model}` === b[1]?.offer);
    const d = m?.controls.find((c) => c.kind === "duration");
    if (!d || d.kind !== "duration") throw new Error("no duration");
    const long = d.options?.at(-1) ?? d.max;
    const r = buildSteps(
      b.map((s, k) => (k === 1 ? { ...s, values: { [d.field]: long } } : s)),
      catalog,
    );
    if (!("steps" in r)) throw new Error(r.error);
    expect(fromSteps(r.steps, catalog).map((s) => s.values)).toEqual([
      {},
      { [d.field]: long },
      {},
      {},
    ]);
  });

  it("rejects broken chains with the step that is wrong", () => {
    const b = starterChain(catalog, "x");
    expect(buildSteps([{ ...(b[0] as BuilderStep), prompt: " " }], catalog)).toEqual({
      error: "prompt",
      at: 1,
    });
    expect(
      buildSteps([b[0] as BuilderStep, { ...(b[1] as BuilderStep), from: 2 }], catalog),
    ).toEqual({ error: "order", at: 2 });
    expect(
      buildSteps([b[0] as BuilderStep, { ...(b[1] as BuilderStep), lastFrame: true }], catalog),
    ).toEqual({
      error: "lastFrame",
      at: 2,
    });
    expect(
      buildSteps([b[0] as BuilderStep, emptyStep({ kind: "concat", join: [1, 1] })], catalog),
    ).toEqual({
      error: "concatVideos",
      at: 2,
    });
    expect(buildSteps([emptyStep({ offer: "nope" })], catalog)).toEqual({ error: "model", at: 1 });
    expect(buildSteps([], catalog)).toEqual({ error: "empty", at: 0 });
    expect(stepModels(catalog, true).map((m) => m.model)).toEqual([
      "mock/motion-loop",
      "mock/still-uncensored",
    ]);
  });
});

describe("upscalers by input media", () => {
  const video: CatalogModel = {
    ...upscaler,
    model: "x/video-upscale",
    name: "Video Upscaler",
    // A catalog section that files everything as image must not put it among the image upscalers.
    modality: "image",
    media: { videos: [{ field: "video_url", max: 1 }] },
  };
  const both: CatalogModel = {
    ...upscaler,
    model: "x/any",
    modality: "video",
    media: { images: [{ field: "image_url", max: 1 }], videos: [{ field: "video_url", max: 1 }] },
  };

  it("classifies by the media slots, else the catalog modality", () => {
    expect(inputKind(upscaler)).toBe("image");
    expect(inputKind(video)).toBe("video");
    expect(inputKind(both)).toBe("video");
    expect(inputKind({ ...upscaler, media: {} })).toBe("image");
    expect(inputKind({ ...upscaler, media: {}, model: "video:x/draft" })).toBe("video");
    expect(inputKind({ ...upscaler, media: {}, name: "Video Upscaler" })).toBe("video");
    expect(inputKinds([video, upscaler])).toEqual(["image", "video"]);
    expect(inputKinds([upscaler])).toEqual(["image"]);
  });

  it("keeps the Composer's image and video upscale lists apart", () => {
    const all = [upscaler, video, lipsync];
    expect(offersFor(all, "image", "upscale").map((m) => m.model)).toEqual(["x/upscale"]);
    expect(offersFor(all, "video", "upscale").map((m) => m.model)).toEqual(["x/video-upscale"]);
    expect(tasksFor([video], "image")).not.toContain("upscale");
    expect(tasksFor([video], "video")).toContain("upscale");
  });
});
