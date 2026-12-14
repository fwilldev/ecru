import type { Slot } from "../../data/store";

export interface PastePlan {
  /** Files that go into a free slot, in paste order. */
  fills: { index: number; file: File }[];
  /** Media files that found no free slot of their kind. */
  left: number;
}

/**
 * Assigns pasted images/videos to the free reference slots, in order. Images go to image slots
 * (never the mask), videos to video slots; other files are ignored.
 */
export function planPaste(slots: Slot[], filled: (string | null)[], files: File[]): PastePlan {
  const free = slots
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => s.role !== "mask" && !filled[i]);
  const fills: PastePlan["fills"] = [];
  let left = 0;
  for (const file of files) {
    const video = file.type.startsWith("video/");
    if (!video && !file.type.startsWith("image/")) continue;
    const at = free.findIndex(({ s }) => (s.role === "video") === video);
    if (at < 0) {
      left++;
      continue;
    }
    const [slot] = free.splice(at, 1);
    if (slot) fills.push({ index: slot.i, file });
  }
  return { fills, left };
}
