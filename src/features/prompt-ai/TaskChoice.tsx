import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Settings } from "lucide-react";
import { Button, TextModelPicker, toast } from "../../components";
import { intelSourceOpen } from "../../core";
import type { PromptTask } from "../../prompt-ai/prompts";
import {
  RECOMMENDED_MODEL,
  aiState,
  choiceFor,
  loadAi,
  loadModels,
  setChoice,
  suggestedModel,
  useAi,
} from "../../prompt-ai/state";
import { navigate } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";

/** A prompt-AI task's provider and model with what the shared text-model picker needs to change them. */
function useTaskChoice(task: PromptTask) {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  const choices = useAi((s) => s.choices);
  // Computed outside the selector: a fresh object per call would make the store re-render forever.
  const listed = useAi((s) => s.models);
  const choice = choiceFor(task, { choices, providers, models: listed });
  const [failed, setFailed] = useState<string | null>(null);
  const providerId = choice?.providerId;
  const loaded = !!providerId && !!listed[providerId];

  useEffect(() => {
    if (!providerId || loaded) return;
    loadModels(providerId).then(
      () => setFailed(null),
      () => setFailed(providerId),
    );
  }, [providerId, loaded]);

  const save = (providerId: string, model: string) =>
    void setChoice(task, providerId, model).catch((e: unknown) =>
      toast({ tone: "err", title: t("promptAi.saveFailed"), description: String(e) }),
    );

  return {
    choice,
    providers,
    current: providerId ? listed[providerId]?.find((m) => m.id === choice.model) : undefined,
    picker: {
      providers: providers.filter((p) => p.keySet),
      models: listed,
      value: choice,
      recommended: RECOMMENDED_MODEL,
      error: failed === providerId && !loaded ? t("promptAi.modelsFailed") : undefined,
      onChange: (v: { providerId: string; model: string }) => save(v.providerId, v.model),
      onProviderChange: (id: string) => {
        const p = providers.find((x) => x.id === id);
        if (p) save(id, suggestedModel(task, p, listed[id]));
      },
    },
  };
}

/** Provider + model for one prompt-AI task (Settings › Prompt AI and the Composer's quick switcher). */
export function TaskChoice({ task, compact }: { task: PromptTask; compact?: boolean }) {
  const { t } = useTranslation();
  const { current, picker } = useTaskChoice(task);
  return (
    <div className={compact ? "ai-choice is-compact" : "ai-choice"}>
      <TextModelPicker
        onCapsSource={() => void intelSourceOpen("models.dev").catch(() => undefined)}
        {...picker}
        compact
        aria-label={t("promptAi.model")}
        placeholder={t(picker.providers.length ? "promptAi.pickModel" : "promptAi.noProviderShort")}
      />
      {task === "describe" && current && current.vision === false && (
        <span className="t-meta warn-text">{t("promptAi.notVision")}</span>
      )}
    </div>
  );
}

/**
 * Compact "label: model · provider" line opening the shared text-model picker. Saves the task
 * choice, so Settings › Prompt AI shows the same.
 */
export function AiModelLine({ task, label }: { task: PromptTask; label: string }) {
  const { t } = useTranslation();
  const loaded = useAi((s) => s.loaded);
  const { choice, providers, current, picker } = useTaskChoice(task);

  useEffect(() => {
    if (inTauri && !aiState().loaded) void loadAi().catch(() => undefined);
  }, []);

  if (!inTauri || !loaded) return null;
  if (!choice)
    return (
      <div className="ai-line t-meta">
        <span className="warn-text">{t("characters.aiNone")}</span>
        <Button size="sm" variant="ghost" icon={<Settings />} onClick={() => navigate("settings")}>
          {t("characters.aiSetup")}
        </Button>
      </div>
    );

  const provider = providers.find((p) => p.id === choice.providerId);
  return (
    <div className="ai-line t-meta">
      <span className="fg-3">{label}</span>
      <TextModelPicker
        onCapsSource={() => void intelSourceOpen("models.dev").catch(() => undefined)}
        {...picker}
        aria-label={t("characters.aiPick")}
        trigger={
          <button type="button" className="ai-line-trigger" aria-label={t("characters.aiPick")}>
            <span className="t-mono">{current?.name ?? choice.model}</span>
            <span className="fg-3">{provider?.name ?? choice.providerId}</span>
            <ChevronDown aria-hidden />
          </button>
        }
      />
    </div>
  );
}
