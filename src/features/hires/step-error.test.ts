import { describe, expect, it } from "vitest";
import { stepError } from "./run";

describe("stepError", () => {
  it("keeps the provider's message of a router submit error", () => {
    const raw =
      'nanogpt submit (override C:\\x\\nanogpt.toml): HTTP 403: This model isn\'t available in your location. You have not been charged.; {"code":"x"}\nError kind: auth (not retryable).';
    expect(stepError(raw)).toBe(
      "This model isn't available in your location. You have not been charged.",
    );
  });

  it("shortens other errors to their first line", () => {
    expect(stepError("Real-ESRGAN failed\nmore")).toBe("Real-ESRGAN failed");
    expect(stepError("x".repeat(400))).toHaveLength(298);
  });
});
