import { describe, expect, it } from "vitest";
import { findOffer } from "../data/catalog";
import type { CatalogModel } from "../catalog/types";
import {
  STARTER,
  STARTER_VERSION,
  cameraValue,
  categoryOf,
  groupPresets,
  presetName,
  shortId,
  startersToSeed,
} from "./presets";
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
    expect(g.shot.length).toBeGreaterThanOrEqual(10);
    expect(new Set(STARTER.map((p) => p.name)).size).toBe(STARTER.length);
    for (const p of STARTER) expect(p.since ?? 1).toBeLessThanOrEqual(STARTER_VERSION);
    expect(g.filter.length).toBeGreaterThanOrEqual(3);
    expect(g.style.length).toBeGreaterThanOrEqual(3);
  });

  it("names from labels", () => {
    expect(presetName("camera", "Slow Push-in!")).toBe("camera_slow_push_in");
    expect(shortId("camera_slow_push_in")).toBe("slow_push_in");
    expect(categoryOf("lens_wide")).toBeNull();
    expect(categoryOf("shot_mirror_selfie")).toBe("shot");
    expect(shortId("shot_mirror_selfie")).toBe("mirror_selfie");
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
    // Shot presets never fill the camera field, even with a matching value.
    expect(cameraValue(kling, { name: "shot_dolly_in" })).toBeNull();
    const wan = findOffer("spicyapi:wan-2.5") as CatalogModel;
    expect(cameraValue(wan, { name: "camera_orbit" })).toBeNull();
  });

  it("seeding: fresh installs get all, older versions only newer starters, deleted ones stay deleted", () => {
    const names = (l: { name: string }[]) => l.map((p) => p.name);
    expect(startersToSeed(STARTER, undefined, new Set())).toHaveLength(STARTER.length);
    // v1 user who deleted camera_orbit and shot-named nothing: gets only the v2 shots.
    const v1 = startersToSeed(STARTER, "1", new Set(["camera_dolly_in"]));
    expect(names(v1)).not.toContain("camera_orbit");
    expect(v1.every((p) => categoryOf(p.name) === "shot")).toBe(true);
    expect(names(v1)).toContain("shot_mirror_selfie");
    // A user's own snippet with a starter name is not overwritten.
    expect(names(startersToSeed(STARTER, "1", new Set(["shot_pov"])))).not.toContain("shot_pov");
    expect(startersToSeed(STARTER, String(STARTER_VERSION), new Set())).toEqual([]);
  });
});
