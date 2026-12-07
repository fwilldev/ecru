import { useState } from "react";

/** Matches the `.stagger` CSS rules: later items appear without delay. */
export const STAGGER_MAX = 8;

/** Items created this recently count as just submitted and may animate in once. */
export const FRESH_MS = 2000;

/**
 * True when the item was created moments ago. Evaluated once per mount, so rows that are
 * recycled while scrolling or panning (older than FRESH_MS) never animate.
 */
export function useFresh(createdAt: number): boolean {
  const [fresh] = useState(() => Date.now() - createdAt < FRESH_MS);
  return fresh;
}

const finishedAt = new Map<string, number>();

/** Live jobs finish as new library assets with new ids; mark them so their cards still highlight. */
export function markFinished(ids: string[]) {
  const now = Date.now();
  for (const id of ids) finishedAt.set(id, now);
}

/**
 * The status a job just settled into after "running" (while mounted, or via `markFinished`), until
 * `clear` is called on animation end. Null for items that mount already settled.
 */
export function useSettled<S extends string>(id: string, status: S): [S | null, () => void] {
  const [prev, setPrev] = useState(status);
  const [settled, setSettled] = useState<S | null>(() =>
    Date.now() - (finishedAt.get(id) ?? -Infinity) < FRESH_MS ? status : null,
  );
  if (prev !== status) {
    setPrev(status);
    setSettled(prev === "running" ? status : null);
  }
  return [settled, () => setSettled(null)];
}
