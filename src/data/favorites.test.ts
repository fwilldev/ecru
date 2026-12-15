import { describe, expect, it } from "vitest";
import { contentFor, familyContent } from "./favorites";

describe("content-filter family levels", () => {
  it("covers every Claude, GPT and Gemini as strict and Grok as mixed", () => {
    expect(familyContent("text", "anthropic/claude-opus-5.5")).toBe("strict");
    expect(familyContent("text", "Anthropic: Claude Haiku 5.5")).toBe("strict");
    expect(familyContent("text", "openai/gpt-5.4-mini")).toBe("strict");
    expect(familyContent("text", "google/gemini-3.5-flash")).toBe("strict");
    expect(familyContent("text", "x-ai/grok-4.7")).toBe("mixed");
  });

  it("matches whole words only and only text models", () => {
    expect(familyContent("text", "gptq-llama-70b")).toBeUndefined();
    expect(familyContent("text", "google/gemma-4-27b")).toBeUndefined();
    expect(familyContent("media", "Grok Imagine Image 2.0")).toBeUndefined();
  });

  it("lets uncensored variants stay open and notes win over families", () => {
    expect(contentFor("text", "huihui/gemini-3.5-flash-abliterated")).toBe("open");
    expect(contentFor("text", "deepseek/deepseek-v4.1-flash")).toBe("strict");
    expect(contentFor("text", "x-ai/grok-4.7")).toBe("mixed");
  });
});
