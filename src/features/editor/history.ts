/** Undo/redo stack. Edits that share a `key` (one slider drag) collapse into one step until `seal`. */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  key: string | null;
}

const LIMIT = 200;

export const history = <T>(present: T): History<T> => ({
  past: [],
  present,
  future: [],
  key: null,
});

export function edit<T>(h: History<T>, next: T, key: string | null = null): History<T> {
  if (key !== null && key === h.key) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [], key };
}

export const seal = <T>(h: History<T>): History<T> => (h.key === null ? h : { ...h, key: null });

export function undo<T>(h: History<T>): History<T> {
  const prev = h.past.at(-1);
  if (prev === undefined) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], key: null };
}

export function redo<T>(h: History<T>): History<T> {
  const [next, ...rest] = h.future;
  if (next === undefined) return h;
  return { past: [...h.past, h.present], present: next, future: rest, key: null };
}
