import { useTranslation } from "react-i18next";
import { RotateCcw } from "lucide-react";
import { IconButton, ModelPicker, Segmented } from "../../components";
import { catalogOf, offersFor, useStudio } from "../../data/store";
import { modelOptions } from "../composer/options";
import type { ChatQuality, PlanTask } from "./api";
import { catalogTask, taskModality, type ModelPref } from "./state";

const PIN_TASKS: PlanTask[] = [
  "text-to-image",
  "image-to-image",
  "text-to-video",
  "image-to-video",
];
const AUTO = "auto";

/** Quality preference, pinned models per task and the remembered model swaps of a chat. */
export function ChatSettings({
  quality,
  pinned,
  prefs,
  disabled,
  onQuality,
  onPinned,
  onResetPref,
}: {
  quality: ChatQuality;
  pinned: Record<string, string>;
  prefs: Record<string, ModelPref>;
  disabled: boolean;
  onQuality: (q: ChatQuality) => void;
  onPinned: (p: Record<string, string>) => void;
  onResetPref: (task: string) => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const pin = (task: string, model: string | null) => {
    const rest = Object.fromEntries(Object.entries(pinned).filter(([k]) => k !== task));
    onPinned(model ? { ...rest, [task]: model } : rest);
  };
  return (
    <div className="chat-settings-body">
      <p className="t-panel">{t("chat.settings.title")}</p>
      {disabled && <p className="t-meta fg-3">{t("chat.settings.startFirst")}</p>}
      <div className="chat-settings-stack">
        <span className="t-label">{t("chat.settings.quality")}</span>
        <Segmented
          aria-label={t("chat.settings.quality")}
          value={quality}
          onValueChange={(v) => !disabled && onQuality(v as ChatQuality)}
          options={(["quality", "balanced", "cheap"] as const).map((q) => ({
            value: q,
            label: t(`chat.quality.${q}`),
          }))}
        />
      </div>
      <span className="t-label">{t("chat.settings.models")}</span>
      {PIN_TASKS.map((task) => {
        const ct = catalogTask(task);
        const models = modelOptions(offersFor(catalog, taskModality(task), ct), ct, t);
        const value = pinned[task];
        const current = models.find((m) => m.providers.some((p) => p.id === value));
        return (
          <div key={task} className="chat-pin">
            <div className="chat-settings-row">
              <span className="t-meta">{t(`chat.task.${task}`)}</span>
              <Segmented
                mono
                aria-label={t("chat.settings.pinFor", { task: t(`chat.task.${task}`) })}
                value={value ? "fixed" : AUTO}
                onValueChange={(v) =>
                  !disabled && pin(task, v === AUTO ? null : (models[0]?.providers[0]?.id ?? null))
                }
                options={[
                  { value: AUTO, label: t("chat.settings.auto") },
                  { value: "fixed", label: t("chat.settings.fixed") },
                ]}
              />
            </div>
            {value && (
              <ModelPicker
                models={models}
                value={current?.id}
                provider={value}
                onValueChange={(id) => {
                  const m = models.find((x) => x.id === id);
                  if (m?.providers[0]) pin(task, m.providers[0].id);
                }}
                onProviderChange={(id) => pin(task, id)}
                state={models.length ? "ready" : "empty"}
              />
            )}
          </div>
        );
      })}
      <span className="t-label">{t("chat.settings.prefs")}</span>
      {Object.keys(prefs).length === 0 ? (
        <p className="t-meta fg-3">{t("chat.settings.noPrefs")}</p>
      ) : (
        Object.entries(prefs).map(([task, p]) => (
          <div key={task} className="chat-settings-row chat-pref">
            <span className="t-meta">
              {t("chat.settings.pref", {
                task: t(`chat.task.${task}`, task),
                model: p.model,
                over: p.over,
              })}
            </span>
            <IconButton
              size="sm"
              label={t("chat.settings.resetPref")}
              icon={<RotateCcw />}
              onClick={() => onResetPref(task)}
            />
          </div>
        ))
      )}
    </div>
  );
}
