import type { CatalogModel } from "../catalog/types";

/**
 * Presets are router snippets (`{{snippet:<name>}}`, expanded by the router before submit). The
 * category is the name prefix: `camera_dolly_in`, `filter_kodak_2383`, `style_editorial`. The snippet
 * description holds the display label.
 */
export const CATEGORIES = ["camera", "filter", "style"] as const;
export type PresetCategory = (typeof CATEGORIES)[number];

export interface Preset {
  name: string;
  text: string;
  /** Display label (the snippet description). */
  label: string;
}

export const categoryOf = (name: string): PresetCategory | null => {
  const c = name.split("_")[0];
  return (CATEGORIES as readonly string[]).includes(c ?? "") ? (c as PresetCategory) : null;
};

/** `camera_dolly_in` → `dolly_in`. */
export const shortId = (name: string) => name.replace(/^(camera|filter|style)_/, "");

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

/** Turns a label into a snippet name in its category: `Slow push` → `camera_slow_push`. */
export const presetName = (category: PresetCategory, label: string) =>
  `${category}_${norm(label) || "preset"}`;

/**
 * Camera presets go into the model's own camera field when it has one and the preset matches one of its
 * values (by id or label); otherwise they stay a prompt snippet.
 */
export function cameraValue(
  model: Pick<CatalogModel, "controls">,
  preset: { name: string; label?: string },
): { field: string; value: string } | null {
  const cam = model.controls.find((c) => c.kind === "camera");
  if (!cam || cam.kind !== "camera" || !cam.field) return null;
  const want = [norm(shortId(preset.name)), norm(preset.label ?? "")].filter(Boolean);
  const value = (cam.presets ?? []).find((p) => want.includes(norm(p)));
  return value ? { field: cam.field, value } : null;
}

/** The starter set seeded into the router once; labels come from i18n (`presets.starter.<name>`). */
export const STARTER: { name: string; text: string }[] = [
  { name: "camera_dolly_in", text: "slow dolly-in camera move toward the subject" },
  {
    name: "camera_dolly_out",
    text: "slow dolly-out camera move away from the subject, revealing the scene",
  },
  { name: "camera_orbit", text: "smooth orbiting camera move around the subject" },
  { name: "camera_crane_up", text: "crane shot rising up and over the scene" },
  { name: "camera_pan_left", text: "slow pan from right to left across the scene" },
  { name: "camera_tracking", text: "tracking shot following the subject at walking pace" },
  { name: "camera_handheld", text: "handheld camera with subtle natural shake" },
  { name: "camera_static", text: "locked-off static camera, no camera movement" },
  {
    name: "filter_kodak_2383",
    text: "Kodak 2383 film print look, rich contrast, warm highlights, deep blacks, fine grain",
  },
  {
    name: "filter_bleach_bypass",
    text: "bleach bypass look, desaturated colors, high contrast, silvery highlights",
  },
  {
    name: "filter_cross_process",
    text: "cross-processed film look, shifted cyan and yellow tones, punchy contrast",
  },
  {
    name: "filter_teal_orange",
    text: "teal and orange color grade, warm skin tones against cool shadows",
  },
  {
    name: "filter_black_white",
    text: "black and white, rich tonal range, deep blacks, soft film grain",
  },
  {
    name: "filter_vhs",
    text: "1990s VHS look, soft focus, color bleed, scanlines, slight tracking noise",
  },
  {
    name: "style_editorial",
    text: "high-end editorial photography, clean composition, controlled studio lighting",
  },
  {
    name: "style_neo_noir",
    text: "neo-noir style, low-key lighting, hard shadows, neon accents, rain-soaked surfaces",
  },
  {
    name: "style_documentary",
    text: "documentary style, natural available light, candid framing, authentic detail",
  },
  {
    name: "style_anime",
    text: "anime illustration style, clean line art, cel shading, vivid colors",
  },
  {
    name: "style_watercolor",
    text: "loose watercolor painting, soft washes, visible paper texture",
  },
  {
    name: "style_product",
    text: "product photography on a seamless backdrop, soft top light, crisp reflections",
  },
];

export const groupPresets = (presets: Preset[]) =>
  Object.fromEntries(
    CATEGORIES.map((c) => [c, presets.filter((p) => categoryOf(p.name) === c)]),
  ) as Record<PresetCategory, Preset[]>;
