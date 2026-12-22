import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Play, Wrench } from "lucide-react";
import { defaultValues, type Values } from "../../catalog/input";
import { estimateCost, formatUsd } from "../../catalog/price";
import type { CatalogModel, Task } from "../../catalog/types";
import {
  Button,
  EmptyState,
  Field,
  ModelSelect,
  Segmented,
  Textarea,
  toast,
} from "../../components";
import { intelSourceOpen, type JobRequest } from "../../core";
import type { Asset } from "../../data/assets";
import { offerKey } from "../../data/catalog";
import { PreflightError, awaitJob, live, toolError, useStudio } from "../../data/store";
import { navigate } from "../../shell/routes";
import { Advanced, Controls } from "../composer/controls";
import { modelChoices } from "../composer/options";
import { openOnboarding } from "../onboarding/state";
import { AssetPick, DropStage } from "./pick";
import { FitBox, Media, Stage, ToolShell, ratioOfAsset, useAsset } from "./stage";
import {
  accepts,
  inputKind,
  inputKinds,
  missingSlot,
  toolInput,
  toolSlots,
  type ToolSlot,
} from "./tools";

/** Catalog models whose task is a tool; `embedded` renders the form alone (Vector studio). */
export function ProviderTool({
  task,
  models,
  prefill,
  embedded,
  onResult,
}: {
  task: Task;
  models: CatalogModel[];
  prefill: { ids: string[] } | null;
  embedded?: boolean;
  onResult?: (a: Asset) => void;
}) {
  const { t } = useTranslation();
  const scenario = useStudio((s) => s.scenario);
  const project = useStudio((s) => s.project);
  const assets = useStudio((s) => s.assets);
  // Image and video models of one tool (upscalers) never share a list; the given file picks the side.
  const kinds = inputKinds(models);
  const [kind, setKind] = useState(() => {
    const given = assets.find((a) => a.id === prefill?.ids[0])?.kind;
    return kinds.find((k) => k === given) ?? kinds[0] ?? "image";
  });
  const shown = models.filter((x) => inputKind(x) === kind);
  const [offer, setOffer] = useState(shown[0] ? offerKey(shown[0]) : "");
  const m = shown.find((x) => offerKey(x) === offer) ?? shown[0];
  const slots = m ? toolSlots(m) : [];
  const [picks, setPicks] = useState<(string | null)[]>(() => {
    const ids = prefill?.ids ?? [];
    return slots.map((s, i) =>
      i === 0
        ? (ids.find(
            (x) => assets.find((a) => a.id === x)?.kind === (s.kind === "audio" ? "video" : s.kind),
          ) ?? null)
        : null,
    );
  });
  const [values, setValues] = useState<Values>({});
  const [prompt, setPrompt] = useState("");
  const [quoted, setQuoted] = useState<{ key: string; usd: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Asset | null>(null);
  const [view, setView] = useState<"input" | "result">("input");
  const main = useAsset(picks[0]);
  const input = m ? toolInput(m, picks, values, prompt) : {};
  const estimate = m ? (estimateCost(m, input, 1)?.totalUsd ?? null) : null;
  const inputKey = `${offer}|${JSON.stringify(input)}`;
  const quote = quoted?.key === inputKey ? quoted.usd : null;

  useEffect(() => {
    if (!m || scenario !== "live") return;
    let stale = false;
    const timer = setTimeout(() => {
      void live.quote(m, input).then((usd) => !stale && setQuoted({ key: inputKey, usd }));
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputKey, scenario]);

  if (!m) {
    return (
      <div className={embedded ? undefined : "tool-empty"}>
        <EmptyState
          icon={<Wrench />}
          title={t("tools.noModels")}
          body={t("tools.noProviderTools")}
          actions={
            <>
              <Button variant="primary" onClick={() => openOnboarding("providers")}>
                {t("onboarding.setUpProvider")}
              </Button>
              <Button variant="ghost" onClick={() => navigate("settings")}>
                {t("onboarding.openSettings")}
              </Button>
            </>
          }
        />
      </div>
    );
  }
  const price = quote ?? estimate;
  const missing = missingSlot(m, picks);
  const needsPrompt =
    m.promptField !== null &&
    m.promptField !== undefined &&
    m.required?.includes(m.promptField) &&
    !prompt.trim();

  const run = async () => {
    if (scenario !== "live") {
      toast({ tone: "info", title: t("tools.run"), description: t("prototype.notWired") });
      return;
    }
    const threads = toolSlots(m).flatMap((s, i) => {
      const id = picks[i];
      return id ? [{ sourceAssetId: id, role: "reference", slotField: s.field }] : [];
    });
    const req: JobRequest = {
      provider: m.provider,
      model: m.model,
      input,
      estimatedCostUsd: price,
      project,
      threads,
    };
    setBusy(true);
    setResult(null);
    try {
      const [id] = await live.run(req, 1, undefined, undefined, "tools");
      if (id) {
        const made = await awaitJob(id);
        setResult(made[0] ?? null);
        setView("result");
        if (made[0]) onResult?.(made[0]);
      }
    } catch (e) {
      toast({
        tone: "err",
        title: t(e instanceof PreflightError ? "composer.preflightFailed" : "tools.failed"),
        description: toolError(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const several = (k: ToolSlot["kind"]) =>
    new Set(slots.filter((s) => s.kind === k).map((s) => s.field)).size > 1;
  /** "Image"; the field's own words only when a model takes several of a kind (face, target, …). */
  const slotLabel = (s: ToolSlot) => {
    const name = several(s.kind)
      ? s.field
          .split(".")
          .slice(-1)[0]
          ?.replace(/_urls?$/, "")
          .replace(/_/g, " ")
      : t(`tools.kind.${s.kind}`);
    return s.index > 0 ? t("tools.slotN", { name, n: s.index + 1 }) : name;
  };
  const form = (
    <>
      {kinds.length > 1 && (
        <Segmented
          aria-label={t("tools.inputKind")}
          value={kind}
          onValueChange={(v) => {
            const next = models.find((x) => inputKind(x) === v);
            setKind(v as typeof kind);
            setOffer(next ? offerKey(next) : "");
            setValues({});
            setPicks([]);
          }}
          options={kinds.map((k) => ({ value: k, label: t(`tools.kind.${k}`) }))}
        />
      )}
      <Field label={t("tools.model")}>
        {(fid) => (
          <ModelSelect
            id={fid}
            aria-label={t("tools.model")}
            models={modelChoices(shown, t, task)}
            value={offerKey(m)}
            onValueChange={(v) => {
              setOffer(v);
              setValues({});
            }}
            onEloSource={() => void intelSourceOpen().catch(() => undefined)}
          />
        )}
      </Field>
      {slots.map((s, i) =>
        // A list field grows by one empty input at a time.
        s.index > 0 && !picks[i - 1] && !picks[i] ? null : (
          <Field
            key={`${s.field}-${s.index}`}
            label={slotLabel(s)}
            aux={s.required ? undefined : t("tools.optional")}
          >
            {() => (
              <AssetPick
                kind={s.kind === "audio" ? "sound" : s.kind}
                id={picks[i] ?? null}
                onChange={(x) => {
                  setPicks(slots.map((_, k) => (k === i ? x : (picks[k] ?? null))));
                  setView("input");
                }}
              />
            )}
          </Field>
        ),
      )}
      {m.promptField !== null && (
        <Field label={t("composer.prompt")}>
          {(fid) => (
            <Textarea id={fid} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          )}
        </Field>
      )}
      <Controls
        model={m}
        values={{ ...defaultValues(m), ...values }}
        onChange={(k, v) => setValues({ ...values, [k]: v })}
      />
      <Advanced model={m} values={values} onChange={(k, v) => setValues({ ...values, [k]: v })} />
      <div className="tool-actions">
        <Button
          variant="primary"
          icon={<Play />}
          loading={busy}
          disabled={busy || !!missing || needsPrompt}
          onClick={() => void run()}
        >
          {t("tools.run")}
        </Button>
        <span className="t-mono fg-2">
          {price === null
            ? t("tools.priceUnknown")
            : t(quote !== null ? "tools.priceQuote" : "tools.priceEstimate", {
                price: formatUsd(price),
              })}
        </span>
      </div>
    </>
  );
  if (embedded) return form;
  const kindOf = slots[0]?.kind === "audio" ? "sound" : (slots[0]?.kind ?? kind);
  const setMain = (id: string) => setPicks(slots.map((_, k) => (k ? (picks[k] ?? null) : id)));
  return (
    <ToolShell
      title={t(`tools.task.${task as "upscale"}.title`, { defaultValue: t(`tasks.${task}`) })}
      body={t(`tools.task.${task as "upscale"}.body`, { defaultValue: t("tools.providerBody") })}
      stage={
        <Stage
          input={
            main ? (
              <FitBox ratio={ratioOfAsset(main)}>
                <Media a={main} controls loop muted={false} />
              </FitBox>
            ) : (
              <DropStage kind={kindOf} onPick={([id]) => id && setMain(id)} />
            )
          }
          source={main}
          result={result}
          running={busy}
          view={view}
          onView={setView}
          onReuse={
            result && accepts(kindOf, result)
              ? (id) => {
                  setMain(id);
                  setResult(null);
                }
              : undefined
          }
        />
      }
    >
      {form}
    </ToolShell>
  );
}
