import { describe, expect, it } from "vitest";
import { makerName, makerOf, tokenPrice } from "./text-models";

describe("makerOf", () => {
  it("takes the id prefix before the slash, in its known spelling", () => {
    expect(makerOf("anthropic/claude-sonnet-5.5")).toBe("Anthropic");
    expect(makerOf("deepseek/deepseek-v4.1-flash")).toBe("DeepSeek");
    expect(makerOf("meta-llama/llama-4-instruct")).toBe("Meta");
    expect(makerOf("x-ai/grok-5")).toBe("xAI");
    expect(makerOf("mistralai/mistral-large")).toBe("Mistral");
    expect(makerOf("moonshotai/kimi-k3")).toBe("Moonshot");
    expect(makerOf("z-ai/glm-5")).toBe("Zhipu");
    // The prefix wins over a name pattern: a fine-tune belongs to its publisher.
    expect(makerOf("nousresearch/hermes-4-llama")).toBe("Nous Research");
    expect(makerOf("some-lab/model-x")).toBe("Some Lab");
  });

  it("recognises makers in bare ids and names, else Other", () => {
    expect(makerOf("claude-sonnet-5-5")).toBe("Anthropic");
    expect(makerOf("sonnet", "Claude Sonnet")).toBe("Anthropic");
    expect(makerOf("gpt-5.5")).toBe("OpenAI");
    expect(makerOf("o3-mini")).toBe("OpenAI");
    expect(makerOf("gemini-3.5-flash")).toBe("Google");
    expect(makerOf("gemma3:4b")).toBe("Google");
    expect(makerOf("deepseek-chat")).toBe("DeepSeek");
    expect(makerOf("llama3.2:3b")).toBe("Meta");
    expect(makerOf("qwen3-vl:8b")).toBe("Qwen");
    expect(makerOf("codestral-latest")).toBe("Mistral");
    expect(makerOf("grok-5")).toBe("xAI");
    expect(makerOf("kimi-k3")).toBe("Moonshot");
    expect(makerOf("glm-5")).toBe("Zhipu");
    expect(makerOf("tiny-instruct-7b")).toBe("Other");
    // "o3" only as a word: no OpenAI in "pro3".
    expect(makerOf("pro3-mini")).toBe("Other");
  });
});

describe("makerName", () => {
  it("spells known makers, title-cases unknown keys and keeps deliberate capitals", () => {
    expect(makerName("bytedance")).toBe("ByteDance");
    expect(makerName("black-forest-labs")).toBe("Black Forest Labs");
    expect(makerName("nano-banana")).toBe("Nano Banana");
    expect(makerName("kling")).toBe("Kling");
    expect(makerName("FLUX")).toBe("FLUX");
    expect(makerName("DeepSeek")).toBe("DeepSeek");
  });
});

describe("tokenPrice", () => {
  it("formats input / output per 1M tokens", () => {
    expect(tokenPrice([3e-6, 15e-6])).toBe("$3 / $15");
    expect(tokenPrice([0.28e-6, 0.42e-6])).toBe("$0.28 / $0.42");
    expect(tokenPrice([0.075e-6, 2.5e-6])).toBe("$0.075 / $2.50");
    expect(tokenPrice([0, 0])).toBe("$0 / $0");
    expect(tokenPrice(null)).toBeUndefined();
    expect(tokenPrice()).toBeUndefined();
  });
});
