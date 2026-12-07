/** app.db keys of Settings › Appearance; missing or invalid values fall back to the defaults. */
export const SETTING_BG = "appearance.background";
export const SETTING_BG_DIM = "appearance.backgroundDim";
export const BG_DIM = { min: 30, max: 80, default: 50 } as const;

export interface Background {
  on: boolean;
  /** Navy overlay opacity in percent. */
  dim: number;
}

export function backgroundOf(settings: Record<string, string>): Background {
  const raw = settings[SETTING_BG_DIM];
  const n = raw ? Number(raw) : NaN;
  return {
    on: settings[SETTING_BG] === "true",
    dim: Number.isFinite(n)
      ? Math.min(BG_DIM.max, Math.max(BG_DIM.min, Math.round(n)))
      : BG_DIM.default,
  };
}
