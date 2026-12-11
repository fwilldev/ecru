import { describe, expect, it } from "vitest";
import type { BaseModel, TrainerInfo } from "../core";
import { baseProblem, engineGroups, groupArchs, sourceLabel, trainersFor } from "./engines";

const trainer = (
  provider: string,
  id: string,
  arch: string,
  extra: Partial<TrainerInfo["spec"]> = {},
  local = false,
): TrainerInfo => ({
  provider,
  providerName: provider,
  keySet: true,
  local,
  spec: {
    id,
    name: id,
    base_family: arch,
    min_images: 4,
    engine: id.split(":")[0],
    arch,
    ...extra,
  },
});
const base = (arch: string, source: BaseModel["source"], variant?: string): BaseModel => ({
  id: arch,
  name: arch,
  source,
  arch,
  variant: variant ?? null,
  baseFamily: arch,
  gated: false,
  suggested: false,
});

const list: TrainerInfo[] = [
  trainer("fal", "fal-ai/flux-lora", "flux.1", { engine: undefined }),
  trainer("runpod", "ai-toolkit:krea2", "krea-2", { sources: ["hf_repo"] }),
  trainer("runpod", "musubi-tuner:krea2", "krea-2", {
    sources: ["file"],
    repo_file: "raw.safetensors",
  }),
  trainer("runpod", "ai-toolkit:zimage", "z-image", { sources: ["hf_repo"] }),
  trainer("runpod", "ai-toolkit:zimage_turbo", "z-image", {
    sources: ["hf_repo"],
    variant: "turbo",
  }),
  trainer("local-ai-toolkit", "ai-toolkit:sdxl", "sdxl", { sources: ["hf_repo", "file"] }, true),
];

const at = (i: number) => list[i] as TrainerInfo;

describe("engine trainers in the wizard", () => {
  it("group packages that run engines, provider trainers stay separate", () => {
    expect(engineGroups(list).map((g) => [g.provider, g.local])).toEqual([
      ["runpod", false],
      ["local-ai-toolkit", true],
    ]);
    expect([...groupArchs(list, "runpod")].sort()).toEqual(["krea-2", "z-image"]);
  });

  it("pick the trainers of a base model's architecture, source form and variant", () => {
    const repo = base("krea-2", { kind: "hf_repo", repo: "krea/Krea-2-Raw" });
    expect(trainersFor(list, "runpod", repo).map((t) => t.spec.id)).toEqual([
      "ai-toolkit:krea2",
      "musubi-tuner:krea2",
    ]);
    // A repo feeds musubi through its repo_file; a single file only musubi.
    expect(baseProblem(at(2), repo)).toBeNull();
    const file = base("krea-2", {
      kind: "hf_file",
      repo: "Comfy-Org/Krea-2",
      file: "x/krea2_raw_bf16.safetensors",
    });
    expect(trainersFor(list, "runpod", file).map((t) => [t.spec.id, baseProblem(t, file)])).toEqual(
      [
        ["musubi-tuner:krea2", null],
        ["ai-toolkit:krea2", "needsRepo"],
      ],
    );
    const turbo = base("z-image", { kind: "hf_repo", repo: "Tongyi-MAI/Z-Image-Turbo" }, "turbo");
    expect(trainersFor(list, "runpod", turbo)[0]?.spec.id).toBe("ai-toolkit:zimage_turbo");
    const plain = base("z-image", { kind: "hf_repo", repo: "Tongyi-MAI/Z-Image" });
    expect(trainersFor(list, "runpod", plain).map((t) => t.spec.id)).toEqual(["ai-toolkit:zimage"]);
    expect(trainersFor(list, "runpod", base("sdxl", { kind: "hf_repo", repo: "a/b" }))).toEqual([]);
  });

  it("say where a source cannot go", () => {
    const local = at(5);
    // The local trainer downloads single files into the app cache first.
    expect(
      baseProblem(local, base("sdxl", { kind: "url", url: "https://x/y.safetensors" })),
    ).toBeNull();
    expect(
      baseProblem(local, base("sdxl", { kind: "file", path: "/m/pony.safetensors" })),
    ).toBeNull();
    const pod = trainer("runpod", "ai-toolkit:sdxl", "sdxl", { sources: ["hf_repo", "file"] });
    expect(baseProblem(pod, base("sdxl", { kind: "file", path: "/m/pony.safetensors" }))).toBe(
      "podLocalFile",
    );
    expect(baseProblem(pod, base("flux.1", { kind: "hf_repo", repo: "a/b" }))).toBe("arch");
    expect(
      sourceLabel({ kind: "hf_file", repo: "Comfy-Org/Krea-2", file: "d/krea2.safetensors" }),
    ).toBe("Comfy-Org/Krea-2/krea2.safetensors");
    expect(
      sourceLabel({
        kind: "civitai",
        version_id: 290640,
        file: "v6.safetensors",
        url: "https://c",
      }),
    ).toBe("civitai 290640 · v6.safetensors");
  });
});
