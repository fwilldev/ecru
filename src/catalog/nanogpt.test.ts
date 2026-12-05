import { describe, expect, it } from "vitest";
import nanogpt from "../../providers/nanogpt/catalog";
import adultMarkers from "../../providers/nanogpt/overrides/adult-markers.yaml?raw";
import imageList from "../../providers/nanogpt/fixtures/raw/image-models.json";
import videoList from "../../providers/nanogpt/fixtures/raw/video-models.json";
import e2eI2v from "../../providers/nanogpt/fixtures/raw/e2e-i2v-input.json";
import e2eEdit from "../../providers/nanogpt/fixtures/raw/e2e-edit-input.json";
import e2eT2i from "../../providers/nanogpt/fixtures/raw/e2e-t2i-input.json";
import { characterModels } from "../characters/characters";
import { buildInput, defaultValues, type ComposeRequest } from "./input";
import { estimateCost } from "./price";
import { toCatalogModels, type Override } from "./schema";
import type { AuthFetch } from "./source";
import type { CatalogModel } from "./types";

/** The override file as the Rust core hands it over (YAML parsed); two keys, so parsed by hand. */
const override: Override = {
  match: [...adultMarkers.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""),
  content: "explicit",
};

const urls: string[] = [];
const fetchFixtures: AuthFetch = async (url) => {
  urls.push(url);
  const path = new URL(url).pathname;
  const body = path.endsWith("/image-models")
    ? imageList
    : path.endsWith("/video-models")
      ? videoList
      : null;
  return body ? { status: 200, body: JSON.stringify(body) } : { status: 404, body: "" };
};

const entries = await nanogpt.load({ authFetch: fetchFixtures, keyAvailable: false });
const models = toCatalogModels("nanogpt", entries, [override]);

const find = (id: string): CatalogModel => {
  const m = models.find((x) => x.model === id);
  if (!m) throw new Error(`${id} missing`);
  return m;
};

const req = (r: Partial<ComposeRequest>): ComposeRequest => ({
  prompt: "",
  values: {},
  snippets: [],
  images: [],
  videos: [],
  loras: [],
  ...r,
});

describe("NanoGPT catalog.ts (real public model lists, 2026-12-05)", () => {
  it("loads both public lists and keeps every model", async () => {
    expect(urls).toEqual([
      "https://api.nano-gpt.com/api/v1/image-models?detailed=true",
      "https://api.nano-gpt.com/api/v1/video-models?detailed=true",
    ]);
    expect(models.length).toBe(imageList.data.length + videoList.data.length);
    await expect(JSON.stringify(models, null, 2) + "\n").toMatchFileSnapshot(
      "./__snapshots__/nanogpt.models.json",
    );
  });

  it("maps image resolutions onto the size control and prices each size", () => {
    const m = find("hidream");
    expect(m.tasks).toEqual(["t2i"]);
    expect(m.controls[0]).toMatchObject({ kind: "resolution", field: "size" });
    const sizes = (m.controls[0] as { options: string[] }).options;
    expect(sizes).toEqual(
      imageList.data.find((x) => x.id === "hidream")?.supported_parameters.resolutions,
    );
    expect(m.media.images).toBeUndefined();
    expect(estimateCost(m, defaultValues(m))).toMatchObject({ unit: "image", floor: false });
  });

  it("edit models take references as data URIs with the reference surcharge", () => {
    const m = find("minimax-h3/image-edit");
    expect(m.tasks).toEqual(["edit"]);
    expect(m.media.images).toEqual([
      { field: "imageDataUrls", max: 9, list: true, roles: ["reference"] },
    ]);
    const refs = (n: number) => ({
      size: "1k",
      imageDataUrls: Array.from({ length: n }, (_, i) => `{{asset:a${i}}}`),
    });
    // POST /api/estimate-image-cost on 2026-12-05: 0.03 with one reference, 0.04 with three.
    expect(estimateCost(m, refs(1))?.totalUsd).toBe(0.03);
    expect(estimateCost(m, refs(3))?.totalUsd).toBe(0.04);
    // flux-2-turbo: `per_image_with_references` 0.048 + 0.008 for the second reference = quote 0.056.
    const flux = find("flux-2-turbo");
    expect(estimateCost(flux, { size: "1024*1024" })?.totalUsd).toBe(0.04);
    expect(
      estimateCost(flux, { size: "1024*1024", imageDataUrls: ["{{asset:a}}", "{{asset:b}}"] })
        ?.totalUsd,
    ).toBe(0.056);
  });

  it("single-reference models use imageDataUrl, image-only models are promptless upscalers", () => {
    expect(find("flux-kontext").media.images?.[0]).toMatchObject({ field: "imageDataUrl", max: 1 });
    const bria = find("bria/upscale-exact");
    expect(bria.tasks).toEqual(["upscale"]);
    expect(bria.promptField).toBeNull();
    expect(bria.media.images?.[0]).toMatchObject({ field: "imageDataUrl", required: true });
    // Megapixel-band billing: an "at least" price from `starting_at`.
    expect(estimateCost(bria, {})).toMatchObject({ totalUsd: 0.08, floor: true });
    // Topaz takes an optional prompt but is still an upscaler.
    expect(find("topaz-image-upscale").tasks).toEqual(["upscale"]);
    expect(find("flux-lora/inpainting").media.mask).toEqual({ field: "maskDataUrl" });
  });

  it("token-billed models are lower bounds; the quote has the exact price", () => {
    expect(estimateCost(find("gpt-image-2.6-flare"), { size: "1k" })).toMatchObject({
      totalUsd: 0.0896,
      floor: true,
    });
  });

  it("rates content by NanoGPT's own markers", () => {
    const level = (id: string) => find(id).content;
    // Word markers in id or name, and the `spicy` tag.
    expect(level("qwen-edit-uncensored")).toBe("explicit");
    expect(level("nsfw-gen-illustrious")).toBe("explicit");
    expect(level("video:bytedance/seedance-2.5-spicy")).toBe("explicit");
    expect(level("video:ltx-2.3-spicy/image-to-video")).toBe("explicit");
    // Package override for markers the word rule misses.
    expect(level("hassaku-hentai")).toBe("explicit");
    expect(level("aniflatmix-anime-sfwnsfw")).toBe("explicit");
    // capabilities.nsfw (uncensored route, no filter) → permissive, also with the `nsfw` tag.
    expect(level("seedream-v4.5")).toBe("permissive");
    expect(level("cyberrealistic-pony-v9")).toBe("permissive");
    expect(level("recraft-ai/recraft-v4.1/text-to-image")).toBe("permissive");
    // No flag: the upstream filters.
    expect(level("hidream")).toBe("filtered");
    expect(level("video:kling-v26-pro")).toBe("filtered");
  });

  it("video models get the video: prefix, start/end frames and per-second prices", () => {
    const wan = find("video:wan-25");
    expect(wan.tasks).toEqual(["t2v", "i2v"]);
    expect(wan.media.images).toEqual([{ field: "imageDataUrl", max: 1, roles: ["first"] }]);
    expect(wan.media.audio).toEqual([{ field: "audioDataUrl", max: 1 }]);
    expect(wan.controls.find((c) => c.kind === "duration")).toMatchObject({
      field: "duration",
      options: [5, 10],
    });
    // POST /api/estimate-video-cost on 2026-12-05: 0.3 for 5 s at 480p.
    expect(estimateCost(wan, { duration: 5, resolution: "480p" })).toMatchObject({
      unit: "second",
      units: 5,
      totalUsd: 0.3,
      floor: false,
    });
    const last = find("video:minimax/h3-lite").media.images?.find((s) => s.roles?.[0] === "last");
    expect(last?.field).toBe("lastImageDataUrl");
  });

  it("maps per-duration, with/without audio and minimum prices", () => {
    const kling = find("video:kling-v26-pro");
    expect(estimateCost(kling, { duration: 10 })).toMatchObject({
      unit: "request",
      totalUsd: 0.7,
      floor: true, // audio_multiplier
    });
    const pix = find("video:pixverse-v6");
    expect(
      estimateCost(pix, { duration: 4, resolution: "540p", generateAudio: false })?.totalUsd,
    ).toBe(0.14);
    // The quote: 0.025 for 1 s at 360p without audio, 0.18 for 4 s at 540p with audio.
    expect(
      estimateCost(pix, { duration: 1, resolution: "360p", generateAudio: false })?.totalUsd,
    ).toBe(0.025);
    expect(
      estimateCost(pix, { duration: 4, resolution: "540p", generateAudio: true })?.totalUsd,
    ).toBe(0.18);
    expect(estimateCost(find("video:minimax/h3-lite"), {})).toMatchObject({
      totalUsd: 0.17,
      floor: true,
    });
    const upscaler = find("video:topaz/video/upscale");
    expect(upscaler.tasks).toEqual(["upscale"]);
    expect(upscaler.media.videos?.[0]?.field).toBe("videoDataUrl");
  });

  it("builds the inputs of the ignored real NanoGPT runs (src-tauri/src/e2e.rs)", () => {
    const edit = find(e2eEdit.model);
    expect(
      buildInput(
        edit,
        req({
          prompt: e2eEdit.input.prompt,
          values: { ...defaultValues(edit), size: e2eEdit.input.size },
          images: [{ assetId: "START_ASSET", role: "reference" }],
        }),
      ),
    ).toEqual(e2eEdit.input);
    const t2i = find(e2eT2i.model);
    expect(
      buildInput(
        t2i,
        req({ prompt: e2eT2i.input.prompt, values: { ...defaultValues(t2i), size: "square" } }),
      ),
    ).toEqual(e2eT2i.input);
    const i2v = find(e2eI2v.model);
    // P-Video lists only image input but rejects a job without prompt (real run 2026-12-05).
    expect(i2v.promptField).toBe("prompt");
    expect(i2v.required).toEqual(["prompt"]);
    expect(
      buildInput(
        i2v,
        req({
          prompt: e2eI2v.input.prompt,
          values: { ...defaultValues(i2v), duration: 1, resolution: "720p" },
          images: [{ assetId: "START_ASSET", role: "first" }],
        }),
      ),
    ).toEqual(e2eI2v.input);
  });

  it("offers multi-reference edit models to Character Studio", () => {
    const picks = characterModels(models).map((c) => [c.model.model, c.suitable]);
    expect(picks).toContainEqual(["minimax-h3/image-edit", true]);
    expect(picks).toContainEqual(["qwen-image-2.1/edit", true]);
    expect(picks.every(([id]) => !String(id).startsWith("video:"))).toBe(true);
  });
});
