import type { CatalogModel } from "../catalog/types";

/**
 * Presets are router snippets (`{{snippet:<name>}}`, expanded by the router before submit). The
 * category is the name prefix: `camera_dolly_in`, `shot_mirror_selfie`, `filter_kodak_2383`,
 * `style_editorial`. The snippet description holds the display label. `camera` is a video camera move;
 * `shot` is framing, angle and capture device, always prompt text.
 */
export const CATEGORIES = ["camera", "shot", "filter", "style"] as const;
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
export const shortId = (name: string) => name.replace(/^(camera|shot|filter|style)_/, "");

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
  if (categoryOf(preset.name) !== "camera") return null;
  const cam = model.controls.find((c) => c.kind === "camera");
  if (!cam || cam.kind !== "camera" || !cam.field) return null;
  const want = [norm(shortId(preset.name)), norm(preset.label ?? "")].filter(Boolean);
  const value = (cam.presets ?? []).find((p) => want.includes(norm(p)));
  return value ? { field: cam.field, value } : null;
}

/**
 * The starter set seeded into the router; labels come from i18n (`presets.starter.<name>`). `since` is
 * the seed version that added an entry (absent = 1); bump `STARTER_VERSION` when adding entries.
 */
export const STARTER_VERSION = 2;
export const STARTER: { name: string; text: string; since?: number }[] = [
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
    name: "shot_mirror_selfie",
    text: "mirror selfie taken with an iPhone, the phone held up in one hand and visible in the mirror, bathroom mirror, casual pose, natural indoor light, smartphone photo look, slight wide-angle lens, sharp phone-camera processing",
    since: 2,
  },
  {
    name: "shot_front_selfie",
    text: "front camera selfie, arm extended toward the camera just out of frame, shot from eye level or slightly above, mild wide-angle distortion, face close to the lens, smartphone front camera quality, natural skin texture",
    since: 2,
  },
  {
    name: "shot_phone_snapshot",
    text: "candid smartphone snapshot, casual unposed moment, slightly off-center framing, auto exposure, everyday phone photo quality",
    since: 2,
  },
  {
    name: "shot_closeup_85mm",
    text: "close-up portrait, head and shoulders, 85mm lens, shallow depth of field, softly blurred background, eyes in sharp focus",
    since: 2,
  },
  {
    name: "shot_full_body",
    text: "full body shot, the subject visible from head to toe, standing in the frame with some space around, 50mm lens at a natural distance",
    since: 2,
  },
  {
    name: "shot_wide_establishing",
    text: "wide establishing shot, the subject small in a large environment, the whole location visible, deep focus",
    since: 2,
  },
  {
    name: "shot_low_angle",
    text: "low angle shot, camera near the ground looking up at the subject, the subject appears tall and dominant",
    since: 2,
  },
  {
    name: "shot_high_angle",
    text: "high angle shot, camera above the subject looking down, the subject appears smaller",
    since: 2,
  },
  {
    name: "shot_overhead",
    text: "overhead top-down shot, camera directly above looking straight down, flat-lay composition",
    since: 2,
  },
  {
    name: "shot_pov",
    text: "first-person point of view shot, seen through the eyes of the viewer, the viewer's own hands visible at the bottom of the frame",
    since: 2,
  },
  {
    name: "shot_over_shoulder",
    text: "over-the-shoulder shot, the back of one person's shoulder and head out of focus in the foreground, the other subject in focus facing the camera",
    since: 2,
  },
  {
    name: "shot_35mm_film",
    text: "shot on a 35mm film camera, natural film grain, slightly soft analog rendering, authentic film colors",
    since: 2,
  },
  {
    name: "shot_disposable_flash",
    text: "disposable camera snapshot with direct on-camera flash, harsh frontal flash light, dark falloff in the background, slight red-eye, grainy early-2000s snapshot look",
    since: 2,
  },
  {
    name: "shot_cctv",
    text: "security camera footage, high mounted wide-angle CCTV view looking down, low resolution, washed-out colors, timestamp overlay",
    since: 2,
  },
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

/**
 * Starters to save on this load: entries newer than the seeded version that the router does not have
 * yet. Starters of older versions are not re-added, so a deleted starter stays deleted.
 */
export function startersToSeed<T extends { name: string; since?: number }>(
  starters: T[],
  seeded: string | undefined,
  have: Set<string>,
): T[] {
  const done = Number(seeded) || 0;
  return starters.filter((p) => (p.since ?? 1) > done && !have.has(p.name));
}

export const groupPresets = (presets: Preset[]) =>
  Object.fromEntries(
    CATEGORIES.map((c) => [c, presets.filter((p) => categoryOf(p.name) === c)]),
  ) as Record<PresetCategory, Preset[]>;
