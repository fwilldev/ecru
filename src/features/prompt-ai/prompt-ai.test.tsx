// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import type { LlmProvider } from "../../core";
import { choiceFor, loadAi } from "../../prompt-ai/state";
import { TaskChoice } from "./TaskChoice";

const provider = (p: Partial<LlmProvider>): LlmProvider => ({
  id: "openrouter",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
  defaultModel: "qwen/qwen3.7-flash",
  keyEnv: "OPENROUTER_API_KEY",
  keySet: true,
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
