import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Ban, Play, Plus, RotateCw, Save, Trash2, Workflow, X } from "lucide-react";
import { formatUsd } from "../../catalog/price";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  Field,
  IconButton,
  Input,
  ScrollArea,
  ModelSelect,
  Section,
  Select,
  Textarea,
  toast,
} from "../../components";
import {
  chainCancel,
  chainDelete,
  chainResume,
  chainRunDelete,
  chainRuns,
  chainSave,
  chainStart,
  chainsList,
  intelSourceOpen,
  onChainEvent,
  type Chain,
  type ChainRun,
} from "../../core";
import { offerKey } from "../../data/catalog";
import { catalogOf, toolError, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import { inspect } from "./inspect";
import {
  buildSteps,
  emptyStep,
  fromSteps,
  starterChain,
  stepModels,
  stepTask,
  type BuilderStep,
} from "./chain";
import { modelChoices } from "../composer/options";

const TONE: Record<string, "ok" | "warn" | "err" | undefined> = {
  done: "ok",
  running: "warn",
  failed: "err",
  cancelled: "err",
  interrupted: "warn",
};

/**
 * Chains: a builder for N steps (text to image → image to video → … → concat) and the runs, each
 * step with its state, job and cost; a run can be cancelled and resumed from the first unfinished
 * step. Runs go step by step in the core (src-tauri/src/chains.rs).
 */
export function Chains() {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const project = useStudio((s) => s.project);
  const live = useStudio((s) => s.scenario) === "live" && inTauri;
  const [chains, setChains] = useState<Chain[]>([]);
  const [runs, setRuns] = useState<ChainRun[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<BuilderStep[]>(() => starterChain(catalog));
  const built = useMemo(() => buildSteps(steps, catalog), [steps, catalog]);

  useEffect(() => {
    if (!live) return;
    void chainsList().then(setChains, () => undefined);
    void chainRuns().then(setRuns, () => undefined);
    const off = onChainEvent((r) =>
      setRuns((list) => [r, ...list.filter((x) => x.id !== r.id)].slice(0, 50)),
    );
    return () => void off.then((f) => f());
  }, [live]);

  const patch = (i: number, p: Partial<BuilderStep>) =>
    setSteps(steps.map((s, k) => (k === i ? { ...s, ...p } : s)));
  const remove = (i: number) => setSteps(steps.filter((_, k) => k !== i));

  const save = async () => {
    if ("error" in built) return;
    try {
      const id = await chainSave({
        id: editing ?? undefined,
        name: name.trim() || t("chains.untitled"),
        steps: built.steps,
      });
      setEditing(id);
      setChains(await chainsList());
      toast({ tone: "ok", title: t("chains.saved") });
    } catch (e) {
      toast({ tone: "err", title: t("chains.saveFailed"), description: toolError(e) });
    }
  };
  const start = async () => {
    if ("error" in built) return;
    if (!live) {
      toast({ tone: "info", title: t("chains.run"), description: t("prototype.notWired") });
      return;
    }
    try {
      const run = await chainStart(
        { id: editing ?? undefined, name: name.trim() || t("chains.untitled"), steps: built.steps },
        project,
      );
      setRuns((list) => [run, ...list.filter((x) => x.id !== run.id)]);
    } catch (e) {
      toast({ tone: "err", title: t("chains.startFailed"), description: toolError(e) });
    }
  };

  return (
    <div className="tool-page">
      <div className="lib-head tool-head">
        <div>
          <h1 className="t-page">{t("chains.title")}</h1>
          <p className="t-meta fg-3">{t("chains.body")}</p>
        </div>
      </div>
      <ScrollArea className="tool-body">
        <div className="tool-form chain-form">
          <div className="tool-row">
            <Input
              aria-label={t("chains.name")}
              placeholder={t("chains.name")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setName("");
                setSteps(starterChain(catalog));
              }}
            >
              {t("chains.starter")}
            </Button>
          </div>
          {steps.map((s, i) => (
            <StepCard
              key={i}
              index={i}
              step={s}
              steps={steps}
              onPatch={(p) => patch(i, p)}
              onRemove={() => remove(i)}
            />
          ))}
          <div className="tool-row">
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus />}
              onClick={() =>
                setSteps([
                  ...steps,
                  emptyStep({ from: steps.length, prompt: steps[0]?.prompt ?? "" }),
                ])
              }
            >
              {t("chains.addStep")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus />}
              onClick={() => setSteps([...steps, emptyStep({ kind: "concat" })])}
            >
              {t("chains.addConcat")}
            </Button>
          </div>
          <div className="tool-actions">
            <Button
              variant="primary"
              icon={<Play />}
              disabled={"error" in built}
              onClick={() => void start()}
            >
              {t("chains.run")}
            </Button>
            <Button
              icon={<Save />}
              disabled={"error" in built || !live}
              onClick={() => void save()}
            >
              {t("chains.save")}
            </Button>
            <span className="t-mono fg-2">
              {"error" in built
                ? t(`chains.error.${built.error}`, { n: built.at })
                : built.total === null
                  ? t("chains.totalUnknown")
                  : t("chains.total", { price: formatUsd(built.total) })}
            </span>
          </div>
        </div>

        {chains.length > 0 && (
          <Section label={t("chains.saved")}>
            <div className="chain-list">
              {chains.map((c) => (
                <div key={c.id} className="chain-row">
                  <button
                    type="button"
                    className="facet"
                    aria-pressed={editing === c.id}
                    onClick={() => {
                      setEditing(c.id);
                      setName(c.name);
                      setSteps(fromSteps(c.steps, catalog));
                    }}
                  >
                    <Workflow aria-hidden />
                    <span>{c.name}</span>
                    <span className="t-mono">{t("chains.steps", { count: c.steps.length })}</span>
                  </button>
                  <IconButton
                    size="sm"
                    label={t("chains.delete")}
                    icon={<Trash2 />}
                    onClick={() => void chainDelete(c.id).then(() => chainsList().then(setChains))}
                  />
                </div>
              ))}
            </div>
          </Section>
        )}

        <Section label={t("chains.runs")}>
          {runs.length ? (
            runs.map((r) => (
              <RunCard
                key={r.id}
                run={r}
                onDelete={() => setRuns(runs.filter((x) => x.id !== r.id))}
              />
            ))
          ) : (
            <EmptyState
              compact
              icon={<Workflow />}
              title={t("chains.noRuns")}
              body={t("chains.noRunsBody")}
            />
          )}
        </Section>
      </ScrollArea>
    </div>
  );
}

function StepCard({
  index,
  step: s,
  steps,
  onPatch,
  onRemove,
}: {
  index: number;
  step: BuilderStep;
  steps: BuilderStep[];
  onPatch: (p: Partial<BuilderStep>) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const models = stepModels(catalog, s.from > 0);
  const n = index + 1;
  const earlier = steps.slice(0, index).map((_, k) => k + 1);
  return (
    <div className="chain-step">
      <div className="chain-step-head">
        <span className="t-label">{t("chains.step", { n })}</span>
        <span className="spacer" />
        <IconButton size="sm" label={t("chains.removeStep")} icon={<X />} onClick={onRemove} />
      </div>
      {s.kind === "concat" ? (
        <Field label={t("chains.join")}>
          {() => (
            <div className="chips">
              {earlier.map((k) => (
                <Checkbox
                  key={k}
                  label={t("chains.step", { n: k })}
                  checked={s.join.includes(k)}
                  onCheckedChange={(on) =>
                    onPatch({
                      join: on
                        ? [...s.join, k].sort((a, b) => a - b)
                        : s.join.filter((x) => x !== k),
                    })
                  }
                />
              ))}
            </div>
          )}
        </Field>
      ) : (
        <>
          <div className="tool-row">
            <Field label={t("chains.input")}>
              {(fid) => (
                <Select
                  id={fid}
                  value={`${s.from}:${s.lastFrame ? 1 : 0}`}
                  onValueChange={(v) => {
                    const [from, last] = v.split(":").map(Number);
                    const next = stepModels(catalog, (from ?? 0) > 0);
                    onPatch({
                      from: from ?? 0,
                      lastFrame: last === 1,
                      offer: next.some((m) => offerKey(m) === s.offer)
                        ? s.offer
                        : next[0]
                          ? offerKey(next[0])
                          : "",
                    });
                  }}
                  options={[
                    { value: "0:0", label: t("chains.fromText") },
                    ...earlier.flatMap((k) => [
                      { value: `${k}:0`, label: t("chains.fromStep", { n: k }) },
                      { value: `${k}:1`, label: t("chains.fromLastFrame", { n: k }) },
                    ]),
                  ]}
                />
              )}
            </Field>
            <Field label={t("tools.model")}>
              {(fid) => (
                <ModelSelect
                  id={fid}
                  aria-label={t("tools.model")}
                  models={modelChoices(models, t, (m) => stepTask(m, s.from > 0))}
                  value={s.offer || undefined}
                  placeholder={t("chains.pickModel")}
                  onValueChange={(v) => onPatch({ offer: v, values: {} })}
                  onEloSource={() => void intelSourceOpen().catch(() => undefined)}
                />
              )}
            </Field>
          </div>
          <Textarea
            aria-label={t("composer.prompt")}
            placeholder={t("composer.promptPlaceholder")}
            value={s.prompt}
            onChange={(e) => onPatch({ prompt: e.target.value })}
          />
        </>
      )}
    </div>
  );
}

function RunCard({ run, onDelete }: { run: ChainRun; onDelete: () => void }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const spent = run.states.reduce((sum, s) => sum + (s.costUsd ?? 0), 0);
  const active = run.state === "running";
  const act = (f: () => Promise<unknown>) => () =>
    void f().catch((e: unknown) =>
      toast({ tone: "err", title: t("chains.actionFailed"), description: toolError(e) }),
    );
  return (
    <div className="chain-run">
      <div className="chain-step-head">
        <span className="t-strong">{run.name}</span>
        <Badge tone={TONE[run.state]}>{t(`chains.state.${run.state}`)}</Badge>
        <span className="t-mono fg-3">{t("chains.spent", { price: formatUsd(spent) })}</span>
        <span className="spacer" />
        {active ? (
          <Button size="sm" variant="ghost" icon={<Ban />} onClick={act(() => chainCancel(run.id))}>
            {t("chains.cancel")}
          </Button>
        ) : (
          run.state !== "done" && (
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCw />}
              onClick={act(() => chainResume(run.id))}
            >
              {t("chains.resume")}
            </Button>
          )
        )}
        {!active && (
          <IconButton
            size="sm"
            label={t("chains.deleteRun")}
            icon={<Trash2 />}
            onClick={act(async () => {
              await chainRunDelete(run.id);
              onDelete();
            })}
          />
        )}
      </div>
      <ol className="chain-states">
        {run.steps.map((s, i) => {
          const st = run.states[i];
          const out = st?.assetIds[0] ? assets.find((a) => a.id === st.assetIds[0]) : undefined;
          return (
            <li key={i} className={`is-${st?.state ?? "pending"}`}>
              <span className="t-mono fg-3">{i + 1}</span>
              <span className="chain-label">{s.label}</span>
              <Badge tone={TONE[st?.state ?? ""]}>
                {t(`chains.state.${st?.state ?? "pending"}`)}
              </Badge>
              <span className="t-mono fg-3">
                {st?.costUsd != null
                  ? formatUsd(st.costUsd)
                  : s.estimatedCostUsd != null
                    ? t("chains.estimate", { price: formatUsd(s.estimatedCostUsd) })
                    : ""}
              </span>
              {out && (
                <Button size="sm" variant="ghost" onClick={() => inspect(out.id)}>
                  {t("tools.inspect")}
                </Button>
              )}
              {st?.error && <span className="t-meta chain-error">{st.error}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
