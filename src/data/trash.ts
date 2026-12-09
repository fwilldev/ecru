import type { TrashKind } from "../core";
import type { Asset } from "./assets";

/** One trash row as the UI shows it; `asset` is the library entry as it was when deleted. */
export interface TrashItem {
  id: string;
  kind: TrashKind;
  /** Where the file lives (or lived) in the library; shown for "Remove from Ecru". */
  path: string;
  deletedAt: number;
  missing: boolean;
  asset: Asset | null;
}

/** app.db setting: days after which the trash empties itself on start; 0 or missing = never. */
export const SETTING_TRASH_DAYS = "trash.autoEmptyDays";
export const TRASH_DAYS = [0, 7, 14, 30, 90] as const;

const DAY = 24 * 60 * 60 * 1000;

/** Ids of entries older than `days` (none when `days` is 0). */
export function expired(items: TrashItem[], days: number, now: number): string[] {
  if (!(days > 0)) return [];
  return items.filter((i) => now - i.deletedAt >= days * DAY).map((i) => i.id);
}

/** Sample scenarios: moves done assets into the trash in memory. */
export function trashAssets(
  assets: Asset[],
  trash: TrashItem[],
  ids: string[],
  kind: TrashKind,
  now: number,
): { assets: Asset[]; trash: TrashItem[] } {
  const gone = new Set(ids);
  const moved: TrashItem[] = assets
    .filter((a) => gone.has(a.id))
    .map((a) => ({ id: a.id, kind, path: a.file.path, deletedAt: now, missing: false, asset: a }));
  return {
    assets: assets.filter((a) => !gone.has(a.id)),
    trash: [...moved, ...trash.filter((x) => !gone.has(x.id))],
  };
}

/** Assets back from the trash, in time order; entries without a snapshot just leave the trash. */
export function restoreAssets(
  assets: Asset[],
  trash: TrashItem[],
  ids: string[],
): { assets: Asset[]; trash: TrashItem[] } {
  const back = new Set(ids);
  const restored = trash.flatMap((x) => (back.has(x.id) && x.asset ? [x.asset] : []));
  return {
    assets: [...assets.filter((a) => !back.has(a.id)), ...restored].sort(
      (a, b) => a.createdAt - b.createdAt,
    ),
    trash: trash.filter((x) => !back.has(x.id)),
  };
}

/** The tag a character's images carry: its name, with spaces as "-" (router tags are one word). */
export const characterTag = (name: string): string =>
  name.trim().split(/\s+/).filter(Boolean).join("-");
