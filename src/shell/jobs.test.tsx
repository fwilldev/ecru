// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { TooltipProvider } from "../components";
import type { Asset } from "../data/assets";
import { jobState, jobTitle, visibleJobs } from "./jobs";

const job = (id: string, over: Partial<Asset>): Asset =>
  ({
    id,
    status: "failed",
    modelName: "Nano Banana 3 · Nano Banana 3 Image Edit",
    task: "edit",
    cost: 0,
    ...over,
  }) as Asset;

const state = {
  assets: [
    job("done", { status: "done" }),
    job("run", { status: "running", progressText: "Step 3 of 8" }),
    job("fail", { error: "provider_error · 422: the input image was rejected" }),
    job("stop", { error: "cancelled" }),
  ],
  jobsDismissed: new Set<string>(),
};
const dismissJobs = vi.fn((ids: string[]) => {
  state.jobsDismissed = new Set([...state.jobsDismissed, ...ids]);
});
vi.mock("../data/store", () => ({
  useStudio: <T,>(sel: (s: typeof state) => T) => sel(state),
  actions: { dismissJobs: (ids: string[]) => dismissJobs(ids), cancel: vi.fn(), retry: vi.fn() },
}));

const { JobsMenu } = await import("./projects");

afterEach(cleanup);

describe("jobs popover", () => {
  it("tells running, failed and cancelled apart and dedupes the title", () => {
    const [stop, fail, run] = visibleJobs(state.assets, new Set());
    expect([stop, fail, run].map((a) => a && jobState(a))).toEqual([
      "cancelled",
      "failed",
      "running",
    ]);
    expect(jobTitle(state.assets[2] as Asset)).toBe("Nano Banana 3");
    expect(visibleJobs(state.assets, new Set(["fail", "stop"])).map((a) => a.id)).toEqual(["run"]);
  });

  it("clears finished jobs (never running ones) and removes single rows", () => {
    const { rerender } = render(
      <TooltipProvider>
        <JobsMenu />
      </TooltipProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Jobs" });
    expect(trigger.textContent).toContain("1");
    fireEvent.click(trigger);
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual([
      "cancelled",
      "failed",
      "running",
    ]);
    expect(within(rows[0] as HTMLElement).getByText("Edit · Cancelled")).toBeTruthy();
    expect(
      within(rows[2] as HTMLElement).queryByRole("button", { name: "Remove from list" }),
    ).toBeNull();

    fireEvent.click(
      within(rows[0] as HTMLElement).getByRole("button", { name: "Remove from list" }),
    );
    expect(dismissJobs).toHaveBeenLastCalledWith(["stop"]);

    // The fake store does not re-render: Clear still sees both finished rows.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(dismissJobs).toHaveBeenLastCalledWith(["stop", "fail"]);
    rerender(
      <TooltipProvider>
        <JobsMenu />
      </TooltipProvider>,
    );
    expect(screen.getAllByRole("listitem").map((r) => r.getAttribute("data-state"))).toEqual([
      "running",
    ]);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });
});
