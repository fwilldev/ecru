// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import type { Activity } from "../../core";

const act = (id: string, over: Partial<Activity>): Activity => ({
  id,
  kind: "generate",
  source: "composer",
  state: "done",
  provider: "fal",
  model: "fal-ai/flux-2-pro",
  count: 1,
  jobIds: [],
  outputs: [],
  costEstimated: false,
  dismissed: false,
  createdAt: 1000,
  updatedAt: 1000,
  finishedAt: 2000,
  steps: [],
  ...over,
});

const state = {
  project: "Neon",
  activities: [
    act("done", { finishedAt: 3000, costUsd: 0.04 }),
    act("fail", { state: "failed", error: "provider_error · 422: rejected", finishedAt: 2500 }),
    act("other", { state: "failed", project: "Other", finishedAt: 2400, dismissed: true }),
    act("prep", {
      state: "preparing",
      finishedAt: null,
      project: "Character work",
      steps: [
        {
          key: "loraUpload",
          params: { name: "Mira", mb: 164 },
          state: "running",
          startedAt: 1000,
          fraction: 0.5,
        },
      ],
    }),
  ],
  activitySeenAt: 0,
  scenario: "sample",
  catalog: [],
};
const spies = {
  dismissActivity: vi.fn(async () => undefined),
  cancelActivity: vi.fn(async () => undefined),
  retryActivity: vi.fn(async () => undefined),
  openActivity: vi.fn(),
  markActivitySeen: vi.fn(),
};
vi.mock("../../data/store", () => ({
  useStudio: <T,>(sel: (s: typeof state) => T) => sel(state),
  catalogOf: () => [],
  actions: spies,
}));

const { ActivityMenu } = await import("./ActivityMenu");

afterEach(cleanup);

const open = () => {
  render(
    <TooltipProvider>
      <ActivityMenu />
    </TooltipProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Activity" });
  return trigger;
};

describe("activity popover", () => {
  it("shows the active count and the unseen-failure dot on the button", () => {
    const trigger = open();
    expect(trigger.textContent).toContain("1");
    expect(within(trigger).getByRole("img", { name: /not looked at/ })).toBeTruthy();
  });

  it("lists active, then failed, then done; dismissed rows stay out", () => {
    fireEvent.click(open());
    expect(spies.markActivitySeen).toHaveBeenCalled();
    const rows = screen.getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["preparing", "failed", "done"]);
    const prep = rows[0] as HTMLElement;
    expect(within(prep).getByText("Uploading LoRA Mira · 164 MB")).toBeTruthy();
    expect(within(prep).getByText("Character work")).toBeTruthy();
    expect(within(prep).getByRole("progressbar")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("provider_error · 422: rejected")).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("2 s · $0.040")).toBeTruthy();
  });

  it("cancels active rows, retries and dismisses finished ones, opens the page", () => {
    fireEvent.click(open());
    const [prep, fail] = screen.getAllByRole("listitem") as [HTMLElement, HTMLElement];
    expect(within(prep).queryByRole("button", { name: "Dismiss" })).toBeNull();
    fireEvent.click(within(prep).getByRole("button", { name: "Cancel" }));
    expect(spies.cancelActivity).toHaveBeenCalledWith("prep");
    fireEvent.click(within(fail).getByRole("button", { name: "Retry" }));
    expect(spies.retryActivity).toHaveBeenCalledWith("fail");
    fireEvent.click(within(fail).getByRole("button", { name: "Dismiss" }));
    expect(spies.dismissActivity).toHaveBeenLastCalledWith(["fail"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(spies.dismissActivity).toHaveBeenLastCalledWith(["fail", "done"]);
    fireEvent.click(within(fail).getByText("fal-ai/flux-2-pro"));
    expect(spies.openActivity).toHaveBeenLastCalledWith("fail");
  });

  it("opens the whole history from the footer", () => {
    fireEvent.click(open());
    fireEvent.click(screen.getByRole("button", { name: "Show all activity" }));
    expect(spies.openActivity).toHaveBeenLastCalledWith(undefined);
  });
});
