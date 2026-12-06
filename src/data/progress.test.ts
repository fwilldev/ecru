import { describe, expect, it } from "vitest";
import { progressView } from "./progress";

describe("progressView", () => {
  it("shows a percent only for real numbers", () => {
    expect(progressView({ fraction: 0.425, step: 9, total: 20 })).toEqual({
      fraction: 0.425,
      text: "step 9 of 20",
    });
    expect(progressView({ step: 5, total: 20 }).fraction).toBe(0.25);
    expect(progressView({ fraction: 1.4 }).fraction).toBe(1);
    expect(progressView(null)).toEqual({ fraction: null, text: null });
    expect(progressView({ step: 3, total: 0 })).toEqual({ fraction: null, text: null });
  });

  it("falls back to the queue position, ComfyUI-worded for local jobs", () => {
    expect(progressView({ queue: 2 })).toEqual({ fraction: null, text: "Queued · position 2" });
    expect(progressView({ queue: 0 }, { local: true }).text).toBe("Running on ComfyUI");
    expect(progressView({ queue: 3 }, { local: true }).text).toBe("Queued on ComfyUI · position 3");
  });

  it("names the pod phase of a rented-GPU training until steps arrive", () => {
    expect(progressView({ phase: "boot" }).text).toBe("Starting the pod");
    expect(progressView({ phase: "upload", step: 1, total: 10 }).text).toBe("step 1 of 10");
  });
});
