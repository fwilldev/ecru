import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, Save, Sparkles, Users, WandSparkles, X } from "lucide-react";
import {
  Button,
  Checkbox,
  Field,
  Input,
  PanelHeader,
  ScrollArea,
  Segmented,
  Switch,
  Textarea,
  cx,
  toast,
} from "../../components";
import { characterSave } from "../../core";
import type { CatalogModel } from "../../catalog/types";
import type { Asset } from "../../data/assets";
import { catalogOf, live, useStudio } from "../../data/store";
import { parseSuggestions } from "../../prompt-ai/prompts";
import { runAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import {
  EXTRA_VIEWS,
  characterModels,
  recommendedFirst,
  portraitModels,
  viewPrompt,
  type View,
} from "../../characters/characters";
import { runStep, type Step } from "../../characters/studio";
import { CostLine, ModelChoice, overBudget } from "./Characters";
import { thumbOf } from "./common";

const STEPS = ["describe", "face", "body", "views", "save"] as const;
type StepId = (typeof STEPS)[number];

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

/**
 * Character Studio: description → face (pick one of several portraits) → full body → remaining views
 * → save as a reference set. Every generation runs through the Composer's preflight/budget/job path.
 */
export function CharacterStudio({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  // Recommended families first, so they are also the default choice.
  const edit = recommendedFirst(characterModels(catalog), (x) => x.model);
  const portraits = portraitModels(catalog);

  const [step, setStep] = useState<StepId>("describe");
  const [description, setDescription] = useState("");
  const [faceModel, setFaceModel] = useState<CatalogModel | undefined>(portraits[0]);
  const [editModel, setEditModel] = useState<CatalogModel | undefined>(edit[0]?.model);
  const [faceCount, setFaceCount] = useState(2);
  const [underwear, setUnderwear] = useState(false);
  const [draft, setDraft] = useState(true);
  const [views, setViews] = useState<View[]>(EXTRA_VIEWS);
  const [candidates, setCandidates] = useState<Partial<Record<View, Asset[]>>>({});
  const [chosen, setChosen] = useState<Partial<Record<View, string>>>({});
  const [busy, setBusy] = useState<View[]>([]);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  const anchors = (view: View) =>
    view === "face" ? [] : view === "body" ? [chosen.face] : [chosen.face, chosen.body];

  const stepOf = (view: View): Step | null => {
    const model = view === "face" ? faceModel : editModel;
    const refs = anchors(view).filter((x): x is string => !!x);
    if (!model || refs.length !== anchors(view).length) return null;
    return {
      view,
      model,
      prompt: viewPrompt(view, description, { underwear }),
      refs,
      count: view === "face" ? faceCount : view === "body" ? 2 : 1,
      draft,
    };
  };

  const generate = async (list: View[]) => {
    const steps = list.map(stepOf);
    if (steps.some((s) => !s)) return;
    if (steps.some((s) => s && overBudget(s))) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setBusy((b) => [...b, ...list]);
    await Promise.all(
      list.map((view, i) =>
        runStep(steps[i] as Step)
          .then(
            (made) => {
              setCandidates((c) => ({ ...c, [view]: [...made, ...(c[view] ?? [])] }));
              if (made[0] && (view !== "face" || made.length === 1))
                setChosen((c) => ({ ...c, [view]: c[view] ?? made[0]?.id }));
            },
            fail(t("characters.generateFailed")),
          )
          .finally(() => setBusy((b) => b.filter((x) => x !== view))),
      ),
    );
  };

  const save = () => {
    setSaving(true);
    const images = (["face", "body", ...EXTRA_VIEWS] as View[])
      .filter((v) => chosen[v])
      .map((v) => ({ view: v, assetId: chosen[v] as string }));
    characterSave({ id: null, name: name.trim(), description: description.trim(), images })
      .then(
        async (c) => {
          await live.loadReferences();
          toast({ tone: "ok", title: t("characters.saved", { name: c.name }) });
          onSaved(c.id);
        },
        fail(t("characters.saveFailed")),
      )
      .finally(() => setSaving(false));
  };

  const index = STEPS.indexOf(step);
  const canNext =
    step === "describe"
      ? !!description.trim()
      : step === "face"
        ? !!chosen.face
        : step === "body"
          ? !!chosen.body
          : true;

  return (
    <div className="page studio-wizard">
      <PanelHeader
        title={t("characters.studio")}
        actions={
          <Button size="sm" variant="ghost" icon={<X />} onClick={onClose}>
            {t("common.cancel")}
          </Button>
        }
      />
      <ol className="wizard-steps" aria-label={t("characters.steps")}>
        {STEPS.map((s, i) => (
          <li key={s} className={cx(i === index && "is-current", i < index && "is-done")}>
            <span className="t-mono">{i + 1}</span>
            {t(`characters.step.${s}`)}
          </li>
        ))}
      </ol>
      <ScrollArea className="page-body">
        <div className="wizard-body">
          <div className="wizard-top">
            <p className="fg-3 t-meta">{t("characters.adultOnly")}</p>
            {step !== "describe" && step !== "save" && (
              <Switch label={t("characters.draft")} checked={draft} onCheckedChange={setDraft} />
            )}
          </div>
          {step === "describe" && <DescribeStep value={description} onChange={setDescription} />}

          {step === "face" && (
            <ViewStep
              title={t("characters.faceTitle")}
              body={t("characters.faceBody")}
              view="face"
              models={portraits}
              model={faceModel}
              onModel={setFaceModel}
              step={stepOf("face")}
              busy={busy.includes("face")}
              candidates={candidates.face ?? []}
              chosen={chosen.face}
              onChoose={(id) => setChosen((c) => ({ ...c, face: id, body: undefined }))}
              onGenerate={() => void generate(["face"])}
              extra={
                <Field label={t("characters.variants")}>
                  {() => (
                    <Segmented
                      mono
                      aria-label={t("characters.variants")}
                      value={String(faceCount)}
                      onValueChange={(v) => setFaceCount(Number(v))}
                      options={["1", "2", "3", "4"].map((v) => ({ value: v, label: v }))}
                    />
                  )}
                </Field>
              }
            />
          )}

          {step === "body" && (
            <ViewStep
              title={t("characters.bodyTitle")}
              body={t("characters.bodyBody")}
              view="body"
              models={edit.map((x) => x.model)}
              suitable={(m) => !!edit.find((x) => x.model === m)?.suitable}
              model={editModel}
              onModel={setEditModel}
              step={stepOf("body")}
              busy={busy.includes("body")}
              candidates={candidates.body ?? []}
              chosen={chosen.body}
              onChoose={(id) => setChosen((c) => ({ ...c, body: id }))}
              onGenerate={() => void generate(["body"])}
              extra={
                <Switch
                  label={t("characters.underwear")}
                  checked={underwear}
                  onCheckedChange={setUnderwear}
                />
              }
            />
          )}

          {step === "views" && (
            <section className="wizard-step">
              <h2 className="t-panel">{t("characters.viewsTitle")}</h2>
              <p className="fg-2">{t("characters.viewsBody")}</p>
              <div className="wizard-controls">
                <ModelChoice
                  label={t("characters.editModel")}
                  models={edit.map((x) => x.model)}
                  suitable={(m) => !!edit.find((x) => x.model === m)?.suitable}
                  value={editModel}
                  onChange={setEditModel}
                />
                <div className="wizard-checks">
                  {EXTRA_VIEWS.map((v) => (
                    <Checkbox
                      key={v}
                      label={t(`views.${v}`)}
                      checked={views.includes(v)}
                      onCheckedChange={(on) =>
                        setViews(on ? [...views, v] : views.filter((x) => x !== v))
                      }
                    />
                  ))}
                </div>
                <Button
                  variant="primary"
                  icon={<WandSparkles />}
                  loading={busy.some((v) => views.includes(v))}
                  disabled={!views.length || !stepOf("side")}
                  onClick={() => void generate(views.filter((v) => !busy.includes(v)))}
                >
                  {t("characters.generateViews", { count: views.length })}
                </Button>
                <CostLine
                  step={stepOf("side") && { ...(stepOf("side") as Step), count: views.length }}
                />
              </div>
              <div className="wizard-views">
                {EXTRA_VIEWS.map((v) => (
                  <div key={v} className="wizard-view">
                    <span className="t-label">{t(`views.${v}`)}</span>
                    <Candidates
                      list={candidates[v] ?? []}
                      chosen={chosen[v]}
                      busy={busy.includes(v)}
                      onChoose={(id) => setChosen((c) => ({ ...c, [v]: id }))}
                    />
                    {(candidates[v]?.length ?? 0) > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy.includes(v)}
                        onClick={() => void generate([v])}
                      >
                        {t("characters.regenerate")}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {step === "save" && (
            <section className="wizard-step">
              <h2 className="t-panel">{t("characters.saveTitle")}</h2>
              <p className="fg-2">{t("characters.saveBody")}</p>
              <Field label={t("characters.name")} hint={t("characters.nameHint")}>
                {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <div className="wizard-summary">
                {(["face", "body", ...EXTRA_VIEWS] as View[])
                  .filter((v) => chosen[v])
                  .map((v) => (
                    <figure key={v} className="ref-thumb">
                      <img src={thumbOf(chosen[v] as string)} alt="" />
                      <figcaption className="t-label">{t(`views.${v}`)}</figcaption>
                    </figure>
                  ))}
              </div>
            </section>
          )}
        </div>
      </ScrollArea>
      <div className="wizard-foot">
        <Button
          icon={<ArrowLeft />}
          disabled={index === 0}
          onClick={() => setStep(STEPS[index - 1] ?? "describe")}
        >
          {t("characters.backStep")}
        </Button>
        {step === "save" ? (
          <Button
            variant="primary"
            icon={<Save />}
            loading={saving}
            disabled={!inTauri || !name.trim() || !chosen.face}
            onClick={save}
          >
            {t("characters.saveAction")}
          </Button>
        ) : (
          <Button
            variant="primary"
            icon={<ArrowRight />}
            disabled={!canNext}
            onClick={() => setStep(STEPS[index + 1] ?? "save")}
          >
            {t(
              step === "views" && !EXTRA_VIEWS.some((v) => chosen[v])
                ? "characters.skip"
                : "characters.next",
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

function DescribeStep({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<"expand" | "suggest" | null>(null);
  const [suggestions, setSuggestions] = useState<{ name: string; description: string }[]>([]);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);

  const run = (kind: "expand" | "suggest") => {
    if (!inTauri) {
      toast({ tone: "info", title: t("promptAi.desktopOnly") });
      return;
    }
    const before = value;
    setBusy(kind);
    if (kind === "suggest") setSuggestions([]);
    cancel.current = runAi(
      kind === "expand" ? "characterExpand" : "characterSuggest",
      { prompt: "", modality: "image", note: value },
      {
        onText: (text) => {
          if (kind === "expand") onChange(text);
          else setSuggestions(parseSuggestions(text));
        },
        onDone: (text) => {
          setBusy(null);
          if (kind === "expand" && !text) onChange(before);
        },
        onError: (e) => {
          setBusy(null);
          if (kind === "expand") onChange(before);
          toast({
            tone: "err",
            title: t("promptAi.failed"),
            description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
          });
        },
      },
    );
  };

  return (
    <section className="wizard-step">
      <h2 className="t-panel">{t("characters.describeTitle")}</h2>
      <p className="fg-2">{t("characters.describeBody")}</p>
      <Textarea
        className="wizard-desc"
        aria-label={t("characters.description")}
        placeholder={t("characters.descriptionPlaceholder")}
        value={value}
        readOnly={busy === "expand"}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="wizard-controls">
        <Button
          icon={<Sparkles />}
          loading={busy === "expand"}
          disabled={!value.trim() || !!busy}
          onClick={() => run("expand")}
        >
          {t("characters.expand")}
        </Button>
        <Button
          icon={<Users />}
          loading={busy === "suggest"}
          disabled={!!busy}
          onClick={() => run("suggest")}
        >
          {t("characters.suggest")}
        </Button>
      </div>
      {suggestions.length > 0 && (
        <ul className="ref-list">
          {suggestions.map((s) => (
            <li key={s.name} className="ref-row">
              <div className="ref-info">
                <p className="t-strong">{s.name}</p>
                <p className="fg-2 t-meta">{s.description}</p>
              </div>
              <Button size="sm" onClick={() => onChange(s.description)}>
                {t("characters.useSuggestion")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ViewStep(p: {
  title: string;
  body: string;
  view: View;
  models: CatalogModel[];
  suitable?: (m: CatalogModel) => boolean;
  model: CatalogModel | undefined;
  onModel: (m: CatalogModel) => void;
  step: Step | null;
  busy: boolean;
  candidates: Asset[];
  chosen: string | undefined;
  onChoose: (id: string) => void;
  onGenerate: () => void;
  extra?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section className="wizard-step">
      <h2 className="t-panel">{p.title}</h2>
      <p className="fg-2">{p.body}</p>
      <div className="wizard-controls">
        <ModelChoice
          label={t("characters.model")}
          models={p.models}
          suitable={p.suitable}
          value={p.model}
          onChange={p.onModel}
        />
        {p.extra}
        <Button
          variant="primary"
          icon={<WandSparkles />}
          loading={p.busy}
          disabled={!p.step}
          onClick={p.onGenerate}
        >
          {t(p.candidates.length ? "characters.generateMore" : "characters.generate")}
        </Button>
        <CostLine step={p.step} />
      </div>
      {!p.models.length && <p className="t-meta warn-text">{t("characters.noModels")}</p>}
      <Candidates list={p.candidates} chosen={p.chosen} busy={p.busy} onChoose={p.onChoose} large />
    </section>
  );
}

function Candidates({
  list,
  chosen,
  busy,
  onChoose,
  large,
}: {
  list: Asset[];
  chosen: string | undefined;
  busy: boolean;
  onChoose: (id: string) => void;
  large?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={cx("wizard-candidates", large && "is-large")}>
      {busy && (
        <div className="wizard-candidate is-running" aria-label={t("characters.generating")} />
      )}
      {list.map((a) => (
        <button
          key={a.id}
          type="button"
          className={cx("wizard-candidate", chosen === a.id && "is-chosen")}
          aria-pressed={chosen === a.id}
          aria-label={t("characters.choose")}
          onClick={() => onChoose(a.id)}
        >
          <img src={thumbOf(a.id)} alt="" />
          {chosen === a.id && <Check aria-hidden />}
        </button>
      ))}
      {!busy && !list.length && <div className="wizard-candidate is-empty" />}
    </div>
  );
}
