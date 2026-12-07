import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye } from "lucide-react";
import { Select, Tag, toast } from "../../components";
import type { PromptTask } from "../../prompt-ai/prompts";
import {
  RECOMMENDED_MODEL,
  choiceFor,
  loadModels,
  setChoice,
  suggestedModel,
  useAi,
} from "../../prompt-ai/state";

/** Provider + model for one prompt-AI task (Settings › Prompt AI and the Composer's quick switcher). */
export function TaskChoice({ task, compact }: { task: PromptTask; compact?: boolean }) {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  const choices = useAi((s) => s.choices);
  // Computed outside the selector: a fresh object per call would make the store re-render forever.
  const listed = useAi((s) => s.models);
  const choice = choiceFor(task, { choices, providers, models: listed });
  const models = useAi((s) => (choice ? s.models[choice.providerId] : undefined));
  const [error, setError] = useState<string | null>(null);
  const providerId = choice?.providerId;

  useEffect(() => {
    if (!providerId || models) return;
    loadModels(providerId).then(
      () => setError(null),
      (e: unknown) => setError(String(e)),
    );
  }, [providerId, models]);

  const save = (providerId: string, model: string) =>
    setChoice(task, providerId, model).catch((e: unknown) =>
      toast({ tone: "err", title: t("promptAi.saveFailed"), description: String(e) }),
    );

  const ready = providers.filter((p) => p.keySet);
  const current = models?.find((m) => m.id === choice?.model);
  const modelOptions = [
    ...(choice && !current ? [{ value: choice.model, label: choice.model }] : []),
    ...(models ?? []).map((m) => ({
      value: m.id,
      label: (
        <span className="ai-model-opt">
          {m.name}
          {m.vision && <Eye aria-label={t("promptAi.vision")} />}
          {m.id === RECOMMENDED_MODEL && <Tag>{t("promptAi.recommended")}</Tag>}
        </span>
      ),
    })),
  ];

  return (
    <div className={compact ? "ai-choice is-compact" : "ai-choice"}>
      <Select
        compact
        aria-label={t("promptAi.provider")}
        value={choice?.providerId}
        placeholder={t("promptAi.noProviderShort")}
        options={ready.map((p) => ({ value: p.id, label: p.name }))}
        onValueChange={(id) => {
          const p = providers.find((x) => x.id === id);
          if (p) void save(id, suggestedModel(task, p, listed[id]));
        }}
      />
      <Select
        compact
        aria-label={t("promptAi.model")}
        value={choice?.model || undefined}
        placeholder={t(error ? "promptAi.modelsFailed" : "promptAi.pickModel")}
        disabled={!choice}
        options={modelOptions}
        onValueChange={(model) => choice && void save(choice.providerId, model)}
      />
      {task === "describe" && current && current.vision === false && (
        <span className="t-meta warn-text">{t("promptAi.notVision")}</span>
      )}
    </div>
  );
}
