import { useSyncExternalStore } from "react";
import type { MarkKind } from "./model-marks";

/** A model list row whose card was asked for (right click → Details in any model list). */
export interface ModelDetailsRequest {
  kind: MarkKind;
  /** The row's value: a model or offer id (media), the provider's model id (text). */
  value: string;
  name: string;
}

let current: ModelDetailsRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Opens the model card; the app-wide host (`ModelDetailsHost`) loads the data and shows it. */
export function openModelDetails(req: ModelDetailsRequest) {
  current = req;
  emit();
}

export function closeModelDetails() {
  current = null;
  emit();
}

export const useModelDetailsRequest = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
