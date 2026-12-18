/** Plan card body of an `editor` step: the ops in words, the paid models and where it lands. */
import { useTranslation } from "react-i18next";
import type { TKey } from "../../i18n";
import type { PlanStep } from "./api";

type Op = Record<string, unknown> & { op: string };

export function EditorStepBody({ step }: { step: PlanStep }) {
  const { t } = useTranslation();
  const ops = (step.args.ops ?? []) as unknown as Op[];
  const line = (o: Op) => {
    const v = (k: string) => String(o[k] ?? "");
    if (o.op === "ai" && o.layer !== undefined)
      return t("chat.editor.op.rerun", { layer: v("layer") });
    if (o.op === "ai")
      return t("chat.editor.op.ai", {
        action: t(`editorAi.actions.${v("action")}` as TKey, { defaultValue: v("action") }),
      });
    return t(`chat.editor.op.${o.op}` as TKey, {
      by: v("by") === "part" ? v("part") : v("by"),
      text: v("text"),
      type: v("type"),
      layer: v("layer"),
      to: v("to"),
      defaultValue: o.op,
    });
  };
  return (
    <div className="plan-editor">
      {step.quote.modelName && (
        <div className="plan-model">
          <span className="t-mono">{step.quote.modelName}</span>
        </div>
      )}
      <ol className="t-meta fg-2">
        {ops.map((o, i) => (
          <li key={i}>
            {line(o)}
            {typeof o.prompt === "string" && o.prompt && (
              <span className="fg-3"> {t("chat.editor.prompt", { prompt: o.prompt })}</span>
            )}
          </li>
        ))}
      </ol>
      <p className="plan-reason t-meta fg-3">{t("chat.editor.openHint")}</p>
    </div>
  );
}
