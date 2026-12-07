import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Eye, Search, Settings } from "lucide-react";
import { Command } from "cmdk";
import { Popover as P } from "radix-ui";
import { Button, Select, Tag, modelFilter, toast } from "../../components";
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

/**
 * Compact "label: model · provider" line with a searchable picker over every provider with a key.
 * Saves the task choice, so Settings › Prompt AI shows the same.
 */
export function AiModelLine({ task, label }: { task: PromptTask; label: string }) {
  const { t } = useTranslation();
  const providers = useAi((s) => s.providers);
  const choices = useAi((s) => s.choices);
  const listed = useAi((s) => s.models);
  const loaded = useAi((s) => s.loaded);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const choice = choiceFor(task, { choices, providers, models: listed });
  const ready = providers.filter((p) => p.keySet);

  useEffect(() => {
    if (inTauri && !aiState().loaded) void loadAi().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!open) return;
    for (const p of aiState().providers)
      if (p.keySet && !aiState().models[p.id])
        loadModels(p.id).catch(() => setFailed((f) => ({ ...f, [p.id]: true })));
  }, [open]);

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
  const model = listed[choice.providerId]?.find((m) => m.id === choice.model);
  const pick = (providerId: string, id: string) => {
    setOpen(false);
    setChoice(task, providerId, id).catch((e: unknown) =>
      toast({ tone: "err", title: t("promptAi.saveFailed"), description: String(e) }),
    );
  };

  return (
    <div className="ai-line t-meta">
      <span className="fg-3">{label}</span>
      <P.Root open={open} onOpenChange={setOpen}>
        <P.Trigger className="ai-line-trigger" aria-label={t("characters.aiPick")}>
          <span className="t-mono">{model?.name ?? choice.model}</span>
          <span className="fg-3">{provider?.name ?? choice.providerId}</span>
          <ChevronDown aria-hidden />
        </P.Trigger>
        <P.Portal>
          <P.Content
            className="popover cmd-popover char-model-pop"
            sideOffset={4}
            align="start"
            collisionPadding={8}
            style={{ padding: 0 }}
          >
            <Command className="cmd" loop filter={modelFilter}>
              <div className="cmd-input">
                <Search aria-hidden />
                <Command.Input placeholder={t("picker.search")} />
              </div>
              <Command.List className="cmd-list">
                <Command.Empty className="cmd-empty">{t("picker.noMatch")}</Command.Empty>
                {ready.map((p) => (
                  <Command.Group key={p.id} heading={p.name}>
                    {!listed[p.id] && (
                      <Command.Loading>
                        <span className="cmd-empty">
                          {t(failed[p.id] ? "promptAi.modelsFailed" : "characters.aiLoading")}
                        </span>
                      </Command.Loading>
                    )}
                    {(listed[p.id] ?? []).map((m) => (
                      <Command.Item
                        key={m.id}
                        value={`${p.id}|${m.id}`}
                        keywords={[m.name, m.id, p.name]}
                        className="menu-item"
                        onSelect={() => pick(p.id, m.id)}
                      >
                        <span className="menu-check">
                          {choice.providerId === p.id && choice.model === m.id && (
                            <Check aria-hidden />
                          )}
                        </span>
                        <span className="ai-model-opt">
                          {m.name}
                          {m.id === RECOMMENDED_MODEL && <Tag>{t("promptAi.recommended")}</Tag>}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                ))}
              </Command.List>
            </Command>
          </P.Content>
        </P.Portal>
      </P.Root>
    </div>
  );
}
