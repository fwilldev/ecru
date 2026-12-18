import { afterEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_CATALOG } from "./catalog";

// Every core command goes through this fake `invoke`: nothing reaches a router or a provider.
const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let preflight: unknown = { ready: false, skipped: false, estimateUsd: null, problems: ["too big"] };
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "activity_begin") return "act_test";
    if (cmd === "job_preflight") return preflight;
    if (cmd === "job_submit") throw new Error("router:offline");
    return null;
  }),
  Channel: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));

const model = SAMPLE_CATALOG.find((m) => m.tasks.includes("t2i") && m.modality === "image");
vi.mock("../catalog/load", async (orig) => ({
  ...(await orig<typeof import("../catalog/load")>()),
  loadCatalog: vi.fn(async () => ({
    models: [model],
    states: [],
    providers: [
      {
        id: model?.provider,
        name: model?.provider,
        errors: [],
        routerSpec: { state: "package" },
        capabilities: ["image"],
        auth: "none",
        keys: [],
        local: false,
      },
    ],
  })),
  modelDetail: vi.fn(async () => null),
  modelPrice: vi.fn(async () => null),
}));

const { actions, getState, live } = await import("./store");

/** Live store with one usable model and a prompt; `generate` as the button runs it. */
async function generate() {
  calls.length = 0;
  actions.setScenario("live");
  await live.loadCatalog(false);
  actions.composer({ prompt: "a red bicycle" });
  expect(getState().composer.offer).not.toBe("");
  actions.generate();
  await vi.waitFor(() => expect(calls.some((c) => c.cmd === "activity_finish")).toBe(true));
}

afterEach(() => vi.clearAllMocks());

describe("Composer generate and its activity", () => {
  it("begins the activity before the preflight and finishes it as failed on a preflight error", async () => {
    await generate();
    const names = calls.map((c) => c.cmd);
    const begin = names.indexOf("activity_begin");
    const pre = names.indexOf("job_preflight");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(begin).toBeLessThan(pre);
    expect(calls[begin]?.args.req).toMatchObject({
      kind: "generate",
      source: "composer",
      provider: model?.provider,
      model: model?.model,
      count: 1,
    });
    expect((calls[pre]?.args.req as { activityId?: string }).activityId).toBe("act_test");
    expect(names).not.toContain("job_submit");
    expect(calls.find((c) => c.cmd === "activity_finish")?.args.req).toEqual({
      id: "act_test",
      state: "failed",
      error: "too big",
      errorStep: "preflight",
    });
    expect(getState().preflight.state).toBe("blocked");
  });

  it("finishes it at submit when the first job cannot be sent", async () => {
    preflight = { ready: true, skipped: false, estimateUsd: null, problems: [] };
    await generate();
    const submit = calls.find((c) => c.cmd === "job_submit");
    expect((submit?.args.req as { activityId?: string }).activityId).toBe("act_test");
    expect(calls.find((c) => c.cmd === "activity_finish")?.args.req).toMatchObject({
      id: "act_test",
      state: "failed",
      error: "offline",
      errorStep: "submit",
    });
  });
});
