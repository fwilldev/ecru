import { describe, expect, it } from "vitest";
import snapshot from "../../providers/comfyui-local/fixtures/snapshots/entries.json";
import type { Lora } from "../core";
import { loraProblem } from "../loras/loras";
import { buildInput, defaultValues, type ComposeRequest } from "./input";
import { estimateCost } from "./price";
import { jobInput, maskSpec } from "../features/editor/ai/actions";
import { modelsFor } from "../features/editor/ai/guide";
import { toCatalogModels, type CatalogEntry, type Override } from "./schema";
import type { CatalogModel } from "./types";
import {
  chainLoras,
  composeHires,
  readWorkflow,
  renderWorkflow,
  workflowFormat,
  type Graph,
  type Workflow,
} from "./workflow";

const models = toCatalogModels(
  "comfyui-local",
  snapshot.entries as unknown as CatalogEntry[],
  [],
  "permissive",
);
const model = (id: string): CatalogModel & { workflow: Workflow } => {
  const m = models.find((x) => x.model === id);
  if (!m?.workflow) throw new Error(`${id} missing`);
  return m as CatalogModel & { workflow: Workflow };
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
const fixed = () => 0.5;

describe("ComfyUI templates in the catalog", () => {
  it("become models with common controls, Advanced choices, a LoRA section and a 0 USD price", () => {
    const sd = model("sd15-t2i");
    expect(sd.controls.map((c) => c.kind)).toEqual(["negative", "aspect_ratio", "seed"]);
    expect(sd.extra.ckpt_name?.enum).toContain("v1-5-pruned-emaonly-fp16.safetensors");
    expect(sd.lora).toMatchObject({ source: ["server_file"], baseFamilies: ["sd1.5"], max: 4 });
    expect(sd.content).toBe("permissive");
    expect(estimateCost(sd, buildInput(sd, req({ prompt: "x" })), 2)?.totalUsd).toBe(0);
    const wan = model("wan22-5b-i2v");
    expect(wan.modality).toBe("video");
    expect(wan.controls.find((c) => c.kind === "duration")).toMatchObject({ min: 1, max: 5 });
    expect(wan.media.images?.[0]).toMatchObject({ field: "start_image", roles: ["first"] });
    expect(wan.lora?.baseFamilies).toEqual(["wan2.2-5b"]);
    expect(models.map((m) => m.model).sort()).toEqual([
      "birefnet-remove-background",
      "checkpoint-i2i",
      "checkpoint-inpaint",
      "chroma-t2i",
      "flux-dev-hires",
      "flux-dev-t2i",
      "flux1-fill-dev-inpaint",
      "flux2-klein-inpaint",
      "krea2-hires",
      "krea2-t2i",
      "qwen-image-edit",
      "qwen-image-edit-inpaint",
      "qwen-image-hires",
      "qwen-image-t2i",
      "sam3-select",
      "sd15-t2i",
      "sdxl-hires",
      "sdxl-inpaint",
      "sdxl-outpaint",
      "sdxl-t2i",
      "seedvr2-upscale",
      "wan22-14b-i2v",
      "wan22-5b-i2v",
      "wan22-5b-t2v",
      "z-image-turbo-hires",
      "z-image-turbo-t2i",
    ]);
  });

  it("name the model files the server lacks, with size, folder and download page", () => {
    const wan = model("wan22-14b-i2v").workflow;
    const missing = (wan.downloads ?? []).filter((d) => d.missing);
    expect(missing.map((d) => [d.file, d.folder])).toEqual([
      ["wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors", "diffusion_models"],
      ["wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", "diffusion_models"],
    ]);
    expect(missing[0]?.url).toMatch(/^https:\/\/huggingface\.co\/Comfy-Org\/Wan-2\.2\/blob\//);
    expect(missing[0]?.bytes).toBe(14294742832);
    expect(model("sd15-t2i").workflow.downloads?.every((d) => !d.missing)).toBe(true);
  });
});

describe("New templates (Phase 8b)", () => {
  it("Wan 2.2 14B: both experts share steps, cfg and sampler; the switch step splits them", () => {
    const wan = model("wan22-14b-i2v");
    expect(wan.media.images?.[0]).toMatchObject({ field: "start_image", roles: ["first"] });
    expect(wan.lora).toBeUndefined();
    const g = buildInput(
      wan,
      req({
        prompt: "the boat drifts",
        values: { ...defaultValues(wan), steps: 24, switch_step: 12, duration: 5 },
        images: [{ assetId: "frame1", role: "first" }],
      }),
      // seed from the default random source is fine here
    ) as Graph;
    expect(g["57"]?.inputs).toMatchObject({ steps: 24, end_at_step: 12, start_at_step: 0 });
    expect(g["58"]?.inputs).toMatchObject({ steps: 24, start_at_step: 12, end_at_step: 10000 });
    expect(g["63"]?.inputs.length).toBe(81);
    expect(g["62"]?.inputs.image).toBe("{{asset:frame1}}");
    expect(typeof g["57"]?.inputs.noise_seed).toBe("number");
  });

  it("Qwen-Image: model-only LoRAs, Qwen sizes; Edit puts the prompt into the edit encoder", () => {
    const q = model("qwen-image-t2i");
    expect(q.lora).toMatchObject({ baseFamilies: ["qwen-image"] });
    const g = buildInput(q, req({ prompt: "a sign", values: { aspect_ratio: "16:9" } })) as Graph;
    expect([g["58"]?.inputs.width, g["58"]?.inputs.height]).toEqual([1664, 928]);
    const e = model("qwen-image-edit");
    expect(e.tasks).toEqual(["edit"]);
    const ge = buildInput(
      e,
      req({ prompt: "make it night", images: [{ assetId: "pic", role: "reference" }] }),
    ) as Graph;
    expect(ge["76"]?.inputs.prompt).toBe("make it night");
    expect(ge["78"]?.inputs.image).toBe("{{asset:pic}}");
  });

  it("Inpaint: picture and painted mask go into LoadImage and LoadImageMask", () => {
    const inp = model("checkpoint-inpaint");
    expect(inp.media.mask).toEqual({ field: "mask", required: true });
    expect(inp.media.images?.map((i) => i.field)).toEqual(["image"]);
    const g = buildInput(
      inp,
      req({
        prompt: "a red door",
        images: [{ assetId: "pic", role: "reference" }],
        mask: "mask1",
      }),
    ) as Graph;
    expect(g["10"]?.inputs.image).toBe("{{asset:pic}}");
    expect(g["11"]?.inputs).toMatchObject({ image: "{{asset:mask1}}", channel: "red" });
    expect(g["12"]?.inputs.noise_mask).toBe(true);
  });
});

describe("renderWorkflow", () => {
  it("maps controls onto node inputs: prompt, negative, ratio → width/height, seed, choices", () => {
    const sd = model("sd15-t2i");
    const g = buildInput(
      sd,
      req({
        prompt: "a paper boat",
        values: {
          ...defaultValues(sd),
          negative_prompt: "blurry",
          aspect_ratio: "16:9",
          seed: 7,
          steps: 12,
          ckpt_name: "sd_xl_base_1.0.safetensors",
        },
      }),
    ) as Graph;
    expect(g["6"]?.inputs.text).toBe("a paper boat");
    expect(g["7"]?.inputs.text).toBe("blurry");
    expect([g["5"]?.inputs.width, g["5"]?.inputs.height]).toEqual([768, 432]);
    expect(g["3"]?.inputs.seed).toBe(7);
    expect(g["3"]?.inputs.steps).toBe(12);
    expect(g["4"]?.inputs.ckpt_name).toBe("sd_xl_base_1.0.safetensors");
    // Untouched inputs keep the template (sampler) and links stay links.
    expect(g["3"]?.inputs.sampler_name).toBe("euler");
    expect(g["3"]?.inputs.model).toEqual(["4", 0]);
  });

  it("gives every job a seed and scales seconds to frames", () => {
    const wan = model("wan22-5b-t2v");
    const flat = { prompt: "p", duration: 2 };
    const g = renderWorkflow(wan.workflow, flat, fixed);
    expect(g["3"]?.inputs.seed).toBe(2 ** 31);
    expect(g["55"]?.inputs.length).toBe(49);
    const other = renderWorkflow(wan.workflow, flat, () => 0.25);
    expect(other["3"]?.inputs.seed).not.toBe(g["3"]?.inputs.seed);
  });

  it("puts {{asset:…}} into the LoadImage node of the media slot", () => {
    const wan = model("wan22-5b-i2v");
    const g = buildInput(
      wan,
      req({ prompt: "p", images: [{ assetId: "a1", role: "first" }] }),
    ) as Graph;
    expect(g["56"]).toMatchObject({ class_type: "LoadImage", inputs: { image: "{{asset:a1}}" } });
    const i2i = model("checkpoint-i2i");
    const g2 = buildInput(
      i2i,
      req({ prompt: "p", images: [{ assetId: "b2", role: "reference" }] }),
    ) as Graph;
    expect(g2["10"]?.inputs.image).toBe("{{asset:b2}}");
  });

  it("reads the flat fields back for the Inspector and Remix", () => {
    const sd = model("sd15-t2i");
    const g = renderWorkflow(sd.workflow, {
      prompt: "boat",
      negative_prompt: "fog",
      aspect_ratio: "3:4",
      seed: 3,
      ckpt_name: "v1-5-pruned-emaonly-fp16.safetensors",
    });
    expect(readWorkflow(sd.workflow, g)).toMatchObject({
      prompt: "boat",
      negative_prompt: "fog",
      aspect_ratio: "3:4",
      seed: 3,
      ckpt_name: "v1-5-pruned-emaonly-fp16.safetensors",
    });
    const wan = model("wan22-5b-i2v");
    const v = renderWorkflow(wan.workflow, { duration: 4, start_image: "x.png" });
    expect(readWorkflow(wan.workflow, v)).toMatchObject({ duration: 4, start_image: "x.png" });
  });
});

describe("LoRA loader chain", () => {
  const sd = model("sd15-t2i");
  const lora = sd.workflow.lora ?? { model: ["4", 0] as [string, number], max: 4, families: [] };
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ path: `l${i}.safetensors`, strength: 0.5 + i / 10 }));

  it("0 LoRAs: the graph is unchanged", () => {
    expect(chainLoras(sd.workflow.graph, lora, [])).toEqual(sd.workflow.graph);
  });

  it("1 LoRA: model and clip go through one LoraLoader, every user is rewired", () => {
    const g = chainLoras(sd.workflow.graph, lora, items(1));
    expect(g["10"]).toEqual({
      class_type: "LoraLoader",
      inputs: {
        model: ["4", 0],
        clip: ["4", 1],
        lora_name: "l0.safetensors",
        strength_model: 0.5,
        strength_clip: 0.5,
      },
    });
    expect(g["3"]?.inputs.model).toEqual(["10", 0]);
    expect(g["6"]?.inputs.clip).toEqual(["10", 1]);
    expect(g["7"]?.inputs.clip).toEqual(["10", 1]);
    // The VAE output of the checkpoint is not a LoRA concern.
    expect(g["8"]?.inputs.vae).toEqual(["4", 2]);
  });

  it("3 LoRAs: a chain in order, consumers on the last loader", () => {
    const g = chainLoras(sd.workflow.graph, lora, items(3));
    expect(g["11"]?.inputs).toMatchObject({ model: ["10", 0], clip: ["10", 1] });
    expect(g["12"]?.inputs).toMatchObject({
      model: ["11", 0],
      clip: ["11", 1],
      lora_name: "l2.safetensors",
      strength_model: 0.7,
    });
    expect(g["3"]?.inputs.model).toEqual(["12", 0]);
    expect(g["6"]?.inputs.clip).toEqual(["12", 1]);
    expect(Object.values(g).filter((n) => n.class_type === "LoraLoader")).toHaveLength(3);
  });

  it("model-only templates (Wan, Z-Image) use LoraLoaderModelOnly before the sampling patch", () => {
    const wan = model("wan22-5b-t2v");
    const wanLora = wan.workflow.lora;
    if (!wanLora) throw new Error("wan has no LoRA point");
    const g = chainLoras(wan.workflow.graph, wanLora, items(2));
    const ids = Object.keys(g).filter((k) => g[k]?.class_type === "LoraLoaderModelOnly");
    expect(ids).toHaveLength(2);
    expect(g["48"]?.inputs.model).toEqual([ids[1], 0]);
    expect(g[ids[0] ?? ""]?.inputs).toEqual({
      model: ["37", 0],
      lora_name: "l0.safetensors",
      strength_model: 0.5,
    });
  });

  it("the Composer's LoRAs reach the graph as {{lora:id}} placeholders with their strength", () => {
    const g = buildInput(
      sd,
      req({ prompt: "p", loras: [{ ref: "{{lora:abc}}", scale: 0.8 }] }),
    ) as Graph;
    const loader = Object.values(g).find((n) => n.class_type === "LoraLoader");
    expect(loader?.inputs).toMatchObject({ lora_name: "{{lora:abc}}", strength_model: 0.8 });
    expect("loras" in g).toBe(false);
  });

  it("LoRAs fit when the server lists the file or a LoRA folder is set", () => {
    const base: Lora = {
      id: "l1",
      name: "Mock face",
      baseFamily: "sd1.5",
      sourceKind: "localFile",
      url: null,
      fileName: "Mock-Face.safetensors",
      filePath: "/data/loras/l1.safetensors",
      fileSize: 1,
      routerAssetId: null,
      provider: null,
      providerRef: null,
      triggerWords: [],
      defaultScale: 1,
      previewAssetId: null,
      notes: "",
      characterId: null,
      createdAt: "",
      updatedAt: "",
    };
    expect(loraProblem(base, sd)).toBeNull();
    const other = { ...base, fileName: "other.safetensors" };
    expect(loraProblem(other, sd)).toBe("server");
    const copy = { ...sd, workflow: { ...sd.workflow, loraCopy: true } };
    expect(loraProblem(other, copy)).toBeNull();
    expect(loraProblem({ ...other, sourceKind: "url", filePath: null }, copy)).toBe("server");
    expect(
      loraProblem({ ...base, sourceKind: "providerRef", provider: "comfyui-local" }, sd),
    ).toBeNull();
    expect(loraProblem({ ...base, baseFamily: "flux.1" }, sd)).toBe("family");
  });
});

describe("workflowFormat", () => {
  it("tells API format from the editor format", () => {
    expect(workflowFormat({ "3": { class_type: "KSampler", inputs: {} } })).toBe("api");
    expect(workflowFormat({ nodes: [], links: [], version: 0.4 })).toBe("ui");
    expect(workflowFormat([])).toBe("invalid");
    expect(workflowFormat({ "3": { inputs: {} } })).toBe("invalid");
  });
});

describe("e2e inputs", () => {
  it("are what the Composer builds; the Rust e2e sends them through the real router", async () => {
    const sd = model("sd15-t2i");
    const t2i = buildInput(
      sd,
      req({
        prompt: "a paper boat",
        values: { ...defaultValues(sd), seed: 42, steps: 4 },
        loras: [
          { ref: "{{lora:E2E_LORA_A}}", scale: 0.7 },
          { ref: "{{lora:E2E_LORA_B}}", scale: 1 },
        ],
      }),
    );
    const i2i = model("checkpoint-i2i");
    const img = buildInput(
      i2i,
      req({
        prompt: "the same boat at night",
        values: { seed: 43 },
        images: [{ assetId: "E2E_ASSET", role: "reference" }],
      }),
    );
    const wan = model("wan22-5b-t2v");
    const t2v = buildInput(
      wan,
      req({ prompt: "waves", values: { ...defaultValues(wan), seed: 44, duration: 1 } }),
    );
    await expect(JSON.stringify({ t2i, i2i: img, t2v }, null, 2) + "\n").toMatchFileSnapshot(
      "../../providers/comfyui-local/fixtures/raw/e2e-inputs.json",
    );
  });
});

describe("Composer slots for a mask model", () => {
  it("add a mask slot after the picture; pickers never drop images into it", async () => {
    const { slotsOf, takesImage } = await import("../data/store");
    const slots = slotsOf(model("checkpoint-inpaint"), "edit");
    expect(slots).toEqual([
      { role: "reference", field: "image" },
      { role: "mask", field: "mask" },
    ]);
    expect(slots.filter(takesImage)).toHaveLength(1);
    expect(slotsOf(model("checkpoint-i2i"), "edit").some((s) => s.role === "mask")).toBe(false);
  });
});

describe("hires templates", () => {
  it("default to the family's denoise and steps and take the upscale model from the server", () => {
    const krea = model("krea2-hires");
    expect(krea.tasks).toEqual(["hires"]);
    expect(krea.extra.denoise).toMatchObject({ default: 0.12, minimum: 0.05, maximum: 0.6 });
    expect(krea.extra.steps?.default).toBe(8);
    expect(krea.extra.upscale_model?.enum).toContain("4xNomos2_hq_dat2.safetensors");
    expect(model("sdxl-hires").extra.denoise?.default).toBe(0.3);
    const fast = (krea.workflow.downloads ?? []).find((d) => d.folder === "upscale_models");
    expect(fast?.note).toContain("CC-BY-4.0");
    expect(model("seedvr2-upscale").tasks).toEqual(["upscale"]);
  });

  it("run after a t2i template in one graph, sharing loaders and LoRAs", () => {
    const t2i = model("krea2-t2i");
    const hires = model("krea2-hires");
    const loras = [{ ref: "{{lora:l1}}", scale: 0.8 }];
    const a = buildInput(
      t2i,
      req({ prompt: "fox", values: { aspect_ratio: "3:4" }, loras }),
    ) as Graph;
    const b = buildInput(
      hires,
      req({
        prompt: "fox",
        values: { height: 2304, width: 1728 },
        images: [{ assetId: "x", role: "reference", field: "image" }],
        loras,
      }),
    ) as Graph;
    const g = composeHires(a, b, "10");
    const count = (c: string) => Object.values(g).filter((n) => n.class_type === c).length;
    expect(count("UNETLoader")).toBe(1);
    expect(count("CLIPLoader")).toBe(1);
    expect(count("LoraLoaderModelOnly")).toBe(1);
    expect(count("KSampler")).toBe(2);
    expect(count("SaveImage")).toBe(1);
    expect(count("LoadImage")).toBe(0);
    const up = Object.values(g).find((n) => n.class_type === "ImageUpscaleWithModel");
    expect(up?.inputs.image).toEqual(["8", 0]);
    const refine = Object.entries(g).find(
      ([k, n]) => n.class_type === "KSampler" && k !== "3",
    )?.[1];
    expect(refine?.inputs.denoise).toBe(0.12);
    expect(refine?.inputs.model).toEqual(g["3"]?.inputs.model);
  });
});

describe("editor templates (Editor Pro P7)", () => {
  const withOverrides = toCatalogModels(
    "comfyui-local",
    snapshot.entries as unknown as CatalogEntry[],
    snapshot.overrides as unknown as Override[],
    "permissive",
  );
  const get = (id: string) => withOverrides.find((m) => m.model === id) as CatalogModel;
  it("serve Fill / Remove (mask), Expand, Remove background and Select by text", () => {
    for (const id of [
      "sdxl-inpaint",
      "qwen-image-edit-inpaint",
      "flux2-klein-inpaint",
      "flux1-fill-dev-inpaint",
    ]) {
      expect(get(id).tasks).toEqual(["edit"]);
      expect(get(id).media.mask).toMatchObject({ field: "mask", required: true });
      expect(maskSpec(get(id))).toEqual({ polarity: "white_edits", format: "bw" });
    }
    expect(get("sdxl-outpaint").tasks).toEqual(["outpaint"]);
    expect(get("birefnet-remove-background").tasks).toEqual(["bg_remove"]);
    expect(get("sam3-select").tasks).toEqual(["segment"]);
    const ids = (a: Parameters<typeof modelsFor>[0]) =>
      modelsFor(a, withOverrides).map((m) => m.model);
    expect(ids("expand")).toContain("sdxl-outpaint");
    expect(ids("bg_remove")).toEqual(["birefnet-remove-background"]);
    expect(ids("select_subject")).toEqual(["birefnet-remove-background"]);
    expect(ids("select_text")).toEqual(["sam3-select"]);
    expect(ids("fill")).toContain("flux2-klein-inpaint");
  });

  it("Expand sends pixels per side into ImagePadForOutpaint", () => {
    const m = get("sdxl-outpaint");
    const input = jobInput({
      action: "expand",
      model: m,
      prompt: "",
      image: "asset:1",
      size: [512, 512],
      sides: { left: 128, right: 0, top: 64, bottom: 0 },
    });
    // Workflow models get the rendered graph as their job input.
    const g = input as unknown as Graph;
    expect(g["30"]?.inputs).toMatchObject({ left: 128, top: 64, right: 0, bottom: 0 });
    expect(g["10"]?.inputs.image).toBe("{{asset:asset:1}}");
  });
});
