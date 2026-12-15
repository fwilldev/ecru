import { describe, expect, it, vi } from "vitest";

vi.mock("../shell/window-controls", () => ({ inTauri: true }));
vi.mock("../core", () => ({
  llmProviders: vi.fn(async () => [
    { id: "or", name: "OpenRouter", keySet: true, local: false, defaultModel: "deepseek/x" },
  ]),
  llmTasksGet: vi.fn(async () => [
    { task: "enhance", providerId: "or", model: "text-only" },
    { task: "describe", providerId: "or", model: "seeing" },
  ]),
  promptOverridesGet: vi.fn(async () => ({})),
  llmModels: vi.fn(async () => [
    { id: "text-only", name: "Text Only", vision: false },
    { id: "seeing", name: "Seeing", vision: true },
  ]),
  llmTaskSet: vi.fn(async () => null),
}));

const { aiState, applyToAllTasks, choiceFor, loadAi, loadModels } = await import("./state");
const { TASKS } = await import("./prompts");

describe("use for all tasks", () => {
  it("copies a choice to every task, keeps vision tasks off a text-only model, and undoes", async () => {
    await loadAi();
    await loadModels("or");
    const r = await applyToAllTasks("enhance");
    expect(r?.skipped).toEqual(["describe"]);
    for (const task of TASKS.filter((x) => x !== "describe"))
      expect(choiceFor(task)?.model, task).toBe("text-only");
    expect(choiceFor("describe")?.model).toBe("seeing");
    expect(choiceFor("chat-title")?.model).toBe("text-only");

    await r?.undo();
    expect(choiceFor("shots")?.model).toBe("deepseek/x");
    expect(aiState().choices.find((c) => c.task === "enhance")?.model).toBe("text-only");

    // A vision model goes everywhere, Describe included.
    const all = await applyToAllTasks("describe");
    expect(all?.skipped).toEqual([]);
    expect(choiceFor("enhance")?.model).toBe("seeing");
  });
});
