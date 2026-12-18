import { describe, expect, it } from "vitest";
import "../i18n";
import {
  NO_FILTER,
  diagnosticsText,
  formatDuration,
  matches,
  popoverRows,
  queryOf,
  statusLine,
  stepGroups,
  stepLabel,
  unseenFailures,
  upsert,
  type Activity,
  type ActivityDetail,
} from "./activity";
import { activityMock } from "./activity-mock";

const act = (id: string, over: Partial<Activity> = {}): Activity => ({
  id,
  kind: "generate",
  source: "composer",
  state: "done",
  count: 1,
  jobIds: [],
  outputs: [],
  costEstimated: false,
  dismissed: false,
  createdAt: 1000,
  updatedAt: 1000,
  steps: [],
  ...over,
});

describe("activity list", () => {
  it("upserts newest first and ignores copies older than the one it has", () => {
    let list = upsert(
      [],
      [act("a", { createdAt: 1, updatedAt: 10 }), act("b", { createdAt: 2, updatedAt: 10 })],
    );
    expect(list.map((a) => a.id)).toEqual(["b", "a"]);
    list = upsert(list, [act("a", { createdAt: 1, updatedAt: 50, state: "failed" })]);
    expect(list.find((a) => a.id === "a")?.state).toBe("failed");
    list = upsert(list, [act("a", { createdAt: 1, updatedAt: 30, state: "running" })]);
    expect(list.find((a) => a.id === "a")?.state).toBe("failed");
    list = upsert(list, [act("c", { createdAt: 3 })]);
    expect(list.map((a) => a.id)).toEqual(["c", "b", "a"]);
  });

  it("filters by state group, kind, provider, project and search", () => {
    const run = act("r", { state: "queued", provider: "fal", project: "Neon" });
    const fail = act("f", { state: "failed", kind: "chain", error: "HTTP 422 bad size" });
    const stop = act("s", { state: "cancelled", model: "flux-dev" });
    const f = (patch: Partial<typeof NO_FILTER>) =>
      [run, fail, stop].filter((a) => matches(a, { ...NO_FILTER, ...patch })).map((a) => a.id);
    expect(f({})).toEqual(["r", "f", "s"]);
    expect(f({ state: "active" })).toEqual(["r"]);
    expect(f({ state: "failed" })).toEqual(["f"]);
    expect(f({ state: "done" })).toEqual(["s"]);
    expect(f({ kind: "chain" })).toEqual(["f"]);
    expect(f({ provider: "fal" })).toEqual(["r"]);
    expect(f({ project: "neon" })).toEqual(["r"]);
    expect(f({ search: "422" })).toEqual(["f"]);
    expect(f({ search: "FLUX" })).toEqual(["s"]);
  });

  it("asks the core for the same filter, paged", () => {
    expect(
      queryOf({ ...NO_FILTER, state: "active", kind: "chain", search: " x " }, 50, 99),
    ).toEqual({
      limit: 50,
      before: 99,
      includeDismissed: true,
      state: ["preparing", "queued", "running"],
      kind: ["chain"],
      search: "x",
    });
    expect(queryOf(NO_FILTER, 50)).toEqual({ limit: 50, includeDismissed: true });
  });

  it("pages the mock like the core: before, state, limit", async () => {
    const page = await activityMock.list({ limit: 2, state: ["failed"], includeDismissed: true });
    expect(page.every((a) => a.state === "failed")).toBe(true);
    const id = await activityMock.begin({ kind: "import", source: "library" });
    const [first] = await activityMock.list({ limit: 1 });
    expect(first?.id).toBe(id);
    expect(await activityMock.list({ limit: 5, before: first?.createdAt })).not.toContainEqual(
      expect.objectContaining({ id }),
    );
  });
});

describe("popover", () => {
  it("puts active first, then failed, then at most five done; dismissed never", () => {
    const done = Array.from({ length: 7 }, (_, i) =>
      act(`d${i}`, { createdAt: i, finishedAt: 100 + i }),
    );
    const rows = popoverRows([
      ...done,
      act("f-old", { state: "failed", finishedAt: 50 }),
      act("f-new", { state: "failed", finishedAt: 60 }),
      act("p", { state: "preparing", createdAt: 10 }),
      act("q", { state: "queued", createdAt: 20 }),
      act("x", { state: "failed", dismissed: true, finishedAt: 70 }),
      act("c", { state: "cancelled", finishedAt: 200 }),
    ]);
    expect(rows.map((a) => a.id)).toEqual([
      "q",
      "p",
      "f-new",
      "f-old",
      "c",
      "d6",
      "d5",
      "d4",
      "d3",
    ]);
  });

  it("lights the dot only for failures newer than the last look", () => {
    const list = [act("f", { state: "failed", finishedAt: 500 })];
    expect(unseenFailures(list, 400)).toBe(true);
    expect(unseenFailures(list, 600)).toBe(false);
    expect(
      unseenFailures([act("f", { state: "failed", finishedAt: 500, dismissed: true })], 0),
    ).toBe(false);
  });
});

describe("steps", () => {
  it("translates known keys and falls back to the detail or the key", () => {
    expect(stepLabel({ key: "submit", params: { n: 2, total: 3 } })).toBe("Submitting job 2 of 3");
    expect(stepLabel({ key: "podPhase", params: { phase: "boot" } })).toBe(
      "GPU pod · Starting the pod",
    );
    expect(stepLabel({ key: "queued" })).toBe("Queued");
    expect(stepLabel({ key: "warpDrive", detail: "Engaging" })).toBe("Engaging");
    expect(stepLabel({ key: "warpDrive" })).toBe("warpDrive");
  });

  it("groups per job in job order, shared steps first", () => {
    const step = (key: string, jobId?: string) => ({
      key,
      state: "done" as const,
      startedAt: 0,
      jobId,
    });
    const groups = stepGroups({
      jobIds: ["j1", "j2"],
      steps: [step("budget"), step("submit", "j2"), step("submit", "j1"), step("saved", "j1")],
    });
    expect(groups.map((g) => [g.jobId, g.index, g.steps.length])).toEqual([
      [null, 0, 1],
      ["j1", 1, 2],
      ["j2", 2, 1],
    ]);
  });

  it("shows the error summary of a partly failed run and the step of a running one", () => {
    expect(statusLine(act("a", { error: "1 of 3 failed: nope\nmore" }))).toBe(
      "1 of 3 failed: nope",
    );
    expect(
      statusLine(
        act("b", {
          state: "running",
          steps: [{ key: "queued", params: { position: 2 }, state: "running", startedAt: 0 }],
        }),
      ),
    ).toBe("Queued · position 2");
    expect(statusLine(act("c", { state: "preparing" }))).toBe("Preparing…");
  });

  it("formats durations", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(12_400)).toBe("12 s");
    expect(formatDuration(184_000)).toBe("3 min 4 s");
    expect(formatDuration(3_720_000)).toBe("1 h 2 min");
  });
});

describe("diagnostics", () => {
  it("has header, timed steps, the error, the redacted request and the trace", () => {
    const a: ActivityDetail = act("act_1", {
      state: "failed",
      provider: "fal",
      model: "flux",
      createdAt: Date.UTC(2026, 11, 18, 10),
      finishedAt: Date.UTC(2026, 11, 18, 10, 0, 2),
      error: "inputs: too large",
      errorStep: "preflight",
      costUsd: 0.05,
      costEstimated: true,
      steps: [
        {
          key: "preflight",
          state: "failed",
          startedAt: Date.UTC(2026, 11, 18, 10),
          endedAt: Date.UTC(2026, 11, 18, 10, 0, 1, 500),
          detail: "4096 px max",
        },
      ],
    });
    a.request = { model: "flux", headers: { Authorization: "Bearer sk-secret" }, apiKey: "k-1" };
    a.trace = [{ step: "submit", response: { status: 422 } }];
    const text = diagnosticsText(a);
    expect(text).toContain("Ecru activity act_1");
    expect(text).toContain("State: failed · failed step: preflight");
    expect(text).toContain("Provider / model: fal / flux");
    expect(text).toMatch(/Cost: ≈ \$0\.050?\n/);
    expect(text).toContain("2026-12-18T10:00:00.000Z  1 s  failed  preflight  Checking the input");
    expect(text).toContain("| 4096 px max");
    expect(text).toContain("Error:\ninputs: too large");
    expect(text).toContain('"status": 422');
    expect(text).not.toContain("sk-secret");
    expect(text).not.toContain("k-1");
    expect(text).toContain("[redacted]");
  });
});
