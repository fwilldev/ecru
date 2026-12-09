// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import type { LlmProvider } from "../../core";
import { RECOMMENDED_MODEL, choiceFor, loadAi, suggestedModel } from "../../prompt-ai/state";
import { TaskChoice } from "./TaskChoice";

const provider = (p: Partial<LlmProvider>): LlmProvider => ({
  id: "openrouter",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
  defaultModel: "qwen/qwen3.7-flash",
  keyEnv: "OPENROUTER_API_KEY",
  keySet: true,
  api: "openai",
  auth: "key",
  local: false,
  custom: false,
  ...p,
});

vi.mock("../../shell/window-controls", () => ({ inTauri: true }));
vi.mock("../../core", () => ({
  llmProviders: vi.fn(async () => [
    provider({
      id: "ollama",
      name: "Ollama (local)",
      local: true,
      keyEnv: null,
      defaultModel: "qwen3-vl:8b",
    }),
    provider({ id: "spicyapi", name: "SpicyAPI", keySet: false }),
    provider({}),
  ]),
  llmTasksGet: vi.fn(async () => [{ task: "describe", providerId: "ollama", model: "llava:7b" }]),
  promptOverridesGet: vi.fn(async () => ({})),
  llmModels: vi.fn(async () => [{ id: "qwen/qwen3.7-flash", name: "Qwen3.7 Flash", vision: true }]),
}));

afterEach(cleanup);

describe("prompt AI provider/model choice", () => {
  it("defaults to the first remote provider with a key, saved choices win", async () => {
    await loadAi();
    expect(choiceFor("enhance")).toEqual({ providerId: "openrouter", model: "qwen/qwen3.7-flash" });
    expect(choiceFor("describe")).toEqual({
      task: "describe",
      providerId: "ollama",
      model: "llava:7b",
    });
  });

  it("with only a local server, an installed model replaces a suggestion that is not pulled", () => {
    const ollama = provider({ id: "ollama", local: true, defaultModel: "qwen3-vl:8b" });
    const models = {
      ollama: [
        { id: "llama3.2:3b", name: "llama3.2:3b", vision: null },
        { id: "gemma3:4b", name: "gemma3:4b", vision: true },
      ],
    };
    const s = { choices: [], providers: [ollama], models };
    expect(choiceFor("enhance", s)).toEqual({ providerId: "ollama", model: "llama3.2:3b" });
    expect(choiceFor("describe", s)).toEqual({ providerId: "ollama", model: "gemma3:4b" });
    // Not loaded yet (or offline): the package's suggestion stays.
    expect(choiceFor("enhance", { ...s, models: {} })).toEqual({
      providerId: "ollama",
      model: "qwen3-vl:8b",
    });
  });

  it("recommends DeepSeek V4.1 Flash for text tasks when the provider lists it (B3)", () => {
    const nano = provider({ id: "nanogpt", name: "NanoGPT" });
    const listed = [
      { id: "qwen/qwen3.7-flash", name: "Qwen3.7 Flash", vision: true },
      { id: RECOMMENDED_MODEL, name: "DeepSeek V4.1 Flash", vision: null },
    ];
    const s = { choices: [], providers: [nano], models: { nanogpt: listed } };
    expect(choiceFor("enhance", s)).toEqual({ providerId: "nanogpt", model: RECOMMENDED_MODEL });
    expect(choiceFor("shots", s)).toEqual({ providerId: "nanogpt", model: RECOMMENDED_MODEL });
    // Describe needs images; DeepSeek reads none.
    expect(choiceFor("describe", s)?.model).toBe("qwen/qwen3.7-flash");
    // Not offered (or list not loaded): the package's cheap default.
    expect(suggestedModel("enhance", nano, listed.slice(0, 1))).toBe("qwen/qwen3.7-flash");
    expect(suggestedModel("enhance", nano)).toBe("qwen/qwen3.7-flash");
  });

  it("renders without a render loop once providers are loaded (choice computed outside the store selector)", async () => {
    await loadAi();
    await act(async () => {
      render(
        <TooltipProvider>
          <TaskChoice task="enhance" />
        </TooltipProvider>,
      );
    });
    expect(screen.getByLabelText("Provider").textContent).toContain("OpenRouter");
    expect(screen.getByLabelText("Model").textContent).toContain("Qwen3.7 Flash");
  });
});
