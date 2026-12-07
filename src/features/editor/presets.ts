/**
 * Filter presets: named adjustment sets, applied on top of the defaults (crop and rotation stay).
 * To add one: add an entry here and its label under `editor.presets.<id>` in en.json.
 * A LUT (.cube) preset would add an optional `lut` field here and a 3D texture lookup at the end of
 * the shader; not built yet.
 */
import { defaultAdjust, type Adjust } from "./recipe";

export interface Preset {
  id: string;
  adjust: Partial<Adjust>;
}

export const PRESETS: Preset[] = [
  { id: "neutral", adjust: {} },
  { id: "warm", adjust: { temperature: 30, tint: 5, vibrance: 10 } },
  { id: "cool", adjust: { temperature: -30, tint: -5, vibrance: 5 } },
  { id: "vivid", adjust: { contrast: 20, saturation: 10, vibrance: 40, sharpness: 20 } },
  { id: "matte", adjust: { contrast: -25, blacks: 40, whites: -15, saturation: -10 } },
  {
    id: "faded",
    adjust: {
      contrast: -35,
      highlights: -10,
      blacks: 50,
      saturation: -30,
      temperature: 10,
      grain: 15,
    },
  },
  {
    id: "golden",
    adjust: { exposure: 0.15, highlights: -15, temperature: 45, tint: 10, vibrance: 15 },
  },
  {
    id: "cinematic",
    adjust: {
      contrast: 15,
      highlights: -20,
      shadows: 15,
      temperature: -12,
      tint: -8,
      saturation: -10,
      vignette: -25,
    },
  },
  {
    id: "film",
    adjust: { contrast: 10, blacks: 15, temperature: 8, saturation: -15, grain: 35, grainSize: 40 },
  },
  { id: "mono", adjust: { saturation: -100 } },
  {
    id: "noir",
    adjust: {
      contrast: 60,
      whites: 20,
      blacks: -30,
      saturation: -100,
      vignette: -30,
      grain: 20,
    },
  },
];

export const presetAdjust = (p: Preset): Adjust => ({ ...defaultAdjust(), ...p.adjust });

/** The preset whose values the adjustments currently match exactly, if any. */
export function activePreset(a: Adjust): string | null {
  const json = JSON.stringify(a);
  return PRESETS.find((p) => JSON.stringify(presetAdjust(p)) === json)?.id ?? null;
}
