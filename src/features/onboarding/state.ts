import { useSyncExternalStore } from "react";
import type { ProviderInfo, RecommendScope } from "../../core";
import { isLocal } from "../settings/local-status";

/** app.db; `true` once onboarding was finished or skipped. */
export const SETTING_ONBOARDING_DONE = "onboarding.done";

export const STEPS = ["welcome", "providers", "promptAi", "local", "content", "done"] as const;
export type Step = (typeof STEPS)[number];

/**
 * First start: show onboarding unless it was finished or skipped before. Existing users who already
 * stored a key skip it and are marked done, so it never appears for them later either.
 */
export function firstRun(
  settings: Record<string, string>,
  providers: ProviderInfo[],
): "show" | "skip" | "markDone" {
  if (settings[SETTING_ONBOARDING_DONE] === "true") return "skip";
  if (providers.some((p) => p.keys.some((k) => k.set && !k.optional))) return "markDone";
  return "show";
}

export const nextStep = (s: Step): Step | null => STEPS[STEPS.indexOf(s) + 1] ?? null;
export const prevStep = (s: Step): Step | null => STEPS[STEPS.indexOf(s) - 1] ?? null;

/**
 * "Recommended": the provider supports Ecru through a partner link, i.e. `config/affiliates.yaml`
 * has its id and the package is an affiliate one (the core resolves both into `signup.affiliate`).
 * `scope` is where the badge shows: "media" (Settings › Providers, onboarding) or "text" (Prompt
 * AI); `recommend_in` in affiliates.yaml can limit it to one of them.
 */
export const isRecommended = (p: ProviderInfo, scope: RecommendScope) =>
  !!p.signup?.affiliate && (p.signup.recommendIn?.includes(scope) ?? true);

/** Recommended providers first, the rest keep their order (Settings › Providers). */
export const recommendedFirst = (providers: ProviderInfo[], scope: RecommendScope = "media") =>
  [...providers].sort((a, b) => Number(isRecommended(b, scope)) - Number(isRecommended(a, scope)));

/**
 * Provider search: case-insensitive substring on name, id, capabilities and a few tags ("lora",
 * "training", "text", "local", the content label, "recommended"). Order is left to the caller.
 */
export function providerMatches(p: ProviderInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const tags = [
    p.name,
    p.id,
    ...p.capabilities,
    p.content ?? "",
    p.lora ? "lora" : "",
    p.training ? "training lora" : "",
    p.llm ? "text" : "",
    isLocal(p) ? "local" : "",
    isRecommended(p, "media") ? "recommended" : "",
  ];
  return tags.some((s) => s.toLowerCase().includes(q));
}

/**
 * Providers in onboarding: recommended ones first, then the required ones, then the rest, each
 * group alphabetically by name. Model order and prices never see partner status (tested).
 */
export function onboardingOrder(providers: ProviderInfo[]): ProviderInfo[] {
  return providers
    .filter((p) => p.auth === "key" && !p.errors.length && !p.devOnly)
    .sort(
      (a, b) =>
        Number(isRecommended(b, "media")) - Number(isRecommended(a, "media")) ||
        Number(!!b.required) - Number(!!a.required) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.id.localeCompare(b.id),
    );
}

interface State {
  open: boolean;
  step: Step;
}

let state: State = { open: false, step: "welcome" };
const listeners = new Set<() => void>();
const emit = (next: State) => {
  state = next;
  listeners.forEach((l) => l());
};

export const openOnboarding = (step: Step = "welcome") => emit({ open: true, step });
export const goToStep = (step: Step) => emit({ ...state, step });
export const closeOnboarding = () => emit({ ...state, open: false });

export const useOnboarding = () =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
