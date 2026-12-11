import { describe, expect, it } from "vitest";
import { nearestAspect } from "./bridge";

describe("template aspect hint", () => {
  it("takes the model's closest ratio, or none", () => {
    expect(nearestAspect(["1:1", "3:4", "9:16", "16:9"], "4:5")).toBe("3:4");
    expect(nearestAspect(["1:1", "16x9", "9x16"], "9:16")).toBe("9x16");
    expect(nearestAspect(["auto", "1:1"], "1:1")).toBe("1:1");
    expect(nearestAspect(["auto", "square_hd"], "4:5")).toBeUndefined();
    expect(nearestAspect(["1:1"], "wide")).toBeUndefined();
  });
});
