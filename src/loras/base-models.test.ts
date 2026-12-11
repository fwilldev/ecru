import { describe, expect, it } from "vitest";
import type { CatalogModel } from "../catalog/types";
import type { BaseModel, EnginesInfo, TrainerInfo, TrainerSpec } from "../core";
import {
  advancedFields,
  baseRows,
  captionStyleFor,
  presetSteps,
  runsAt,
  trainOptions,
} from "./base-models";

const spec = (id: string, extra: Partial<TrainerSpec> = {}): TrainerSpec => ({
  id,
  name: id,
  base_family: "sdxl",
  min_images: 4,
  steps: { default: 2000, min: 250, max: 8000 },
  ...extra,
});
const info = (provider: string, s: TrainerSpec, local = false): TrainerInfo => ({
  provider,
  providerName: provider,
  keySet: true,
  local,
  spec: s,
});
const base = (id: string, arch: string, civitaiBase: string | null = null): BaseModel => ({
  id,
  name: id,
  source: { kind: "hf_repo", repo: `x/${id}` },
  arch,
  baseFamily: arch,
  gated: false,
  suggested: true,
  civitaiBase,
});

const ENGINES: EnginesInfo = {
  engines: [
    {
      id: "ai-toolkit",
      name: "ai-toolkit",
      docs: "",
      pod: true,
      local: true,
      architectures: [
        { key: "sdxl", arch: "sdxl", vramGb: 12, sources: ["hf_repo", "file"] },
        { key: "flux", arch: "flux.1", vramGb: 24, sources: ["hf_repo"] },
      ],
    },
  ],
  architectures: [
    { id: "sdxl", name: "SDXL", baseFamily: "sdxl", captionStyle: "natural", resolution: 1024 },
    {
      id: "flux.1",
      name: "FLUX.1",
      baseFamily: "flux.1",
      captionStyle: "natural",
      resolution: 1024,
    },
    {
      id: "lumina2",
      name: "Lumina",
      baseFamily: "lumina2",
      captionStyle: "natural",
      resolution: 1024,
    },
  ],
  baseModels: [
    {
      name: "SDXL 1.0",
      group: "image",
      arch: "sdxl",
      variant: null,
      starter: "sdxl",
      captionStyle: null,
      note: null,
    },
    {
      name: "Pony",
      group: "image",
      arch: "sdxl",
      variant: null,
      starter: "pony",
      captionStyle: "tags",
      note: null,
    },
    {
      name: "Lumina",
      group: "image",
      arch: "lumina2",
      variant: null,
      starter: null,
      captionStyle: null,
      note: null,
    },
    {
      name: "Pony V7",
      group: "image",
      arch: null,
      variant: null,
      starter: null,
      captionStyle: null,
      note: "AuraFlow",
    },
    {
      name: "Wan Video 2.2 T2V-A14B",
      group: "video",
      arch: "wan2.2",
      variant: null,
      starter: "wan",
      captionStyle: null,
      note: null,
    },
  ],
  errors: [],
};

const TRAINERS: TrainerInfo[] = [
  info(
    "fal",
    spec("fal-ai/flux-lora", {
      base_family: "flux.1",
      bases: ["flux1-dev"],
      submit: { body: { steps: "{{steps}}" } },
    }),
  ),
  info(
    "fal",
    spec("fal-ai/krea-2-trainer", {
      base_family: "krea-2",
      bases: ["krea2"],
      submit: {
        body: { steps: "{{steps}}", learning_rate: "{{lr}}", resolution: "{{resolution}}" },
      },
    }),
  ),
  info(
    "runpod",
    spec("ai-toolkit:sdxl", { engine: "ai-toolkit", arch: "sdxl", sources: ["hf_repo", "file"] }),
  ),
  info(
    "runpod",
    spec("ai-toolkit:flux", { engine: "ai-toolkit", arch: "flux.1", base_family: "flux.1" }),
  ),
  info(
    "local-ai-toolkit",
    spec("ai-toolkit:sdxl", { engine: "ai-toolkit", arch: "sdxl", sources: ["hf_repo", "file"] }),
    true,
  ),
];

describe("base model list", () => {
  it("keeps Civitai's names, image before video, and says what is not trainable", () => {
    const bases = [
      base("sdxl", "sdxl", "SDXL 1.0"),
      base("pony", "sdxl", "Pony"),
      base("wan", "wan2.2"),
    ];
    const rows = baseRows(ENGINES, bases, TRAINERS);
    expect(rows.image.map((r) => [r.entry.name, r.trainable, r.base?.id ?? null])).toEqual([
      ["SDXL 1.0", true, "sdxl"],
      ["Pony", true, "pony"],
      ["Lumina", false, null],
      ["Pony V7", false, null],
    ]);
    expect(rows.video.map((r) => r.entry.name)).toEqual(["Wan Video 2.2 T2V-A14B"]);
    expect(rows.video[0]?.trainable).toBe(false);
  });

  it("captions Pony with tags, SDXL base with sentences", () => {
    expect(captionStyleFor(base("pony", "sdxl", "Pony"), ENGINES)).toBe("tags");
    expect(captionStyleFor(base("sdxl", "sdxl", "SDXL 1.0"), ENGINES)).toBe("natural");
    expect(captionStyleFor(base("mine", "sdxl"), ENGINES)).toBe("natural");
  });

  it("lists where a family runs: provider endpoints and ComfyUI templates", () => {
    const m = (provider: string, name: string, families: string[], workflow = false) =>
      ({
        provider,
        name,
        lora: { baseFamilies: families },
        workflow: workflow ? {} : undefined,
      }) as unknown as CatalogModel;
    const got = runsAt(
      "flux.1",
      [
        m("fal", "FLUX.1 LoRA", ["flux.1"]),
        m("spicyapi", "FLUX.1 dev LoRA", ["flux.1"]),
        m("fal", "FLUX.1 LoRA i2i", ["flux.1"]),
        m("comfyui-local", "FLUX.1 · Text to image", ["flux.1"], true),
        m("fal", "Z-Image", ["z-image"]),
      ],
      (id) => id.toUpperCase(),
    );
    expect(got).toEqual({ providers: ["FAL", "SPICYAPI"], templates: ["FLUX.1 · Text to image"] });
  });
});

describe("ways to train", () => {
  it("offer a provider trainer only for its exact base, engines for the architecture", () => {
    const flux = base("flux1-dev", "flux.1");
    expect(trainOptions(TRAINERS, flux).map((o) => [o.kind, o.trainer.spec.id])).toEqual([
      ["hosted", "fal-ai/flux-lora"],
      ["pod", "ai-toolkit:flux"],
    ]);
    const krea1 = base("flux1-krea-dev", "flux.1");
    expect(trainOptions(TRAINERS, krea1).map((o) => o.kind)).toEqual(["pod"]);
    const pony = base("pony", "sdxl");
    expect(trainOptions(TRAINERS, pony).map((o) => [o.kind, o.trainer.provider])).toEqual([
      ["pod", "runpod"],
      ["local", "local-ai-toolkit"],
    ]);
    expect(trainOptions(TRAINERS, undefined)).toEqual([]);
  });

  it("map presets to steps inside the trainer's range", () => {
    const s = spec("x", { steps: { default: 1500, min: 250, max: 2000 } });
    expect(presetSteps(s, "fast")).toBe(900);
    expect(presetSteps(s, "standard")).toBe(1500);
    expect(presetSteps(s, "thorough")).toBe(2000);
    expect(presetSteps(spec("y", { steps: { default: 100, min: 50 } }), "fast")).toBe(50);
    expect(presetSteps(spec("z", { steps: undefined }), "fast")).toBeNull();
  });

  it("show only the Advanced fields a trainer takes", () => {
    expect(advancedFields((TRAINERS[2] as TrainerInfo).spec)).toEqual([
      "steps",
      "rank",
      "lr",
      "resolution",
    ]);
    expect(advancedFields((TRAINERS[0] as TrainerInfo).spec)).toEqual(["steps"]);
    expect(advancedFields((TRAINERS[1] as TrainerInfo).spec)).toEqual([
      "steps",
      "lr",
      "resolution",
    ]);
  });
});
