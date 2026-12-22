/**
 * Chains: a pipeline of steps (text to image, image to video, …, join) with its templates and saved
 * chains on the left and the runs on the right. Runs go step by step in the core
 * (src-tauri/src/chains.rs); a stopped run resumes from its first unfinished step.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  Circle,
  CircleAlert,
  Clapperboard,
  Combine,
  Copy,
  Image as ImageIcon,
  LoaderCircle,
  Play,
  Plus,
  RotateCw,
  Save,
  Settings2,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { defaultValues } from "../../catalog/input";
import { formatUsd } from "../../catalog/price";
import type { CatalogModel } from "../../catalog/types";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  ModelSelect,
  ScrollArea,
  Textarea,
  cx,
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
  type ChainStepState,
} from "../../core";
import { offerKey } from "../../data/catalog";
import { catalogOf, toolError, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import { Advanced, Controls } from "../composer/controls";
import { modelChoices } from "../composer/options";
import {
  TEMPLATES,
  buildSteps,
  canSwap,
  chainFrom,
  emptyStep,
  fromSteps,
  insertStep,
  removeStep,
  stepKinds,
  stepModels,
  stepTask,
  swapSteps,
  type BuilderStep,
} from "./chain";
import { inspect } from "./inspect";
import { Thumb } from "./pick";
import { ToolShell } from "./stage";

const TONE: Record<string, "ok" | "warn" | "err" | undefined> = {
  done: "ok",
  running: "warn",
  failed: "err",
  cancelled: "err",
  interrupted: "warn",
};

export function Chains() {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const project = useStudio((s) => s.project);
  const live = useStudio((s) => s.scenario) === "live" && inTauri;
  const [chains, setChains] = useState<Chain[]>([]);
  const [runs, setRuns] = useState<ChainRun[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<BuilderStep[]>(() => chainFrom("clip", catalog));
  const built = useMemo(() => buildSteps(steps, catalog), [steps, catalog]);
  const kinds = useMemo(() => stepKinds(steps, catalog), [steps, catalog]);
  const problem = "error" in built ? built : null;

  useEffect(() => {
    if (!live) return;
    void chainsList().then(setChains, () => undefined);
    void chainRuns().then(setRuns, () => undefined);
    const off = onChainEvent((r) =>
      setRuns((list) => [r, ...list.filter((x) => x.id !== r.id)].slice(0, 50)),
    );
    return () => void off.then((f) => f());
  }, [live]);

  const open = (next: BuilderStep[], id: string | null, title: string) => {
    setEditing(id);
    setName(title);
    setSteps(next);
  };
  const patch = (i: number, p: Partial<BuilderStep>) =>
    setSteps(steps.map((s, k) => (k === i ? { ...s, ...p } : s)));
  const insert = (at: number, kind: BuilderStep["kind"]) => {
    if (kind === "concat") {
      const join = kinds.slice(0, at).flatMap((k, i) => (k === "video" ? [i + 1] : []));
      setSteps(insertStep(steps, at, emptyStep({ kind, join })));
      return;
    }
    const model = stepModels(catalog, at > 0)[0];
    setSteps(
      insertStep(
        steps,
        at,
        emptyStep({
          // A video hands over its last frame, which is what a next clip continues from.
          from: at,
          lastFrame: kinds[at - 1] === "video",
          prompt: steps[at - 1]?.prompt ?? "",
          offer: model ? offerKey(model) : "",
        }),
      ),
    );
  };

  const title = name.trim() || t("chains.untitled");
  const save = async () => {
    if ("error" in built) return;
    try {
      const id = await chainSave({ id: editing ?? undefined, name: title, steps: built.steps });
      setEditing(id);
      setName(title);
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
        { id: editing ?? undefined, name: title, steps: built.steps },
        project,
      );
      setRuns((list) => [run, ...list.filter((x) => x.id !== run.id)]);
    } catch (e) {
      toast({ tone: "err", title: t("chains.startFailed"), description: toolError(e) });
    }
  };

  return (
    <ToolShell
      title={t("chains.title")}
      body={t("chains.body")}
      stage={
        <ScrollArea className="chain-canvas">
          <ol className="chain-flow">
            {steps.map((s, i) => (
              <Fragment key={i}>
                <li>
                  {i > 0 && <InsertButton onInsert={(k) => insert(i, k)} />}
                  <StepCard
                    index={i}
                    step={s}
                    kinds={kinds}
                    price={"steps" in built ? built.steps[i]?.estimatedCostUsd : undefined}
                    problem={
                      problem?.at === i + 1
                        ? t(`chains.error.${problem.error}`, { n: problem.at })
                        : null
                    }
                    onPatch={(p) => patch(i, p)}
                    onRemove={() => setSteps(removeStep(steps, i))}
                    onCopy={() => setSteps(insertStep(steps, i + 1, { ...s }))}
                    onUp={
                      canSwap(steps, i - 1) ? () => setSteps(swapSteps(steps, i - 1)) : undefined
                    }
                    onDown={canSwap(steps, i) ? () => setSteps(swapSteps(steps, i)) : undefined}
                  />
                </li>
              </Fragment>
            ))}
            <li className="chain-add">
              <Button icon={<Plus />} onClick={() => insert(steps.length, "generate")}>
                {t("chains.addStep")}
              </Button>
              <Button
                variant="ghost"
                icon={<Combine />}
                disabled={kinds.filter((k) => k === "video").length < 2}
                onClick={() => insert(steps.length, "concat")}
              >
                {t("chains.addConcat")}
              </Button>
            </li>
          </ol>
        </ScrollArea>
      }
      side={
        <>
          <header className="side-head">
            <h2 className="t-label">{t("chains.runs")}</h2>
            {runs.length > 0 && <span className="t-mono fg-3">{runs.length}</span>}
          </header>
          <ScrollArea className="side-body">
            {runs.length ? (
              <div className="chain-runs">
                {runs.map((r) => (
                  <RunCard
                    key={r.id}
                    run={r}
                    onDelete={() => setRuns((list) => list.filter((x) => x.id !== r.id))}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                compact
                icon={<Workflow />}
                title={t("chains.noRuns")}
                body={t("chains.noRunsBody")}
              />
            )}
          </ScrollArea>
        </>
      }
    >
      <Field label={t("chains.name")}>
        {(id) => (
          <Input
            id={id}
            placeholder={t("chains.untitled")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={t("chains.templates")}>
        {() => (
          <div className="pick-list">
            {TEMPLATES.map((k) => (
              <button
                key={k}
                type="button"
                className="pick-row"
                onClick={() => open(chainFrom(k, catalog, steps[0]?.prompt), null, "")}
              >
                <span className="t-strong">{t(`chains.template.${k}.title`)}</span>
                <span className="t-meta fg-3">{t(`chains.template.${k}.body`)}</span>
              </button>
            ))}
          </div>
        )}
      </Field>
      <Field label={t("chains.saved")}>
        {() =>
          chains.length ? (
            <div className="pick-list">
              {chains.map((c) => (
                <div key={c.id} className="pick-item">
                  <button
                    type="button"
                    className="pick-row"
                    aria-pressed={editing === c.id}
                    onClick={() => open(fromSteps(c.steps, catalog), c.id, c.name)}
                  >
                    <span className="t-strong">{c.name}</span>
                    <span className="t-meta fg-3">
                      {t("chains.steps", { count: c.steps.length })}
                    </span>
                  </button>
                  <IconButton
                    size="sm"
                    label={t("chains.delete")}
                    icon={<Trash2 />}
                    onClick={() =>
                      void chainDelete(c.id).then(async () => {
                        // The steps stay on screen; saving them makes a new chain.
                        if (editing === c.id) setEditing(null);
                        setChains(await chainsList());
                      })
                    }
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="t-meta fg-3">{t("chains.noSaved")}</p>
          )
        }
      </Field>
      <div className="tool-actions is-stacked">
        <p className={cx("t-meta", problem ? "warn-text" : "fg-2")} role="status">
          {"error" in built
            ? t(`chains.error.${built.error}`, { n: built.at })
            : built.total === null
              ? t("chains.totalUnknown")
              : t("chains.total", { price: formatUsd(built.total) })}
        </p>
        <Button variant="primary" icon={<Play />} disabled={!!problem} onClick={() => void start()}>
          {t("chains.run")}
        </Button>
        <Button icon={<Save />} disabled={!!problem || !live} onClick={() => void save()}>
          {t("chains.save")}
        </Button>
      </div>
    </ToolShell>
  );
}

/** The line between two steps, with a way to put a step there. */
function InsertButton({ onInsert }: { onInsert: (kind: BuilderStep["kind"]) => void }) {
  const { t } = useTranslation();
  return (
    <div className="chain-link">
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className="chain-insert" aria-label={t("chains.insert")}>
            <Plus aria-hidden />
          </button>
        </MenuTrigger>
        <MenuContent align="center">
          <MenuItem icon={<ImageIcon />} onSelect={() => onInsert("generate")}>
            {t("chains.addStep")}
          </MenuItem>
          <MenuItem icon={<Combine />} onSelect={() => onInsert("concat")}>
            {t("chains.addConcat")}
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

const KIND_ICON = { image: <ImageIcon />, video: <Clapperboard />, concat: <Combine /> };

function StepCard({
  index,
  step: s,
  kinds,
  price,
  problem,
  onPatch,
  onRemove,
  onCopy,
  onUp,
  onDown,
}: {
  index: number;
  step: BuilderStep;
  kinds: ("image" | "video" | null)[];
  price?: number | null;
  problem: string | null;
  onPatch: (p: Partial<BuilderStep>) => void;
  onRemove: () => void;
  onCopy: () => void;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const [settings, setSettings] = useState(false);
  const models = stepModels(catalog, s.from > 0);
  const model = catalog.find((m) => offerKey(m) === s.offer);
  const kind = s.kind === "concat" ? "concat" : (kinds[index] ?? "image");
  const earlier = kinds.slice(0, index).map((k, i) => ({ n: i + 1, kind: k }));
  const source = (from: number, lastFrame: boolean) => {
    const next = stepModels(catalog, from > 0);
    onPatch({
      from,
      lastFrame,
      // Text-only and image models are different lists; keep the model where it still fits.
      ...(next.some((m) => offerKey(m) === s.offer)
        ? {}
        : { offer: next[0] ? offerKey(next[0]) : "", values: {} }),
    });
  };
  return (
    <article className={cx("chain-step", problem && "has-problem")}>
      <header className="chain-step-head">
        <span className="chain-no t-mono">{index + 1}</span>
        <span className="chain-kind">{KIND_ICON[kind]}</span>
        <h3 className="t-strong">{t(`chains.kind.${kind}`)}</h3>
        <span className="t-mono fg-3">
          {s.kind === "concat"
            ? t("chains.free")
            : price != null
              ? t("chains.estimate", { price: formatUsd(price) })
              : ""}
        </span>
        <span className="spacer" />
        <IconButton
          size="sm"
          label={t("chains.up")}
          icon={<ArrowUp />}
          disabled={!onUp}
          onClick={onUp}
        />
        <IconButton
          size="sm"
          label={t("chains.down")}
          icon={<ArrowDown />}
          disabled={!onDown}
          onClick={onDown}
        />
        <IconButton size="sm" label={t("chains.copy")} icon={<Copy />} onClick={onCopy} />
        <IconButton size="sm" label={t("chains.removeStep")} icon={<X />} onClick={onRemove} />
      </header>
      {s.kind === "concat" ? (
        <Field label={t("chains.join")} hint={t("chains.joinHint")}>
          {() => (
            <div className="chips">
              {earlier
                .filter((x) => x.kind === "video")
                .map(({ n }) => {
                  const on = s.join.includes(n);
                  return (
                    <button
                      key={n}
                      type="button"
                      className="chip"
                      aria-pressed={on}
                      onClick={() =>
                        onPatch({
                          join: on
                            ? s.join.filter((x) => x !== n)
                            : [...s.join, n].sort((a, b) => a - b),
                        })
                      }
                    >
                      {t("chains.step", { n })}
                    </button>
                  );
                })}
            </div>
          )}
        </Field>
      ) : (
        <>
          {index > 0 && (
            <Field label={t("chains.input")}>
              {() => (
                <div className="chips">
                  <SourceChip on={s.from === 0} onClick={() => source(0, false)}>
                    {t("chains.fromText")}
                  </SourceChip>
                  {earlier.map(({ n, kind: k }) =>
                    // A clip goes on from its last frame; models here take images, not videos.
                    k === "video" ? (
                      <SourceChip
                        key={n}
                        on={s.from === n && s.lastFrame}
                        onClick={() => source(n, true)}
                      >
                        <Clapperboard aria-hidden />
                        {t("chains.fromLastFrame", { n })}
                      </SourceChip>
                    ) : (
                      <SourceChip
                        key={n}
                        on={s.from === n && !s.lastFrame}
                        onClick={() => source(n, false)}
                      >
                        <ImageIcon aria-hidden />
                        {t("chains.fromStep", { n })}
                      </SourceChip>
                    ),
                  )}
                </div>
              )}
            </Field>
          )}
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
          {model?.promptField !== null && (
            <Textarea
              aria-label={t("composer.prompt")}
              placeholder={t(s.from ? "chains.promptMove" : "composer.promptPlaceholder")}
              rows={2}
              value={s.prompt}
              onChange={(e) => onPatch({ prompt: e.target.value })}
            />
          )}
          {model && (
            <>
              <button
                type="button"
                className="chain-settings t-meta"
                aria-expanded={settings}
                onClick={() => setSettings(!settings)}
              >
                <Settings2 aria-hidden />
                <span>{t("chains.settings")}</span>
                <span className="t-mono fg-3">{settingsLine(model, s)}</span>
              </button>
              {settings && (
                <div className="chain-settings-body">
                  <Controls
                    model={model}
                    values={{ ...defaultValues(model), ...s.values }}
                    onChange={(k, v) => onPatch({ values: { ...s.values, [k]: v } })}
                  />
                  <Advanced
                    model={model}
                    values={s.values}
                    onChange={(k, v) => onPatch({ values: { ...s.values, [k]: v } })}
                  />
                </div>
              )}
            </>
          )}
        </>
      )}
      {problem && (
        <p className="chain-problem t-meta">
          <CircleAlert aria-hidden />
          {problem}
        </p>
      )}
    </article>
  );
}

/** "16:9 · 1080p · 5 s": the values that shape the result, readable without opening the settings. */
function settingsLine(m: CatalogModel, s: BuilderStep): string {
  const values = { ...defaultValues(m), ...s.values };
  return m.controls
    .flatMap((c) => {
      const v = c.field ? values[c.field] : undefined;
      if (v === undefined || v === "") return [];
      if (c.kind === "duration") return [`${String(v)} s`];
      return c.kind === "aspect_ratio" || c.kind === "resolution" ? [String(v)] : [];
    })
    .join(" · ");
}

function SourceChip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="chip" aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

const STATE_ICON: Record<ChainStepState["state"], ReactNode> = {
  pending: <Circle aria-hidden />,
  running: <LoaderCircle className="spin" aria-hidden />,
  done: <Check aria-hidden />,
  failed: <CircleAlert aria-hidden />,
  cancelled: <Ban aria-hidden />,
};

function RunCard({ run, onDelete }: { run: ChainRun; onDelete: () => void }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const spent = run.states.reduce((sum, s) => sum + (s.costUsd ?? 0), 0);
  const done = run.states.filter((s) => s.state === "done").length;
  const active = run.state === "running";
  const act = (f: () => Promise<unknown>) => () =>
    void f().catch((e: unknown) =>
      toast({ tone: "err", title: t("chains.actionFailed"), description: toolError(e) }),
    );
  return (
    <article className="chain-run">
      <header className="chain-run-head">
        <span className="t-strong">{run.name}</span>
        <Badge tone={TONE[run.state]}>{t(`chains.state.${run.state}`)}</Badge>
      </header>
      <div
        className="chain-progress"
        role="progressbar"
        aria-label={t("chains.progress")}
        aria-valuemin={0}
        aria-valuemax={run.steps.length}
        aria-valuenow={done}
      >
        {run.states.map((s, i) => (
          <span key={i} className={`is-${s.state}`} />
        ))}
      </div>
      <ol className="chain-states">
        {run.steps.map((s, i) => {
          const st = run.states[i];
          const state = st?.state ?? "pending";
          const out = st?.assetIds[0] ? assets.find((a) => a.id === st.assetIds[0]) : undefined;
          return (
            <li key={i} className={`is-${state}`} title={t(`chains.state.${state}`)}>
              {STATE_ICON[state]}
              <span className="chain-label t-meta">{s.label}</span>
              <span className="t-mono fg-3">
                {st?.costUsd != null
                  ? formatUsd(st.costUsd)
                  : s.estimatedCostUsd != null
                    ? t("chains.estimate", { price: formatUsd(s.estimatedCostUsd) })
                    : ""}
              </span>
              {out && (
                <button
                  type="button"
                  className="chain-out"
                  aria-label={t("tools.inspect")}
                  onClick={() => inspect(out.id)}
                >
                  <Thumb a={out} inButton />
                </button>
              )}
              {st?.error && <span className="t-meta chain-error">{st.error}</span>}
            </li>
          );
        })}
      </ol>
      <footer className="chain-run-foot">
        <span className="t-mono fg-3">{t("chains.spent", { price: formatUsd(spent) })}</span>
        <span className="spacer" />
        {active ? (
          <Button size="sm" variant="ghost" icon={<Ban />} onClick={act(() => chainCancel(run.id))}>
            {t("chains.cancel")}
          </Button>
        ) : (
          <>
            {run.state !== "done" && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCw />}
                onClick={act(() => chainResume(run.id))}
              >
                {t("chains.resume")}
              </Button>
            )}
            <IconButton
              size="sm"
              label={t("chains.deleteRun")}
              icon={<Trash2 />}
              onClick={act(async () => {
                await chainRunDelete(run.id);
                onDelete();
              })}
            />
          </>
        )}
      </footer>
    </article>
  );
}
