import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Clapperboard,
  UserRound,
  Eraser,
  Image as ImageIcon,
  LayoutTemplate,
  Maximize2,
  ZoomIn,
  Palette,
  PenTool,
  Play,
  Repeat2,
  Scissors,
  SlidersHorizontal,
  Spline,
  Square,
  Wand2,
  Layers,
} from "lucide-react";
import { modelIntel } from "../../catalog/intel";
import type { CatalogModel, Control } from "../../catalog/types";
import { formatUsd } from "../../catalog/price";
import {
  Badge,
  Button,
  Input,
  ModelPicker,
  Select,
  StatusDot,
  Tag,
  Textarea,
  cx,
  type Tone,
} from "../../components";
import { PROVIDERS, offerKey } from "../../data/catalog";
import { catalogOf, offersFor, useStudio } from "../../data/store";
import { modelOptions } from "../composer/options";
import { chat } from "./backend";
import type { ChatPlan, PlanStatus, PlanStep, PlanStepArgs } from "./api";
import type { CharacterStepArgs } from "../../characters/step";
import { ChatThumb } from "./Gallery";
import { LocalEditOps } from "./LocalEditStep";
import { EditorStepBody } from "./EditorStep";
import { DesignPreview } from "./DesignPreview";
import { CharacterStepBody, characterTitle } from "./CharacterStep";
import { DataStepBody, SaveTemplateDialog, TemplateHeader, dataStepTitle } from "./TemplatePlan";
import { canSaveAsTemplate } from "./saveTemplate";
import type { TemplateUse } from "../templates/api";
import {
  catalogTask,
  editStep,
  isEdited,
  stepRef,
  stepTask,
  taskModality,
  type UiMessage,
} from "./state";

const TASK_ICON: Record<string, ReactNode> = {
  "text-to-image": <ImageIcon />,
  "image-to-image": <Wand2 />,
  "text-to-video": <Clapperboard />,
  "image-to-video": <Clapperboard />,
  upscale: <Maximize2 />,
  hires: <ZoomIn />,
  "remove-background": <Eraser />,
  edit: <Scissors />,
  local_edit: <SlidersHorizontal />,
  editor: <Layers />,
  character: <UserRound />,
  vectorize: <Spline />,
  svg: <PenTool />,
  template: <LayoutTemplate />,
  brand: <Palette />,
};

const STATUS_TONE: Record<PlanStatus, Tone | undefined> = {
  proposed: undefined,
  running: "warn",
  done: "ok",
  failed: "err",
  cancelled: undefined,
};

const iconOf = (a: PlanStepArgs) =>
  TASK_ICON[a.action === "generate" ? stepTask(a) : a.action] ?? <ImageIcon />;

interface PlanCardProps {
  chatId: string;
  message: UiMessage;
  onRun: (edited: ChatPlan | null) => Promise<void>;
  onDiscard: () => void;
  onCancel: () => void;
  /** The user swapped a proposed model: remembered as a soft preference per task. */
  onSwap: (task: string, from: string, to: string) => void;
}

/** The `plan` event as a card: editable steps, a live estimate, Run / Discard, then progress. */
export function PlanCard({ chatId, message, onRun, onDiscard, onCancel, onSwap }: PlanCardProps) {
  const { t } = useTranslation();
  const plan = message.plan;
  const status = message.planStatus ?? "proposed";
  const [draft, setDraft] = useState(plan);
  const [estimating, setEstimating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  // A slot or the brand kit changed: the core expands the template again (steps sent empty).
  const [reexpand, setReexpand] = useState(false);
  const editable = status === "proposed" || status === "failed";
  const seq = useRef(0);

  // A new plan from the core (re-sent after `chat_get`) replaces the draft.
  const [shownId, setShownId] = useState(plan?.id);
  if (plan && plan.id !== shownId) {
    setShownId(plan.id);
    setDraft(plan);
  }

  const templateKey = (p: ChatPlan | null | undefined) => JSON.stringify(p?.template ?? null);
  const edited =
    !!plan && !!draft && (isEdited(plan, draft) || templateKey(plan) !== templateKey(draft));
  const argsKey = JSON.stringify(draft?.steps.map((s) => s.args)) + templateKey(draft);
  useEffect(() => {
    if (!draft || !edited) return;
    const n = ++seq.current;
    const timer = setTimeout(() => {
      setEstimating(true);
      chat
        .chatPlanEstimate(chatId, reexpand ? { ...draft, steps: [] } : draft)
        .then(
          (p) => {
            if (n !== seq.current) return;
            setProblem(null);
            if (reexpand) {
              setReexpand(false);
              setDraft((d) => d && { ...p, id: d.id, title: d.title, summary: d.summary });
            } else
              setDraft((d) => d && { ...d, estimate: p.estimate, steps: mergeQuotes(d.steps, p) });
          },
          (e) => n === seq.current && setProblem(String(e)),
        )
        .finally(() => n === seq.current && setEstimating(false));
    }, 450);
    return () => clearTimeout(timer);
    // The draft's arguments are the trigger; quotes coming back must not re-estimate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [argsKey, chatId, edited]);

  if (!plan || !draft) return null;
  const shown = editable ? draft : plan;
  const est = shown.estimate;
  const blocked = est.allowed === false || !!problem;
  const progress = message.progress;

  // Back to the proposed arguments (e.g. swapped back to the original model): the plan itself, with its
  // own quotes and estimate, else the card keeps the last swap's name and price (no re-estimate then).
  const edit = (i: number, patch: Partial<PlanStepArgs>) => {
    const next = draft && editStep(draft, i, patch);
    if (next && !isEdited(plan, next)) {
      seq.current++;
      setProblem(null);
      setEstimating(false);
      setDraft(plan);
    } else setDraft(next);
  };

  return (
    <section
      className={cx("plan-card", `is-${status}`)}
      aria-label={t("chat.plan.label", { title: plan.title })}
    >
      <header className="plan-head">
        <div>
          <span className="t-label fg-3">{t("chat.plan.kicker")}</span>
          <h3 className="t-panel">{plan.title}</h3>
          {plan.summary && <p className="t-meta fg-2">{plan.summary}</p>}
        </div>
        {status !== "proposed" && (
          <Badge tone={STATUS_TONE[status]}>{t(`chat.plan.status.${status}`)}</Badge>
        )}
      </header>

      {shown.template && (
        <TemplateHeader
          use={shown.template}
          editable={editable && !shown.template.free}
          onChange={(next: TemplateUse) => {
            setReexpand(true);
            setDraft((d) => d && { ...d, template: next });
          }}
        />
      )}
      {shown.template?.free && <p className="t-meta fg-3">{t("chat.design.fromTemplate")}</p>}

      <ol className="plan-steps">
        {shown.steps.map((s, i) => (
          <StepRow
            key={i}
            index={i}
            step={s}
            multi={shown.steps.length > 1}
            editable={editable}
            state={progress?.steps?.[i]?.state}
            done={status === "done" || progress?.steps?.[i]?.state === "done"}
            error={progress?.steps?.[i]?.error ?? null}
            onEdit={(patch) => edit(i, patch)}
            onSwap={(to) => {
              const from = s.args.model;
              edit(i, { model: to });
              if (from && from !== to) onSwap(stepTask(s.args), from, to);
            }}
          />
        ))}
      </ol>

      {!!shown.installs?.length && editable && (
        <p className="plan-installs t-meta fg-2">
          {t("chat.design.installs", { names: shown.installs.map((f) => f.name).join(", ") })}
        </p>
      )}
      {status === "running" && <RunningJobs jobIds={message.jobIds} />}
      {progress?.error && <p className="plan-error t-meta">{progress.error}</p>}

      <footer className="plan-foot">
        <div className="plan-total">
          <span className="t-label fg-3">{t("chat.plan.total")}</span>
          <span className={cx("t-mono", estimating && "is-busy")}>
            {est.lowerBound || est.unknown
              ? t("chat.plan.atLeast", { usd: formatUsd(est.totalUsd) })
              : formatUsd(est.totalUsd)}
          </span>
          {est.unknown && <span className="t-meta fg-3">{t("chat.plan.unknown")}</span>}
        </div>
        {(problem || est.problem) && (
          <p className="plan-error t-meta" role="alert">
            {problem ?? est.problem}
          </p>
        )}
        <div className="plan-actions">
          {status === "done" &&
            !plan.template &&
            canSaveAsTemplate(plan.steps.map((s) => s.args)) && (
              <Button variant="ghost" icon={<LayoutTemplate />} onClick={() => setSaveOpen(true)}>
                {t("chat.template.saveAs")}
              </Button>
            )}
          {status === "proposed" && (
            <Button variant="ghost" onClick={onDiscard}>
              {t("chat.plan.discard")}
            </Button>
          )}
          {editable && (
            <Button
              variant="primary"
              icon={<Play />}
              loading={starting}
              disabled={blocked || estimating}
              onClick={() => {
                setStarting(true);
                void onRun(edited ? draft : null).finally(() => setStarting(false));
              }}
            >
              {t(status === "failed" ? "chat.plan.retry" : "chat.plan.run")}
            </Button>
          )}
          {status === "running" && (
            <Button variant="secondary" icon={<Square />} onClick={onCancel}>
              {t("chat.plan.cancel")}
            </Button>
          )}
        </div>
      </footer>
      {saveOpen && (
        <SaveTemplateDialog
          open
          onOpenChange={setSaveOpen}
          steps={plan.steps.map((s) => s.args)}
          resultId={message.assetIds[message.assetIds.length - 1]}
          title={plan.title}
        />
      )}
    </section>
  );
}

/** Quotes and estimate from the core, arguments kept from the draft (the user may have typed on). */
function mergeQuotes(steps: PlanStep[], priced: ChatPlan): PlanStep[] {
  return steps.map((s, i) => ({ ...s, quote: priced.steps[i]?.quote ?? s.quote }));
}

function StepRow({
  index,
  step,
  multi,
  editable,
  state,
  done,
  error,
  onEdit,
  onSwap,
}: {
  index: number;
  step: PlanStep;
  multi: boolean;
  editable: boolean;
  state?: string;
  done: boolean;
  error: string | null;
  onEdit: (patch: Partial<PlanStepArgs>) => void;
  onSwap: (model: string) => void;
}) {
  const { t } = useTranslation();
  const a = step.args;
  const q = step.quote;
  const [swapping, setSwapping] = useState(false);
  const catalog = useStudio(catalogOf);
  const task = stepTask(a);
  const offer = catalog.find((m) => offerKey(m) === a.model);
  const intel = offer && modelIntel(offer, catalogTask(task));
  const perStep = q.perJobUsd == null ? null : q.perJobUsd * q.count;
  const provider = a.model?.split(":")[0] ?? "";
  const generate = a.action === "generate";
  const local = a.action === "local_edit";
  const editor = a.action === "editor";
  const character = a.action === "character" ? characterArgs(a) : null;
  const data = a.action === "template" || a.action === "brand";
  const logos = (a.ops ?? []).flatMap((o) => (o.op === "overlay_image" ? [o.asset] : []));

  return (
    <li className="plan-step" data-state={state} style={{ animationDelay: `${index * 50}ms` }}>
      <span className="plan-step-icon" aria-hidden>
        {iconOf(a)}
      </span>
      <div className="plan-step-body">
        <div className="plan-step-head">
          <span className="t-strong">
            {a.label ??
              (generate
                ? t(`chat.task.${task}`)
                : character
                  ? characterTitle(character, t)
                  : data
                    ? dataStepTitle(a, t)
                    : t(
                        `chat.action.${a.action as "edit" | "local_edit" | "editor" | "vectorize" | "svg"}`,
                        { op: a.op },
                      ))}
          </span>
          {state && <StatusDot tone={stateTone(state)} />}
          <span className="plan-step-cost t-mono fg-2">
            {editor && perStep === 0
              ? t("chat.editor.free")
              : local || data
                ? t("chat.local.free")
                : character
                  ? t("chat.character.free")
                  : perStep == null
                    ? t("chat.plan.noPrice")
                    : formatUsd(perStep)}
          </span>
        </div>

        {generate && (
          <div className="plan-model">
            <span className="t-mono">{q.modelName ?? a.model}</span>
            <span className="fg-3 t-meta">{PROVIDERS[provider] ?? provider}</span>
            {intel?.elo && (
              <span
                className="plan-elo t-mono"
                title={t(intel.elo.upTo ? "intel.eloTitleUpTo" : "intel.eloTitle", {
                  ...intel.elo,
                  task: t(`tasks.${catalogTask(task)}`),
                })}
              >
                {t(intel.elo.upTo ? "intel.eloShortUpTo" : "chat.plan.elo", {
                  value: intel.elo.value,
                })}
              </span>
            )}
            {intel?.tags.slice(0, 3).map((tag) => (
              <Tag key={tag}>{t(`chat.tag.${tag}`, { defaultValue: tag })}</Tag>
            ))}
            {editable && (
              <button
                type="button"
                className="plan-swap t-meta"
                aria-expanded={swapping}
                onClick={() => setSwapping((v) => !v)}
              >
                <Repeat2 aria-hidden />
                {t("chat.plan.swap")}
              </button>
            )}
          </div>
        )}
        {local && <p className="plan-reason t-meta fg-3">{t("chat.local.noModel")}</p>}
        {local && a.revision_of && (
          <div className="plan-revision">
            <span className="t-label fg-3">{t("chat.design.revisionOf")}</span>
            <ChatThumb id={a.revision_of} small />
            <span className="t-meta fg-3">{t("chat.design.revisionNote")}</span>
          </div>
        )}
        {local && a.ops && (
          <div className="plan-design">
            {editable && a.source && !stepRef(a.source) && (
              <DesignPreview source={a.source} ops={a.ops} />
            )}
            <LocalEditOps ops={a.ops} editable={editable} onChange={(ops) => onEdit({ ops })} />
          </div>
        )}
        {editor && <EditorStepBody step={step} />}
        {data && <DataStepBody args={a} />}
        {character && (
          <CharacterStepBody
            args={character}
            editable={editable}
            done={done}
            onEdit={(patch) => onEdit(patch as Partial<PlanStepArgs>)}
          />
        )}
        {generate && a.reason && <p className="plan-reason t-meta fg-3">{a.reason}</p>}
        {swapping && (
          <SwapPicker
            task={task}
            value={a.model}
            onPick={(m) => {
              onSwap(m);
              setSwapping(false);
            }}
          />
        )}

        {generate &&
          a.prompt !== undefined &&
          (editable ? (
            <Textarea
              className="plan-prompt"
              aria-label={t("chat.plan.prompt")}
              value={a.prompt}
              rows={2}
              onChange={(e) => onEdit({ prompt: e.target.value })}
            />
          ) : (
            <p className="plan-prompt-text t-meta">{a.prompt}</p>
          ))}

        {a.action === "svg" && a.code && (
          <p className="t-meta fg-3">{t("chat.plan.svgSize", { n: a.code.length })}</p>
        )}

        <div className="plan-params">
          {generate && !multi && (
            <Param label={t("chat.plan.count")}>
              {editable ? (
                <Input
                  mono
                  type="number"
                  min={1}
                  max={8}
                  aria-label={t("chat.plan.count")}
                  value={a.count ?? 1}
                  onChange={(e) =>
                    onEdit({ count: Math.max(1, Math.min(8, Number(e.target.value) || 1)) })
                  }
                />
              ) : (
                <span className="t-mono">{a.count ?? 1}</span>
              )}
            </Param>
          )}
          <ControlParam
            label={t("chat.plan.aspect")}
            control={controlOf(offer, "aspect_ratio")}
            value={a.aspect_ratio}
            editable={editable && generate}
            onChange={(v) => onEdit({ aspect_ratio: v })}
          />
          <ControlParam
            label={t("chat.plan.resolution")}
            control={controlOf(offer, "resolution")}
            value={a.resolution}
            editable={editable && generate}
            onChange={(v) => onEdit({ resolution: v })}
          />
          <ControlParam
            label={t("chat.plan.duration")}
            control={controlOf(offer, "duration")}
            value={a.duration == null ? undefined : String(a.duration)}
            format={(v) => t("chat.plan.seconds", { n: Number(v) })}
            editable={editable && generate}
            onChange={(v) => onEdit({ duration: Number(v) })}
          />
          {a.character && !character && (
            <Param label={t("chat.plan.character")}>
              <span>
                {a.outfit
                  ? t("chat.plan.characterOutfit", { name: a.character, outfit: a.outfit })
                  : a.character}
              </span>
            </Param>
          )}
        </div>

        <Inputs refs={[...(a.references ?? []), ...(a.source ? [a.source] : []), ...logos]} />
        {error && <p className="plan-error t-meta">{error}</p>}
      </div>
    </li>
  );
}

/** The step's character fields, typed as the character step helpers take them. */
const characterArgs = (a: PlanStepArgs) => a as unknown as CharacterStepArgs;

const stateTone = (s: string): Tone | undefined =>
  s === "done" ? "ok" : s === "failed" ? "err" : s === "running" ? "warn" : undefined;

/** The model's control of a kind (aspect ratio, resolution, duration), if it has one. */
const controlOf = (m: CatalogModel | undefined, kind: "aspect_ratio" | "resolution" | "duration") =>
  m?.controls.find((c) => c.kind === kind);

/** Choices of a control as strings; a duration range becomes its steps (at most 16). */
function choicesOf(c: Control | undefined): string[] {
  if (!c) return [];
  if (c.kind === "aspect_ratio" || c.kind === "resolution") return c.options;
  if (c.kind === "duration") {
    if (c.options?.length) return c.options.map(String);
    const step = c.step ?? 1;
    const out: string[] = [];
    for (let v = c.min; v <= c.max && out.length < 16; v += step) out.push(String(v));
    return out;
  }
  return [];
}

/**
 * Aspect ratio, resolution or duration of a step: a select with the model's own choices when the plan is
 * editable, else the value as text. The model default shows when the plan left it open.
 */
function ControlParam({
  label,
  control,
  value,
  editable,
  format = (v) => v,
  onChange,
}: {
  label: string;
  control: Control | undefined;
  value: string | undefined;
  editable: boolean;
  format?: (v: string) => string;
  onChange: (v: string) => void;
}) {
  const choices = choicesOf(control);
  const fallback =
    control && "default" in control && control.default != null
      ? String(control.default)
      : undefined;
  const current = value ?? fallback;
  if (!current && !choices.length) return null;
  if (!editable || choices.length < 2)
    return current ? (
      <Param label={label}>
        <span className="t-mono">{format(current)}</span>
      </Param>
    ) : null;
  return (
    <Param label={label}>
      <Select
        compact
        aria-label={label}
        value={current && choices.includes(current) ? current : undefined}
        placeholder={current ? format(current) : "–"}
        options={choices.map((c) => ({ value: c, label: format(c) }))}
        onValueChange={onChange}
      />
    </Param>
  );
}

function Param({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="plan-param">
      <span className="t-label fg-3">{label}</span>
      {children}
    </span>
  );
}

function Inputs({ refs }: { refs: string[] }) {
  const { t } = useTranslation();
  if (!refs.length) return null;
  return (
    <div className="plan-inputs">
      {refs.map((r) => {
        const step = stepRef(r);
        return step ? (
          <span key={r} className="chip">
            {t(step[1] ? "chat.plan.stepFrame" : "chat.plan.stepResult", { n: step[0] })}
          </span>
        ) : (
          <ChatThumb key={r} id={r} small />
        );
      })}
    </div>
  );
}

/** The Composer's searchable model picker for one plan step's task. */
function SwapPicker({
  task,
  value,
  onPick,
}: {
  task: PlanStepArgs["task"] & string;
  value?: string;
  onPick: (offer: string) => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  const ct = catalogTask(task);
  const offers = offersFor(catalog, taskModality(task), ct);
  const models = modelOptions(offers, ct, t);
  const current = models.find((m) => m.providers.some((p) => p.id === value));
  return (
    <div className="plan-picker">
      <ModelPicker
        defaultOpen
        models={models}
        value={current?.id}
        provider={value}
        onValueChange={(id) => {
          const m = models.find((x) => x.id === id);
          if (m?.providers[0]) onPick(m.providers[0].id);
        }}
        onProviderChange={onPick}
        state={models.length ? "ready" : "empty"}
      />
    </div>
  );
}

/** Per-job progress of a running single-step plan: the Library's job rows (status text, share). */
function RunningJobs({ jobIds }: { jobIds: string[] }) {
  const { t } = useTranslation();
  const assets = useStudio((s) => s.assets);
  const jobs = assets.filter((a) => jobIds.includes(a.jobId));
  if (!jobIds.length) return null;
  return (
    <div className="plan-jobs">
      {jobIds.map((id, i) => {
        const a = jobs.find((x) => x.jobId === id);
        const share = a?.status === "done" ? 1 : (a?.progress ?? 0);
        return (
          <div key={id} className="plan-job">
            <span className="t-mono t-meta fg-3">{t("chat.plan.job", { n: i + 1 })}</span>
            <span className="plan-bar" aria-hidden>
              <span
                className={cx(!a?.progress && a?.status !== "done" && "is-indeterminate")}
                style={{ transform: `scaleX(${share || 1})` }}
              />
            </span>
            <span className="t-meta fg-3 plan-job-text">
              {a?.status === "failed"
                ? (a.error ?? t("timeline.failed"))
                : (a?.progressText ?? t("jobs.queued"))}
            </span>
          </div>
        );
      })}
    </div>
  );
}
