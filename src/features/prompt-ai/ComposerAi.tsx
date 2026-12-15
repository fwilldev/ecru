import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CornerDownLeft,
  Lightbulb,
  ListVideo,
  ScanText,
  Sparkles,
  Square,
  Undo2,
  WandSparkles,
  X,
} from "lucide-react";
import { Button, IconButton, Popover, Tooltip, toast } from "../../components";
import { findAsset } from "../../data/store";
import {
  TASKS,
  parsePromptSuggestions,
  parseShots,
  type AiAction,
  type AiContext,
  type PromptTask,
} from "../../prompt-ai/prompts";
import { aiState, choiceFor, loadAi, runAi, useAi } from "../../prompt-ai/state";
import { navigate } from "../../shell/routes";
import { inTauri } from "../../shell/window-controls";
import type { CatalogModel } from "../../catalog/types";
import { AiModelLine, TaskChoice } from "./TaskChoice";

type Kind = "enhance" | "describe" | "shots" | "suggest";

interface Props {
  prompt: string;
  modality: "image" | "video";
  model: CatalogModel | undefined;
  /** Composer task (`t2i`, `edit`, `i2v`, …); Suggest writes for it. */
  task: string;
  /** Filled reference slots; Describe uses the first image, Suggest too when its model reads images. */
  slotIds: (string | null)[];
  /** Chosen character: Suggest knows it and leaves its phrase to the Composer. */
  character?: { description: string; phrase?: string; outfit?: AiContext["outfit"] };
  onPrompt: (prompt: string) => void;
}

/** Tasks that build on an input image, where Suggest looks at the first reference. */
const FROM_IMAGE = new Set(["edit", "i2v", "r2v", "upscale"]);

interface Result {
  kind: Kind;
  text: string;
  state: "streaming" | "done" | "error";
  error?: string;
}

/** Prompt-AI actions under the Composer prompt: streamed result with replace / append / undo. */
export function useComposerAi({
  prompt,
  modality,
  model,
  task,
  slotIds,
  character,
  onPrompt,
}: Props) {
  const { t } = useTranslation();
  const [result, setResult] = useState<Result | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const loaded = useAi((s) => s.loaded);
  useEffect(() => {
    if (inTauri && !loaded) void loadAi().catch(() => undefined);
  }, [loaded]);

  const run = (kind: Kind) => {
    if (result?.state === "streaming") return;
    if (!inTauri) {
      toast({ tone: "info", title: t("promptAi.desktopOnly") });
      return;
    }
    const firstImage = slotIds.find((x) => x && findAsset(x)?.kind === "image") ?? undefined;
    let imageAssetId: string | undefined;
    if (kind === "describe") {
      imageAssetId = firstImage;
      if (!imageAssetId) {
        toast({ tone: "warn", title: t("promptAi.needImage") });
        return;
      }
    } else if (kind === "suggest") {
      if (!prompt.trim() && !character && !slotIds.some(Boolean)) {
        toast({ tone: "warn", title: t("promptAi.needIdea") });
        return;
      }
      // Only a model known to read images gets the picture; the rest work from the text context.
      const c = choiceFor("suggest");
      const vision = c && aiState().models[c.providerId]?.find((m) => m.id === c.model)?.vision;
      if (vision && FROM_IMAGE.has(task)) imageAssetId = firstImage;
    } else if (!prompt.trim()) {
      toast({ tone: "warn", title: t("promptAi.needPrompt") });
      return;
    }
    if (!choiceFor(kind)) {
      toast({
        tone: "warn",
        title: t("promptAi.noProvider"),
        description: t("promptAi.noProviderBody"),
      });
      return;
    }
    setUndo(null);
    setResult({ kind, text: "", state: "streaming" });
    cancel.current = runAi(
      kind as AiAction,
      {
        prompt,
        modality,
        model,
        imageAssetId,
        task,
        refs: slotIds.filter(Boolean).length,
        character: character?.description,
        phrase: character?.phrase,
        outfit: character?.outfit,
      },
      {
        onText: (text) => setResult({ kind, text, state: "streaming" }),
        onDone: (text) => setResult({ kind, text, state: "done" }),
        onError: (error) =>
          setResult({
            kind,
            text: "",
            state: "error",
            error: error === "noProvider" ? t("promptAi.noProviderBody") : error,
          }),
      },
    );
  };

  const accept = (text: string, mode: "replace" | "append") => {
    setUndo(prompt);
    onPrompt(mode === "replace" ? text : `${prompt.trim()}\n${text}`.trim());
    setResult(null);
  };

  const buttons = (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon={<Lightbulb />}
        loading={result?.kind === "suggest" && result.state === "streaming"}
        onClick={() => run("suggest")}
      >
        {t("promptAi.suggest")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<WandSparkles />}
        loading={result?.kind === "enhance" && result.state === "streaming"}
        onClick={() => run("enhance")}
      >
        {t("promptAi.enhance")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<ScanText />}
        loading={result?.kind === "describe" && result.state === "streaming"}
        onClick={() => run("describe")}
      >
        {t("promptAi.describe")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon={<ListVideo />}
        loading={result?.kind === "shots" && result.state === "streaming"}
        onClick={() => run("shots")}
      >
        {t("promptAi.shots")}
      </Button>
    </>
  );

  const shots = result?.kind === "shots" ? parseShots(result.text) : [];
  const ideas =
    result?.kind === "suggest" && result.state === "done"
      ? parsePromptSuggestions(result.text)
      : [];
  const panel =
    result || undo !== null ? (
      <div className="ai-result" aria-live="polite">
        {result ? (
          <>
            <div className="ai-result-head">
              <span className="t-label">{t(`promptAi.result.${result.kind}`)}</span>
              {result.state === "streaming" ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Square />}
                  onClick={() => cancel.current?.()}
                >
                  {t("promptAi.stop")}
                </Button>
              ) : (
                <IconButton
                  size="sm"
                  label={t("promptAi.discard")}
                  icon={<X />}
                  onClick={() => setResult(null)}
                />
              )}
            </div>
            {result.kind === "suggest" && (
              <AiModelLine task="suggest" label={t("promptAi.suggestModel")} />
            )}
            {result.state === "error" ? (
              <p className="ai-result-error t-meta">{result.error}</p>
            ) : result.kind === "suggest" ? (
              result.state === "streaming" ? (
                <div className="cs-ideas ai-ideas" aria-busy>
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="cs-idea skeleton" />
                  ))}
                </div>
              ) : ideas.length ? (
                <div className="cs-ideas ai-ideas">
                  {ideas.map((s, i) => (
                    <button
                      key={i}
                      type="button"
                      className="cs-idea"
                      onClick={() => accept(s, "replace")}
                    >
                      <span className="t-meta fg-2">{s}</span>
                      <span className="cs-idea-use t-label">{t("promptAi.useSuggestion")}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="t-meta fg-3">
                  {t(result.text ? "promptAi.unparsed" : "promptAi.empty")}
                </p>
              )
            ) : result.kind === "shots" && result.state === "done" && shots.length ? (
              <ol className="ai-shots">
                {shots.map((s, i) => (
                  <li key={i}>
                    <span className="t-meta">{s}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<CornerDownLeft />}
                      onClick={() => accept(s, "replace")}
                    >
                      {t("promptAi.useShot")}
                    </Button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="ai-result-text t-meta">
                {result.text || t("promptAi.streaming")}
                {result.state === "streaming" && <span className="ai-caret" aria-hidden />}
              </p>
            )}
            {result.state === "done" && result.text && result.kind !== "suggest" && (
              <div className="ai-result-actions">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Check />}
                  onClick={() => accept(result.text, "replace")}
                >
                  {t("promptAi.replace")}
                </Button>
                <Button size="sm" onClick={() => accept(result.text, "append")}>
                  {t("promptAi.append")}
                </Button>
              </div>
            )}
            {result.state === "done" && !result.text && result.kind !== "suggest" && (
              <p className="t-meta fg-3">{t("promptAi.empty")}</p>
            )}
          </>
        ) : (
          <div className="ai-result-head">
            <span className="t-meta fg-2">{t("promptAi.replaced")}</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Undo2 />}
              onClick={() => {
                if (undo !== null) onPrompt(undo);
                setUndo(null);
              }}
            >
              {t("promptAi.undo")}
            </Button>
          </div>
        )}
      </div>
    ) : null;

  return { buttons, panel, busy: result?.state === "streaming" };
}

/** Chip next to the prompt label: current model per task, with a quick switcher. */
export function AiSwitcher({ task }: { task: PromptTask }) {
  const { t } = useTranslation();
  const choices = useAi((s) => s.choices);
  const providers = useAi((s) => s.providers);
  const listed = useAi((s) => s.models);
  const choice = choiceFor(task, { choices, providers, models: listed });
  return (
    <Popover
      align="end"
      className="ai-switcher"
      trigger={
        <button type="button" className="prompt-llm t-mono" aria-label={t("promptAi.switcher")}>
          <Sparkles aria-hidden />
          {choice?.model || t("promptAi.noProviderShort")}
        </button>
      }
    >
      <div className="ai-switcher-body">
        {TASKS.filter((x) => x !== "character" && x !== "chat-title").map((x) => (
          <div key={x} className="ai-switcher-row">
            <span className="t-label">{t(`promptAi.task.${x}`)}</span>
            <TaskChoice task={x} compact />
          </div>
        ))}
        <Tooltip content={t("promptAi.settingsHint")}>
          <Button size="sm" variant="ghost" onClick={() => navigate("settings")}>
            {t("promptAi.openSettings")}
          </Button>
        </Tooltip>
      </div>
    </Popover>
  );
}
