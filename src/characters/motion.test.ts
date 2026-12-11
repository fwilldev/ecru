import { describe, expect, it } from "vitest";
import type { CatalogModel } from "../catalog/types";
import {
  framePrompt,
  motionImages,
  motionInput,
  motionModels,
  motionPrompt,
  takesDrivingVideo,
} from "./motion";

const model = (over: Partial<CatalogModel>): CatalogModel => ({
  provider: "p",
  model: "m",
  name: "M",
  modality: "video",
  tasks: ["i2v"],
  controls: [{ kind: "aspect_ratio", field: "aspect_ratio", options: ["16:9", "9:16"] }],
  extra: {},
  media: {},
  content: "filtered",
  ...over,
});

const i2v = model({
  model: "i2v",
  media: { images: [{ field: "image", max: 1, roles: ["first"] }] },
});
const r2v = model({
  model: "r2v",
  tasks: ["r2v", "i2v"],
  media: {
    images: [{ field: "refs", max: 3 }],
    videos: [{ field: "motion_video", max: 1 }],
  },
});
const images = [
  { view: "face", assetId: "face" },
  { view: "body", assetId: "body" },
  { view: "side", assetId: "side" },
];
const spec = { motion: "waves at the camera", scene: "a café.", ratio: "9:16" };

describe("motion", () => {
  it("prompt: motion, scene, character phrase and clothing, adult rule", () => {
    const p = motionPrompt({ ...spec, phrase: "Mila, a woman in her 20s", wear: "red dress" });
    expect(p).toBe(
      "Vertical social media video: the person waves at the camera in a café. Realistic motion, natural lighting, the same person throughout. Mila, a woman in her 20s, wearing red dress. The person is a clearly adult man or woman, at least 21 years old.",
    );
    expect(motionPrompt({ ...spec, motion: "", phrase: "", wear: "" })).toContain(
      "the person moves naturally",
    );
  });

  it("start frame prompt places the same person in the scene", () => {
    const p = framePrompt({
      ...spec,
      ratio: "16:9",
      phrase: "",
      wear: "",
      frame: "medium shot",
      who: "a man in his 30s",
    });
    expect(p).toContain("same person as in the reference images");
    expect(p).toContain("a man in his 30s in a café, medium shot, horizontal smartphone photo");
  });

  it("models: R2V first, only video models that take images", () => {
    const t2v = model({ model: "t2v", tasks: ["t2v"] });
    expect(motionModels([i2v, t2v, r2v]).map((m) => m.model)).toEqual(["r2v", "i2v"]);
    expect(takesDrivingVideo(r2v)).toBe(true);
    expect(takesDrivingVideo(i2v)).toBe(false);
  });

  it("R2V gets the character set, I2V the start frame", () => {
    const base = { prompt: "x", ratio: "9:16", images };
    expect(motionImages({ ...base, model: r2v }).map((i) => i.assetId)).toEqual([
      "face",
      "body",
      "side",
    ]);
    expect(motionImages({ ...base, model: i2v, frame: "frame" })).toEqual([
      { assetId: "frame", role: "first", field: "image" },
    ]);
    const input = motionInput({ ...base, model: r2v, video: "clip" });
    expect(input.aspect_ratio).toBe("9:16");
    expect(input.motion_video).toBe("{{asset:clip}}");
    expect(motionInput({ ...base, model: i2v, video: "clip" }).motion_video).toBeUndefined();
  });
});
