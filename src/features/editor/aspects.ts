/** Crop aspect presets (canvas crop and the classic editor's list). */
export const CROP_ASPECTS = ["free", "original", "1:1", "4:5", "3:2", "16:9", "9:16"] as const;

/** Width / height of a preset for a `w`×`h` canvas; null for free. */
export function aspectValue(aspect: string, w: number, h: number): number | null {
  if (aspect === "original") return w / h;
  const m = /^(\d+):(\d+)$/.exec(aspect);
  return m ? Number(m[1]) / Number(m[2]) : null;
}
