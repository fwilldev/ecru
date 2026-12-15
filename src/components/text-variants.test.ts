import { describe, expect, it } from "vitest";
import { baseModel } from "./text-variants";

/** Trimmed from https://nano-gpt.com/api/v1/models (2026-12-15, 607 text ids). */
const NANOGPT = [
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-flash:thinking",
  "deepseek/deepseek-v4.1-flash-abliterated",
  "deepseek/deepseek-v4.1-flash-uncensored",
  "deepseek/deepseek-v4.1-flash-uncensored:thinking",
  "deepseek/deepseek-v4.1-flash-0910-uncensored",
  "deepseek/deepseek-v4.1-flash-0910-uncensored:thinking",
  "deepseek/deepseek-v4.1-flash-1017",
  "deepseek/deepseek-v4.1-flash-1017:thinking",
  "deepseek/deepseek-v4.1-flash-1017-uncensored",
  "deepseek/deepseek-v4.1-flash-1017-uncensored:thinking",
  "deepseek/deepseek-v4.1-flash-1017-abliterated",
  "deepseek/deepseek-v4.1-flash-1017-abliterated:thinking",
  "deepseek/deepseek-v4.1-flash-1214",
  "deepseek/deepseek-v4.1-flash-1214:thinking",
  "deepseek/deepseek-v4.1-flash-1214-uncensored",
  "deepseek/deepseek-v4.1-flash-1214-uncensored:thinking",
  "deepseek/deepseek-v4.1-flash-1214-abliterated",
  "TEE/deepseek-v4.1-flash",
  "TEE/deepseek-v4.1-flash-1214",
  "TEE/deepseek-v4.1-flash-1214:thinking",
  "TEE/deepseek-v4.1-flash-1017-uncensored",
  "jcartu/deepseek-v4.1-flash-1017-abliterated-lossless-csf",
  "openuncensored/deepseek-v4.1-flash-1214-uncensored",
  "openuncensored/deepseek-v4.1-flash-1214-uncensored:thinking",
  "lyber/deepseek-v4.1-flash-1214-abliterated",
  "lyber/deepseek-v4.1-flash-1214-abliterated:thinking",
  "coralbricks/deepseek-v4.1-flash-abliterated",
  "pqhaz/DeepSeek-V4.1-Flash-1017-heretic",
  "deepseek/deepseek-v4-flash",
  "deepseek/deepseek-v4-flash:thinking",
  "deepseek/deepseek-v4-flash-0423",
  "deepseek/deepseek-v4-flash-0423:thinking",
  "deepseek/deepseek-v4-flash-0731",
  "deepseek/deepseek-v4-flash-0731:thinking",
  "deepseek/deepseek-v4-flash-latest",
  "deepseek/deepseek-v4-flash-vision-exp",
  "deepseek/deepseek-v4-pro-0813",
  "deepseek/deepseek-v4-pro-20260423:thinking",
  "xtools-at/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic",
  "deepseek-ai/DeepSeek-R1-0528",
  "huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated",
  "huihui-ai/DeepSeek-R1-Distill-Llama-70B-abliterated",
  "deepseek-ai/DeepSeek-V3.1",
  "deepseek-ai/DeepSeek-V3.1:thinking",
  "deepseek-ai/DeepSeek-V3.1-Terminus",
  "deepseek-ai/deepseek-v3.2-exp-thinking",
  "deepseek/deepseek-v3.2",
  "qwen/qwen4-35b-a3b",
  "qwen/qwen4-35b-a3b-uncensored",
  "qwen/qwen4-35b-a3b-abliterated",
  "creekside/qwen4-35b-a3b-uncensored",
  "dealignai/qwen4-35b-a3b-abliterated",
  "TEE/qwen3.8-27b",
  "qwen/qwen3.8-27b",
  "qwen/qwen3.8-27b-uncensored:thinking",
  "qwen/qwen3.8-27b-queen",
  "qwen/qwen3-235b-a22b-instruct-2507",
  "meta-llama/llama-3.3-70b-instruct",
  "huihui-ai/Llama-3.3-70B-Instruct-abliterated",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3:thinking",
  "z-ai/glm-5.3-uncensored",
  "z-ai/glm-5.3-flash",
  "z-ai/glm-5.3-flash-abliterated",
  "orca/orcacyber-glm-5.3",
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k3.1-pro",
  "lyber/kimi-k3.1-pro-abliterated",
];

const key = (s: string) => baseModel(s).key;
const rows = (ids: string[]) => new Set(ids.map(key));

describe("baseModel", () => {
  it("folds every DeepSeek V4.1 Flash variant into one base", () => {
    const flash = NANOGPT.filter((id) => /v4\.1-flash/i.test(id));
    expect(flash.length).toBe(29);
    expect(rows(flash)).toEqual(new Set(["deepseek v 4.1 flash"]));
    expect(rows(NANOGPT.filter((id) => /deepseek-v4-flash(?!-vision)/.test(id)))).toEqual(
      new Set(["deepseek v 4 flash"]),
    );
  });

  it("keeps different models apart", () => {
    const apart = [
      "deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4-flash-vision-exp",
      "deepseek/deepseek-v4-pro-0813",
      "xtools-at/deepseek-v4-pro-qwen3.5-9b-uncensored-heretic",
      "deepseek-ai/DeepSeek-R1-0528",
      "huihui-ai/DeepSeek-R1-Distill-Qwen-32B-abliterated",
      "huihui-ai/DeepSeek-R1-Distill-Llama-70B-abliterated",
      "deepseek-ai/DeepSeek-V3.1",
      "deepseek-ai/DeepSeek-V3.1-Terminus",
      "deepseek/deepseek-v3.2",
      "qwen/qwen4-35b-a3b",
      "qwen/qwen3.8-27b",
      "qwen/qwen3.8-27b-queen",
      "z-ai/glm-5.3",
      "z-ai/glm-5.3-flash",
      "orca/orcacyber-glm-5.3",
      "moonshotai/kimi-k3",
      "moonshotai/kimi-k3.1-pro",
    ];
    expect(rows(apart).size).toBe(apart.length);
    expect(key("deepseek/deepseek-v4-pro-20260423:thinking")).toBe(
      key("deepseek/deepseek-v4-pro-0813"),
    );
    expect(key("huihui-ai/Llama-3.3-70B-Instruct-abliterated")).toBe(
      key("meta-llama/llama-3.3-70b-instruct"),
    );
    expect(rows(NANOGPT.filter((id) => /qwen4-35b-a3b/.test(id))).size).toBe(1);
    expect(rows(NANOGPT.filter((id) => /kimi-k3\.1-pro/.test(id))).size).toBe(1);
  });

  it("names the facets", () => {
    expect(baseModel("lyber/deepseek-v4.1-flash-1214-abliterated:thinking").facets).toEqual({
      snapshot: "1214",
      thinking: true,
      uncensored: "abliterated",
      publisher: "lyber",
    });
    expect(baseModel("TEE/deepseek-v4.1-flash-1017-uncensored").facets).toEqual({
      tee: true,
      snapshot: "1017",
      uncensored: "uncensored",
    });
    expect(baseModel("jcartu/deepseek-v4.1-flash-1017-abliterated-lossless-csf").facets).toEqual({
      publisher: "jcartu",
      quant: "lossless-csf",
      snapshot: "1017",
      uncensored: "abliterated",
    });
    expect(baseModel("deepseek/deepseek-v4-flash-latest").facets).toEqual({ latest: true });
    expect(baseModel("pqhaz/DeepSeek-V4.1-Flash-1017-heretic").facets.uncensored).toBe("heretic");
    expect(baseModel("openai/gpt-4o-2024-08-06").facets.snapshot).toBe("2024-08-06");
    expect(baseModel("someone/llama-3.3-70b-instruct-q4_k_m").facets.quant).toBe("q4_k_m");
    expect(baseModel("someone/qwen3.8-27b-fp8").facets.quant).toBe("fp8");
    expect(baseModel("deepseek/deepseek-v4.1-flash").variant).toBe(false);
    expect(baseModel("deepseek-ai/DeepSeek-V3.1").variant).toBe(false);
  });

  it("matches names and ids across providers", () => {
    const plain = key("deepseek/deepseek-v4.1-flash");
    for (const n of [
      "DeepSeek: DeepSeek V4.1 Flash",
      "DeepSeek V4.1 Flash",
      "~deepseek/deepseek-v4.1-flash",
      "deepseek/deepseek-v4.1-flash@nano-gpt",
      "DeepSeek V4.1 Flash 1017 Abliterated (Lyber)",
      "DeepSeek V4.1 Flash 1017 (TEE)",
      "deepseek/deepseek-v4.1-flash-1017:tee",
    ])
      expect(key(n), n).toBe(plain);
    expect(key("claude-opus-5-5")).toBe(key("anthropic/claude-opus-5.5"));
    expect(key("Claude Opus 5.5")).toBe(key("anthropic/claude-opus-5.5"));
    expect(key("Qwen4 35B A3B Uncensored")).toBe(key("qwen/qwen4-35b-a3b"));
    expect(key("Kimi K3.1 Pro Abliterated (Lyber)")).toBe(key("moonshotai/kimi-k3.1-pro"));
    expect(key("GPT-5.4 mini")).toBe(key("openai/gpt-5.4-mini"));
    expect(key("Claude Opus 5 (Fast)")).not.toBe(key("Claude Opus 5"));
    const named = baseModel("DeepSeek V4.1 Flash 1017 Abliterated (Lyber)");
    expect(named.name).toBe("DeepSeek V4.1 Flash");
    expect(named.facets.publisher).toBe("Lyber");
    expect(baseModel("DeepSeek V4 Pro (April preview, Thinking)").facets).toEqual({
      preview: true,
      thinking: true,
    });
  });
});
