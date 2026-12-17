import { describe, expect, it } from "vitest";
import { missingAsset } from "./store";

describe("missingAsset", () => {
  it("reads the id from the router's preflight error", () => {
    expect(missingAsset("inputs: no asset `86c007a81e0e9b6f`")).toBe("86c007a81e0e9b6f");
    expect(missingAsset("router:inputs: no asset `abc123` (HTTP 422)")).toBe("abc123");
  });

  it("ignores other errors", () => {
    expect(missingAsset("budget: limit reached")).toBeNull();
    expect(missingAsset("router:no asset id")).toBeNull();
  });
});
