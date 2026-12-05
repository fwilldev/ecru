import { describe, expect, it } from "vitest";
import { findOffer } from "../data/catalog";
import type { CatalogModel } from "../catalog/types";
import { STARTER, cameraValue, categoryOf, groupPresets, presetName, shortId } from "./presets";
import en from "../i18n/en.json";

describe("presets", () => {
  it("starter set: names in a category, valid router snippet names, a label each", () => {
    const labels = (en.presets as unknown as { starter: Record<string, string> }).starter;
    for (const p of STARTER) {
      expect(categoryOf(p.name), p.name).not.toBeNull();
      expect(p.name).toMatch(/^[a-z0-9_]+$/);
      expect(p.text).not.toContain("{{snippet:");
      expect(labels[p.name], p.name).toBeTruthy();
    }
    const g = groupPresets(STARTER.map((p) => ({ ...p, label: p.name })));
    expect(g.camera.length).toBeGreaterThanOrEqual(5);
    expect(g.filter.length).toBeGreaterThanOrEqual(3);
    expect(g.style.length).toBeGreaterThanOrEqual(3);
  });

  it("names from labels", () => {
    expect(presetName("camera", "Slow Push-in!")).toBe("camera_slow_push_in");
    expect(shortId("camera_slow_push_in")).toBe("slow_push_in");
    expect(categoryOf("lens_wide")).toBeNull();
  });

  it("snippet vs. camera field: a matching value of the model's camera field wins", () => {
    const kling = findOffer("spicyapi:kling-2.5-turbo-pro") as CatalogModel;
    expect(cameraValue(kling, { name: "camera_dolly_in" })).toEqual({
      field: "camera_control",
      value: "dolly_in",
    });
    // Matched by label when the user named a preset after the model's value.
    expect(cameraValue(kling, { name: "camera_my_move", label: "Crane up" })).toEqual({
      field: "camera_control",
      value: "crane_up",
    });
    expect(cameraValue(kling, { name: "camera_tracking" })).toBeNull();
    const wan = findOffer("spicyapi:wan-2.5") as CatalogModel;
    expect(cameraValue(wan, { name: "camera_orbit" })).toBeNull();
  });
});
