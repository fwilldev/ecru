import { describe, expect, it } from "vitest";
import checkpoint from "../../providers/comfyui-local/workflows/checkpoint-t2i.json";
import i2i from "../../providers/comfyui-local/workflows/checkpoint-i2i.json";
import flux from "../../providers/comfyui-local/workflows/flux-dev-t2i.json";
import wan from "../../providers/comfyui-local/workflows/wan22-5b-i2v.json";
import { candidates, manifestOf, suggest } from "./workflow-import";
import { renderWorkflow, type Graph, type Workflow } from "./workflow";

describe("workflow import", () => {
  it("lists scalar inputs as candidates, never links", () => {
    const list = candidates(checkpoint as Graph);
    expect(list.find((c) => c.target === "6.inputs.text")).toMatchObject({
      classType: "CLIPTextEncode",
      input: "text",
    });
    expect(list.some((c) => c.input === "model" || c.input === "clip")).toBe(false);
  });

  it("suggests prompt, negative and sampler fields through the sampler's wiring", () => {
    const s = suggest(checkpoint as Graph);
    expect(s.mapping).toEqual({
      prompt: "6.inputs.text",
      negative_prompt: "7.inputs.text",
      seed: "3.inputs.seed",
      steps: "3.inputs.steps",
      cfg: "3.inputs.cfg",
      denoise: "3.inputs.denoise",
      sampler_name: "3.inputs.sampler_name",
      scheduler: "3.inputs.scheduler",
      width: "5.inputs.width",
      height: "5.inputs.height",
      model: "4.inputs.ckpt_name",
    });
    expect(s.lora).toEqual({ model: ["4", 0], clip: ["4", 1] });
    expect(s).toMatchObject({ modality: "image", hasOutput: true });
  });

  it("follows FluxGuidance, skips a zeroed negative, finds LoadImage and video outputs", () => {
    const f = suggest(flux as Graph);
    expect(f.mapping.prompt).toBe("49.inputs.text");
    expect(f.mapping.negative_prompt).toBeUndefined();
    expect(f.mapping.model).toBe("46.inputs.unet_name");
    expect(f.lora).toEqual({ model: ["46", 0] });
    const w = suggest(wan as Graph);
    expect(w).toMatchObject({ modality: "video", lora: { model: ["37", 0] } });
    expect(w.mapping).toMatchObject({ image: "56.inputs.image", length: "55.inputs.length" });
    expect(suggest(i2i as Graph).mapping.image).toBe("10.inputs.image");
  });

  it("round-trips: mapping → manifest → rendered graph carries the Composer's values", () => {
    const s = suggest(i2i as Graph);
    const manifest = manifestOf({ name: " My img2img ", family: "sd1.5", ...s });
    expect(manifest).toMatchObject({
      name: "My img2img",
      tasks: ["edit"],
      family: "sd1.5",
      media: { image: { to: "10.inputs.image", role: "reference" } },
      lora: { model: ["4", 0], clip: ["4", 1], max: 4 },
    });
    const inputs = manifest.inputs as Workflow["inputs"];
    expect(Object.keys(inputs)).toContain("ckpt_name");
    const wf: Workflow = {
      graph: i2i as Graph,
      inputs,
      media: manifest.media as Workflow["media"],
      lora: { model: ["4", 0], clip: ["4", 1], max: 4, families: ["sd1.5"] },
      missingNodes: [],
      missingModels: [],
      loraFiles: [],
    };
    const g = renderWorkflow(wf, {
      prompt: "a fox",
      seed: 5,
      width: 640,
      image: "{{asset:x}}",
      loras: [{ path: "{{lora:l}}", strength: 1 }],
    });
    expect(g["6"]?.inputs.text).toBe("a fox");
    expect(g["10"]?.inputs.image).toBe("{{asset:x}}");
    expect(g["3"]?.inputs.model).toEqual(["12", 0]);
    const video = manifestOf({ name: "v", ...suggest(wan as Graph) });
    expect(video).toMatchObject({ tasks: ["i2v"], media: { start_image: { role: "first" } } });
  });
});
