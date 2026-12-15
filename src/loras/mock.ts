/**
 * Browser preview of LoRA training (no core): a sample character, trainers, runs with samples, the
 * base-model list and GPU offers, shaped like the core's answers. Data mirrors engines/*.yaml and
 * providers/{fal,runpod}/training.yaml by hand; the app never loads this file.
 */
import type {
  BaseEntry,
  BaseModel,
  CaptionStyle,
  EnginesInfo,
  GpuOffer,
  PodOffers,
  TrainerInfo,
  TrainerSpec,
  Training,
  TrainingFiles,
} from "../core";
import { mediaOf } from "../data/assets";
import { actions, getState } from "../data/store";

type Row = [string, "image" | "video", string | null, string | null, CaptionStyle?, string?];
const ENTRIES: Row[] = [
  ["Flux.1 D", "image", "flux.1", "flux1-dev"],
  ["SDXL 1.0", "image", "sdxl", "sdxl-base"],
  ["Pony", "image", "sdxl", "pony-v6", "tags"],
  ["Illustrious", "image", "sdxl", "illustrious-v0", "tags"],
  ["ZImageTurbo", "image", "z-image", "zimage-turbo"],
  ["Qwen", "image", "qwen-image", "qwen-image-2512"],
  ["Krea 2", "image", "krea-2", "krea2-raw-file"],
  ["Flux.2 Klein 4B", "image", "flux.2-klein-4b", "flux2-klein-4b"],
  ["Chroma", "image", "chroma", "chroma1-base"],
  ["NoobAI", "image", "sdxl", "noobai-xl", "tags"],
  ["SD 1.5", "image", "sd1.5", "sd15"],
  ["Lumina", "image", "lumina2", null],
  ["Pony V7", "image", null, null, undefined, "AuraFlow-based; no bundled engine trains it."],
  ["Wan Video 2.2 T2V-A14B", "video", "wan2.2", "wan22-t2v"],
  ["Wan Video 2.2 I2V-A14B", "video", "wan2.2-i2v", null],
  ["LTXV 2.3", "video", "ltx-2", "ltx2"],
];

const ARCHS: [string, string, CaptionStyle, number][] = [
  ["flux.1", "FLUX.1", "natural", 1024],
  ["sdxl", "SDXL (incl. Pony, Illustrious)", "natural", 1024],
  ["sd1.5", "Stable Diffusion 1.5", "natural", 768],
  ["z-image", "Z-Image", "natural", 1024],
  ["qwen-image", "Qwen-Image", "natural", 1024],
  ["krea-2", "Krea 2", "natural", 1024],
  ["flux.2-klein-4b", "FLUX.2 klein 4B", "natural", 1024],
  ["chroma", "Chroma", "natural", 1024],
  ["lumina2", "Lumina Image 2.0", "natural", 1024],
  ["wan2.2", "Wan 2.2 14B (text to video)", "natural", 1024],
  ["wan2.2-i2v", "Wan 2.2 14B (image to video)", "natural", 1024],
  ["ltx-2", "LTX-2", "natural", 1024],
];

const starter = (
  id: string,
  name: string,
  arch: string,
  repo: string,
  license: string,
  gated = false,
  civitaiBase: string | null = null,
): BaseModel => ({
  id,
  name,
  source: { kind: "hf_repo", repo },
  arch,
  baseFamily: arch === "wan2.2-i2v" ? "wan2.2" : arch,
  gated,
  license,
  suggested: true,
  civitaiBase,
});

const BASES: BaseModel[] = [
  starter(
    "flux1-dev",
    "FLUX.1 dev",
    "flux.1",
    "black-forest-labs/FLUX.1-dev",
    "flux-1-dev-non-commercial-license",
    true,
    "Flux.1 D",
  ),
  starter(
    "sdxl-base",
    "SDXL 1.0 base",
    "sdxl",
    "stabilityai/stable-diffusion-xl-base-1.0",
    "openrail++",
    false,
    "SDXL 1.0",
  ),
  starter(
    "pony-v6",
    "Pony Diffusion V6 XL (Hugging Face mirror)",
    "sdxl",
    "LyliaEngine/Pony_Diffusion_V6_XL",
    "cdla-permissive-2.0",
    false,
    "Pony",
  ),
  starter(
    "illustrious-v0",
    "Illustrious XL v0.1",
    "sdxl",
    "OnomaAIResearch/Illustrious-xl-early-release-v0",
    "fair-ai-public-license-1.0-sd",
    false,
    "Illustrious",
  ),
  starter(
    "zimage-turbo",
    "Z-Image Turbo",
    "z-image",
    "Tongyi-MAI/Z-Image-Turbo",
    "apache-2.0",
    false,
    "ZImageTurbo",
  ),
  starter(
    "qwen-image-2512",
    "Qwen-Image 2512",
    "qwen-image",
    "Qwen/Qwen-Image-2512",
    "apache-2.0",
    false,
    "Qwen",
  ),
  starter(
    "krea2-raw-file",
    "Krea 2 Raw (Comfy-Org file, not gated)",
    "krea-2",
    "Comfy-Org/Krea-2",
    "krea-2-community-license",
    false,
    "Krea 2",
  ),
  starter(
    "flux2-klein-4b",
    "FLUX.2 klein base 4B",
    "flux.2-klein-4b",
    "black-forest-labs/FLUX.2-klein-base-4B",
    "apache-2.0",
    false,
    "Flux.2 Klein 4B",
  ),
  starter(
    "chroma1-base",
    "Chroma1 Base",
    "chroma",
    "lodestones/Chroma1-Base",
    "apache-2.0",
    false,
    "Chroma",
  ),
  {
    ...starter(
      "noobai-xl",
      "NoobAI-XL Epsilon-pred 1.1",
      "sdxl",
      "",
      "fair-ai-public-license-1.0-sd",
      false,
      "NoobAI",
    ),
    source: {
      kind: "civitai",
      model_id: 833294,
      version_id: 1116447,
      file: "NoobAI-XL-v1.1.safetensors",
      url: "https://civitai.com/api/download/models/1116447",
    },
  },
  starter(
    "sd15",
    "Stable Diffusion 1.5",
    "sd1.5",
    "stable-diffusion-v1-5/stable-diffusion-v1-5",
    "creativeml-openrail-m",
    false,
    "SD 1.5",
  ),
  starter(
    "wan22-t2v",
    "Wan 2.2 14B T2V (diffusers)",
    "wan2.2",
    "ai-toolkit/Wan2.2-T2V-A14B-Diffusers-bf16",
    "apache-2.0",
    false,
    "Wan Video 2.2 T2V-A14B",
  ),
  starter(
    "ltx2",
    "LTX-2",
    "ltx-2",
    "Lightricks/LTX-2",
    "ltx-2-community-license-agreement",
    false,
    "LTXV 2.3",
  ),
];

const ENGINE_ARCHS: [string, string, number, number, number, ("hf_repo" | "file")[]][] = [
  // key, arch, VRAM, default steps, seconds per step, sources
  ["flux", "flux.1", 24, 1500, 3, ["hf_repo"]],
  ["sdxl", "sdxl", 12, 2000, 0.7, ["hf_repo", "file"]],
  ["sd1", "sd1.5", 8, 2000, 0.4, ["hf_repo", "file"]],
  ["zimage_turbo", "z-image", 16, 1500, 1.5, ["hf_repo"]],
  ["qwen_image", "qwen-image", 24, 1500, 5, ["hf_repo"]],
  ["krea2", "krea-2", 24, 1500, 3, ["hf_repo"]],
  ["flux2_klein_4b", "flux.2-klein-4b", 16, 1500, 1.5, ["hf_repo"]],
  ["chroma", "chroma", 24, 1500, 3, ["hf_repo"]],
  ["wan22_14b", "wan2.2", 24, 2000, 6, ["hf_repo"]],
  ["ltx2", "ltx-2", 48, 2000, 5, ["hf_repo"]],
];

const engineSpec = (
  [key, arch, vram, steps, sps, sources]: (typeof ENGINE_ARCHS)[number],
  local: boolean,
): TrainerSpec => ({
  id: `ai-toolkit:${key}`,
  name: `${ARCHS.find((a) => a[0] === arch)?.[1] ?? arch} LoRA · ai-toolkit`,
  base_family: arch,
  min_images: 4,
  steps: { default: steps, min: 250, max: 6000 },
  vram_gb: vram,
  engine: "ai-toolkit",
  engine_arch: key,
  arch,
  variant: key === "zimage_turbo" ? "turbo" : null,
  sources,
  ...(local
    ? {
        price: { usd: 0, per: "run" as const },
        local: { samples: "{{output_dir}}/{{name}}/samples" },
      }
    : {
        pod: {
          min_vram_gb: vram,
          default_gpu: vram <= 24 ? "NVIDIA GeForce RTX 4090" : "NVIDIA L40S",
          seconds_per_step: sps,
          overhead_min: 25,
          samples: "{{output_dir}}/{{name}}/samples",
        },
      }),
});

const fal = (
  id: string,
  name: string,
  family: string,
  bases: string[],
  usd: number,
  steps: number,
  body: Record<string, string>,
  duration: string,
): TrainerSpec => ({
  id,
  name,
  base_family: family,
  bases,
  min_images: 4,
  steps: { default: steps, min: 100, max: 10000 },
  price: { usd, per: "step" },
  duration,
  submit: { body },
});

function trainers(): TrainerInfo[] {
  const info = (
    provider: string,
    providerName: string,
    spec: TrainerSpec,
    more: Partial<TrainerInfo> = {},
  ) => ({
    provider,
    providerName,
    keySet: true,
    hfToken: true,
    civitaiKey: false,
    missingEnv: [],
    spec,
    ...more,
  });
  return [
    info(
      "fal",
      "fal",
      fal(
        "fal-ai/flux-lora-fast-training",
        "FLUX.1 dev LoRA (fast training)",
        "flux.1",
        ["flux1-dev"],
        0.002,
        1000,
        { steps: "{{steps}}" },
        "about 5–15 min",
      ),
    ),
    info(
      "fal",
      "fal",
      fal(
        "fal-ai/z-image-trainer",
        "Z-Image Turbo LoRA",
        "z-image",
        ["zimage-turbo"],
        0.00226,
        1000,
        { steps: "{{steps}}", learning_rate: "{{lr}}" },
        "about 5–20 min",
      ),
    ),
    info(
      "fal",
      "fal",
      fal(
        "fal-ai/krea-2-trainer",
        "Krea 2 LoRA",
        "krea-2",
        ["krea2-raw-file"],
        0.003,
        1000,
        { steps: "{{steps}}", learning_rate: "{{lr}}", resolution: "{{resolution}}" },
        "about 10–30 min",
      ),
    ),
    ...ENGINE_ARCHS.map((a) => info("runpod", "RunPod (rented GPU)", engineSpec(a, false))),
    ...ENGINE_ARCHS.filter((a) => a[2] <= 24).map((a) =>
      info("local-ai-toolkit", "ai-toolkit (local training)", engineSpec(a, true), {
        local: true,
        vramGb: 12,
      }),
    ),
  ];
}

const GPUS: GpuOffer[] = [
  ["NVIDIA RTX A5000", "RTX A5000", 24, 0.27, 0.16, 0.55, "LOW"],
  ["NVIDIA GeForce RTX 4090", "RTX 4090", 24, 0.89, 0.34, 1, "LOW"],
  ["NVIDIA GeForce RTX 5090", "RTX 5090", 32, 1.39, 0.69, 1.3, "LOW"],
  ["NVIDIA L40S", "L40S", 48, 1.09, 0.79, 1, "NONE"],
  ["NVIDIA RTX A6000", "RTX A6000", 48, 0.69, 0.33, 0.6, "MEDIUM"],
  ["NVIDIA A100 80GB PCIe", "A100 PCIe", 80, 2.09, 1.19, 1.2, "LOW"],
  ["NVIDIA H100 80GB HBM3", "H100 SXM", 80, 4.39, 2.69, 2, "HIGH"],
  ["NVIDIA RTX PRO 6000 Blackwell Server Edition", "RTX PRO 6000", 96, 2.69, 1.69, 1.6, "LOW"],
].map(([id, name, vramGb, secure, community, speed, availability]) => ({
  id: id as string,
  name: name as string,
  vramGb: vramGb as number,
  usdPerHr: { SECURE: secure as number, COMMUNITY: community as number },
  speed: speed as number,
  live: false,
  availability: availability as GpuOffer["availability"],
}));

const sampleImages = () =>
  getState()
    .assets.filter((a) => a.kind === "image")
    .map((a) => a.id);

function trainings(character: string): Training[] {
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  return [
    {
      id: "mock-run-2",
      characterId: character,
      provider: "runpod",
      trainer: "ai-toolkit:sdxl",
      name: "Mara Lind LoRA",
      triggerWord: "maralind_ecru",
      baseFamily: "sdxl",
      state: "running",
      request: {
        progress: { step: 1240, total: 2000, fraction: 0.62 },
        samplesCount: 6,
        gpuName: "RTX 4090",
      },
      estimateUsd: 0.22,
      error: null,
      loraId: null,
      createdAt: at(30),
      updatedAt: at(1),
    },
    {
      id: "mock-run-1",
      characterId: character,
      provider: "fal",
      trainer: "fal-ai/flux-lora-fast-training",
      name: "Mara Lind LoRA",
      triggerWord: "maralind_ecru",
      baseFamily: "flux.1",
      state: "succeeded",
      request: { samplesCount: 3, checkpointsDir: "/mock" },
      estimateUsd: 2,
      error: null,
      loraId: "mock-lora",
      createdAt: at(300),
      updatedAt: at(280),
    },
  ];
}

let installed = false;

/** Puts a sample character with views, trainers and two runs into the preview's store. */
export function installPreview() {
  if (installed) return;
  installed = true;
  const ids = sampleImages();
  const views = ["face", "body", "profile", "side", "back", "three_quarter"];
  const character = {
    id: "mock-mara",
    name: "Mara Lind",
    refName: "Mara",
    description:
      "General: adult woman in her early thirties\nHair: shoulder-length auburn hair\nFace: freckles, green eyes",
    images: views.flatMap((view, i) => (ids[i] ? [{ view, assetId: ids[i] }] : [])),
    updatedAt: new Date().toISOString(),
  };
  actions.setCharacters([...getState().characters.filter((c) => c.id !== character.id), character]);
  actions.setTrainingPreview(trainers(), trainings(character.id));
}

export async function mockCall(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 60));
  switch (cmd) {
    case "engines_list": {
      const info: EnginesInfo = {
        engines: [
          {
            id: "ai-toolkit",
            name: "ai-toolkit",
            docs: "https://github.com/ostris/ai-toolkit",
            pod: true,
            local: true,
            architectures: ENGINE_ARCHS.map(([key, arch, vramGb, , , sources]) => ({
              key,
              arch,
              vramGb,
              sources,
            })),
          },
        ],
        architectures: ARCHS.map(([id, name, captionStyle, resolution]) => ({
          id,
          name,
          baseFamily: id === "wan2.2-i2v" ? "wan2.2" : id,
          captionStyle,
          resolution,
        })),
        baseModels: ENTRIES.map(
          ([name, group, arch, starterId, captionStyle, note]): BaseEntry => ({
            name,
            group,
            arch,
            variant: null,
            starter: starterId,
            captionStyle: captionStyle ?? null,
            note: note ?? null,
          }),
        ),
        errors: [],
      };
      return info;
    }
    case "base_models_list":
      return BASES;
    case "pod_offers": {
      const spec = trainers().find((x) => x.spec.id === args?.trainerId)?.spec;
      const need = spec?.pod?.min_vram_gb ?? 0;
      const out: PodOffers = {
        gpus: GPUS.filter((g) => g.vramGb >= need),
        clouds: ["SECURE", "COMMUNITY"],
        defaultGpu: spec?.pod?.default_gpu ?? null,
      };
      return out;
    }
    case "training_files": {
      const ids = sampleImages().slice(6, 12);
      const thumb = (id: string) => {
        const a = getState().assets.find((x) => x.id === id);
        return a ? (mediaOf(a).thumb ?? "") : "";
      };
      const files: TrainingFiles = {
        samples: ids.map((id, i) => ({
          step: (Math.floor(i / 2) + 1) * 500,
          name: `${id}.jpg`,
          dataUrl: thumb(id),
        })),
        checkpoints: [500, 1000, 1500].map((step) => ({
          step,
          name: `maralind_ecru_${String(step).padStart(9, "0")}.safetensors`,
          bytes: 171_000_000,
        })),
        chosen: null,
      };
      return files;
    }
    case "dataset_zip_import":
      // A sample ZIP: 14 images, the first four with captions from their `.txt`.
      return sampleImages()
        .slice(0, 14)
        .map((assetId, i) => ({
          assetId,
          name: `${String(i + 1).padStart(4, "0")}.jpg`,
          caption: i < 4 ? `maralind_ecru, sample caption ${i + 1}` : null,
        }));
    default:
      throw new Error(`${cmd} needs the desktop app`);
  }
}

/** A canned vision answer per image (framing by position, every fifth fails once). */
export async function previewAnalyze(assetId: string, attempt: number): Promise<string> {
  await new Promise((r) => setTimeout(r, 120));
  const i = sampleImages().indexOf(assetId);
  if (i % 5 === 4 && attempt === 0) throw new Error("Preview: the model refused this image");
  const framing = ["portrait", "upper", "full", "upper", "full", "other"][Math.max(0, i) % 6];
  return `\`\`\`json\n${JSON.stringify({ framing, nude: false, caption: `sample ${framing} caption ${i + 1}` })}\n\`\`\``;
}
