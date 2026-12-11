import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Shuffle, Square, WandSparkles } from "lucide-react";
import { Button, Dialog, Textarea, toast } from "../../components";
import { actions, findAsset, recreateParts, useStudio } from "../../data/store";
import { diffWords, isRecreatable } from "../../data/recreate";
import { choiceFor, loadAi, runAi, useAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { AiModelLine } from "./TaskChoice";

/** Recreate and Edit prompt side by side, for every place an asset is open. */
export function RecreateActions({
  id,
  size,
  onDone,
}: {
  id: string;
  size?: "sm";
  /** Closes the surrounding overlay before the Studio opens. */
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const a = useStudio((s) => s.assets.find((x) => x.id === id));
  if (!a || !isRecreatable(a)) return null;
  return (
    <>
      <Button
        size={size}
        variant={size ? "ghost" : undefined}
        icon={<Shuffle />}
        onClick={() => {
          onDone?.();
          actions.recreate(id);
        }}
      >
        {t("actions.recreate")}
      </Button>
      <Button
        size={size}
        variant={size ? "ghost" : undefined}
        icon={<Pencil />}
        onClick={() => {
          onDone?.();
          actions.openEditPrompt(id);
        }}
      >
        {t("actions.editPrompt")}
      </Button>
    </>
  );
}

export function EditPromptHost() {
  const id = useStudio((s) => s.editingPrompt);
  return id ? <EditPromptDialog id={id} /> : null;
}

interface Result {
  text: string;
  state: "streaming" | "done" | "error";
  error?: string;
}

function EditPromptDialog({ id }: { id: string }) {
  const { t } = useTranslation();
  const a = findAsset(id);
  const [original] = useState(() => (a ? recreateParts(a).text : ""));
  const [change, setChange] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const cancel = useRef<() => void>(undefined);
  const loaded = useAi((s) => s.loaded);
  useEffect(() => {
    if (inTauri && !loaded) void loadAi().catch(() => undefined);
  }, [loaded]);
  useEffect(() => () => cancel.current?.(), []);
  if (!a) return null;

  const close = () => {
    cancel.current?.();
    actions.closeEditPrompt();
  };
  const rewrite = () => {
    if (!inTauri) return void toast({ tone: "info", title: t("promptAi.desktopOnly") });
    if (!choiceFor("edit-prompt"))
      return void toast({
        tone: "warn",
        title: t("promptAi.noProvider"),
        description: t("promptAi.noProviderBody"),
      });
    setResult({ text: "", state: "streaming" });
    cancel.current = runAi(
      "edit-prompt",
      { prompt: original, modality: a.kind === "video" ? "video" : "image", change },
      {
        onText: (text) => setResult({ text, state: "streaming" }),
        onDone: (text) => setResult({ text, state: "done" }),
        onError: (error) =>
          setResult({
            text: "",
            state: "error",
            error: error === "noProvider" ? t("promptAi.noProviderBody") : error,
          }),
      },
    );
  };

  const streaming = result?.state === "streaming";
  const done = result?.state === "done" && !!result.text;
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => !o && close()}
      title={t("editPrompt.title")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={<Shuffle />}
            disabled={!done}
            onClick={() => {
              actions.closeEditPrompt();
              actions.recreate(id, result?.text);
            }}
          >
            {t("editPrompt.recreate")}
          </Button>
        </>
      }
    >
      <div className="edit-prompt">
        <details>
          <summary className="t-label">{t("editPrompt.original")}</summary>
          <p className="ai-result-text t-meta">{original}</p>
        </details>
        <Textarea
          aria-label={t("editPrompt.change")}
          placeholder={t("editPrompt.placeholder")}
          value={change}
          readOnly={streaming}
          onChange={(e) => setChange(e.target.value)}
        />
        <div className="ai-line">
          <AiModelLine task="edit-prompt" label={t("editPrompt.model")} />
          {streaming ? (
            <Button size="sm" icon={<Square />} onClick={() => cancel.current?.()}>
              {t("promptAi.stop")}
            </Button>
          ) : (
            <Button
              size="sm"
              icon={<WandSparkles />}
              disabled={!change.trim() || !original.trim()}
              onClick={rewrite}
            >
              {t("editPrompt.rewrite")}
            </Button>
          )}
        </div>
        {result && (
          <div className="ai-result" aria-live="polite">
            <span className="t-label">{t("editPrompt.result")}</span>
            {result.state === "error" ? (
              <p className="ai-result-error t-meta">{result.error}</p>
            ) : done ? (
              <>
                <p className="ai-result-text edit-prompt-diff t-meta">
                  {diffWords(original, result.text).map((p, i) =>
                    p.kind === "add" ? (
                      <ins key={i}>{p.text}</ins>
                    ) : p.kind === "del" ? (
                      <del key={i}>{p.text}</del>
                    ) : (
                      <span key={i}>{p.text}</span>
                    ),
                  )}
                </p>
                {result.text.trim() === original.trim() && (
                  <p className="t-meta fg-3">{t("editPrompt.unchanged")}</p>
                )}
              </>
            ) : (
              <p className="ai-result-text t-meta">
                {result.text || t("promptAi.streaming")}
                {streaming && <span className="ai-caret" aria-hidden />}
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
