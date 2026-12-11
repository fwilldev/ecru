import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Play } from "lucide-react";
import {
  Badge,
  Button,
  Input,
  PanelHeader,
  ScrollArea,
  Select,
  StatusDot,
  toast,
} from "../../components";
import { formatUsd } from "../../catalog/price";
import { onChainEvent, type ChainRun } from "../../core";
import type { ChatPlan } from "../chat/api";
import { templatePlan, templateRun, type Template } from "./api";
import { initialValues, varsFrom, type SlotValues } from "./preview";
import { useTemplateStore } from "./store";
import { AssetField, ColorField, Labeled, PreviewBox } from "./TemplateEditor";

/** Runs a template without the LLM: a form from its slots, live preview, estimate, Run. */
export function UseTemplate({ template, onClose }: { template: Template; onClose: () => void }) {
  const { t } = useTranslation();
  const { brands } = useTemplateStore();
  const [values, setValues] = useState<SlotValues>(() => initialValues(template.slots));
  const [brand, setBrand] = useState<string | null>(template.brand_id);
  const [plan, setPlan] = useState<ChatPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [run, setRun] = useState<ChainRun | null>(null);
  const [starting, setStarting] = useState(false);
  const vars = varsFrom(template.slots, values);
  const key = JSON.stringify([vars, brand]);
  const set = (k: string, v: string[]) => setValues((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    const timer = setTimeout(() => {
      templatePlan({ template: template.id, brand, vars }).then(
        (p) => {
          setPlan(p);
          setProblem(p.estimate.problem);
        },
        (e: unknown) => {
          setPlan(null);
          setProblem(String(e));
        },
      );
    }, 450);
    return () => clearTimeout(timer);
    // `key` stands for the values and the brand kit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, template.id]);

  useEffect(() => {
    if (!run) return;
    const off = onChainEvent((r) => r.id === run.id && setRun(r));
    return () => void off.then((u) => u());
  }, [run?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => {
    setStarting(true);
    templateRun({ template: template.id, brand, vars })
      .then(setRun, (e: unknown) =>
        toast({ tone: "err", title: t("templates.runFailed"), description: String(e) }),
      )
      .finally(() => setStarting(false));
  };

  const est = plan?.estimate;
  const total = !est
    ? null
    : est.totalUsd === 0 && !est.unknown
      ? t("templates.free")
      : est.lowerBound || est.unknown
        ? t("templates.atLeast", { usd: formatUsd(est.totalUsd) })
        : formatUsd(est.totalUsd);
  const done = run?.states.filter((s) => s.state === "done").length ?? 0;

  return (
    <div className="page tpl-page">
      <PanelHeader
        title={template.name}
        meta={t("templates.use")}
        actions={
          <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onClose}>
            {t("templates.back")}
          </Button>
        }
      />
      <div className="tpl-split">
        <ScrollArea className="tpl-form">
          <div className="tpl-form-body">
            {template.description && <p className="t-meta fg-2">{template.description}</p>}
            {template.slots.map((s) => {
              const label = s.required
                ? t("templates.requiredLabel", { label: s.label || s.key })
                : s.label || s.key;
              const v = values[s.key] ?? [];
              if (s.type === "image" || s.type === "video")
                return (
                  <AssetField
                    key={s.key}
                    label={label}
                    kind={s.type}
                    ids={v}
                    multiple
                    onChange={(ids) => set(s.key, ids)}
                  />
                );
              if (s.type === "choice")
                return (
                  <Labeled key={s.key} label={label}>
                    <Select
                      compact
                      aria-label={label}
                      value={v[0]}
                      options={(s.choices ?? []).map((c) => ({ value: c, label: c }))}
                      onValueChange={(c) => set(s.key, [c])}
                    />
                  </Labeled>
                );
              if (s.type === "color")
                return (
                  <ColorField
                    key={s.key}
                    label={label}
                    value={v[0]}
                    onChange={(c) => set(s.key, c ? [c] : [])}
                  />
                );
              return (
                <Labeled key={s.key} wide label={label}>
                  <Input
                    aria-label={label}
                    value={v[0] ?? ""}
                    maxLength={500}
                    onChange={(e) => set(s.key, [e.target.value])}
                  />
                </Labeled>
              );
            })}
            <p className="t-meta fg-3">{t("templates.batchHint")}</p>
            <Labeled label={t("templates.brand")}>
              <Select
                compact
                aria-label={t("templates.brand")}
                value={brand ?? "none"}
                options={[
                  { value: "none", label: t("templates.noBrand") },
                  ...brands.map((b) => ({ value: b.id, label: b.name })),
                ]}
                onValueChange={(b) => setBrand(b === "none" ? null : b)}
              />
            </Labeled>
            <div className="tpl-run">
              <span className="t-label fg-3">{t("templates.estimate")}</span>
              <span className="t-mono">{total ?? "–"}</span>
              {plan && plan.steps.length > 1 && (
                <Badge>{t("templates.steps", { count: plan.steps.length })}</Badge>
              )}
              <Button
                variant="primary"
                icon={<Play />}
                loading={starting}
                disabled={!plan || est?.allowed === false}
                onClick={start}
              >
                {t("templates.run")}
              </Button>
            </div>
            {problem && (
              <p className="tpl-error t-meta" role="alert">
                {problem}
              </p>
            )}
            {run && (
              <p className="tpl-progress t-meta" role="status">
                <StatusDot
                  tone={run.state === "done" ? "ok" : run.state === "running" ? "warn" : "err"}
                />
                {t(`templates.runState.${run.state}`, { done, total: run.states.length })}
                {run.states.find((s) => s.error)?.error}
              </p>
            )}
          </div>
        </ScrollArea>
        <ScrollArea className="tpl-side">
          <div className="tpl-form-body">
            <PreviewBox template={template} vars={vars} brand={brand} />
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
