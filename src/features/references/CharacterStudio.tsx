import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Dialog as D } from "radix-ui";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Users,
  WandSparkles,
  X,
} from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Segmented,
  Switch,
  Textarea,
  Tooltip,
  cx,
  toast,
  useIndicator,
} from "../../components";
import { characterSave, type Character } from "../../core";
import type { CatalogModel } from "../../catalog/types";
import { offerKey } from "../../data/catalog";
import { catalogOf, live, useStudio } from "../../data/store";
import { runAi } from "../../prompt-ai/state";
import type { AiAction, AiContext } from "../../prompt-ai/prompts";
import { inTauri } from "../../shell/window-controls";
import {
  OPTIONAL_VIEWS,
  TURN_VIEWS,
  characterModels,
  recommendedFirst,
  portraitModels,
  viewPrompt,
  type View,
} from "../../characters/characters";
import {
  FIELDS,
  OUTFIT_SIDES,
  characterText,
  emptyFields,
  fieldLabel,
  fieldsForAi,
  insertSuggestion,
  outfitName,
  outfitView,
  parseCharacter,
  parseExpand,
  parseFieldSuggestions,
  parseIdeas,
  parseOutfitView,
  serializeCharacter,
  type CharacterIdea,
  type FieldKey,
  type Fields,
  type OutfitSide,
} from "../../characters/fields";
import { runSampleAi } from "../../characters/sample-ai";
import { runStep, type Step } from "../../characters/studio";
import {
  STEPS,
  draftKey,
  freshDraft,
  getDraft,
  landResults,
  putDraft,
  rememberCount,
  resumePending,
  updateDraft,
  useDraft,
  type Draft,
  type OutfitDraft,
  type StepId,
} from "../../characters/draft";
import { AiModelLine } from "../prompt-ai/TaskChoice";
import { CostLine, ModelChoice, overBudget } from "./Characters";
import { fullOf, thumbOf } from "./common";

/** Image slots: base views by name, outfit shots as `o:<outfit key>:<side>`. */
type Slot = string;
const outfitSlot = (key: string, side: OutfitSide) => `o:${key}:${side}`;

/** `<draft key>|<slot>` of generations this session awaits itself (the rest resume from the library). */
const awaiting = new Set<string>();

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

/** The desktop app's prompt AI; canned answers in the browser (sample scenario). */
const ai = (action: AiAction, ctx: AiContext, h: Parameters<typeof runAi>[2]) =>
  inTauri ? runAi(action, ctx, h) : runSampleAi(action, ctx, h);

const now = () => Date.now();
const newKey = () => Math.random().toString(36).slice(2, 10);

/** Studio state of a saved character: its fields, outfits and chosen views. */
function fromCharacter(c: Character | undefined): Draft {
  const spec = c ? parseCharacter(c.description) : { fields: emptyFields(), outfits: [] };
  const outfits: OutfitDraft[] = spec.outfits.map((o) => ({ ...o, key: o.name, sides: false }));
  const chosen: Record<Slot, string> = {};
  for (const img of c?.images ?? []) {
    const o = parseOutfitView(img.view);
    if (!o) {
      chosen[img.view] = img.assetId;
      continue;
    }
    let d = outfits.find((x) => x.name === o.name);
    if (!d) outfits.push((d = { key: o.name, name: o.name, prompt: "", sides: false }));
    if (o.side !== "front") d.sides = true;
    chosen[outfitSlot(d.key, o.side)] = img.assetId;
  }
  const candidates = Object.fromEntries(Object.entries(chosen).map(([k, v]) => [k, [v]]));
  return freshDraft({
    fields: spec.fields,
    outfits,
    activeOutfit: outfits[0]?.key ?? "",
    chosen,
    candidates,
    extras: OPTIONAL_VIEWS.filter((v) => chosen[v]),
    name: c?.name ?? "",
  });
}

/**
 * Character Studio: element fields → face (pick one of several portraits) → body front, side and back
 * → outfits (optional) → save as a reference set. Every generation runs through the Composer's
 * preflight/budget/job path. With `character` it edits that character. The work in progress lives
 * in the draft store (per character, "new" for a new one), so it survives navigation and restarts.
 */
export function CharacterStudio({
  characterId,
  character,
  onClose,
  onSaved,
}: {
  /** Draft key; the character itself may still be loading. */
  characterId?: string;
  character?: Character;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { t } = useTranslation();
  const catalog = useStudio(catalogOf);
  // Recommended families first, so they are also the default choice.
  const edit = recommendedFirst(characterModels(catalog), (x) => x.model);
  const portraits = portraitModels(catalog);
  const key = draftKey(characterId);
  const [init] = useState(() => getDraft(key) ?? fromCharacter(character));
  const d = useDraft(key) ?? init;
  /** User edits: mark the draft dirty (Start over then asks first). */
  const patch = (fn: (x: Draft) => Draft) =>
    putDraft(key, { ...fn(getDraft(key) ?? init), dirty: true });
  const setter =
    <K extends keyof Draft>(k: K) =>
    (v: SetStateAction<Draft[K]>) =>
      patch((x) => ({
        ...x,
        [k]: typeof v === "function" ? (v as (p: Draft[K]) => Draft[K])(x[k]) : v,
      }));

  const { step, fields, outfits, activeOutfit, count, underwear, draft, extras } = d;
  const { candidates, chosen, name, pending: busy } = d;
  const setStep = setter("step");
  const setFields = setter("fields");
  const setActiveOutfit = setter("activeOutfit");
  const setUnderwear = setter("underwear");
  const setDraft = setter("draft");
  const setExtras = setter("extras");
  const setName = setter("name");
  const setChosen = setter("chosen");
  const setCount = (n: number) => {
    rememberCount(n);
    setter("count")(n);
  };
  const faceModel = portraits.find((m) => offerKey(m) === d.faceModel) ?? portraits[0];
  const editModel = edit.find((x) => offerKey(x.model) === d.editModel)?.model ?? edit[0]?.model;
  const setFaceModel = (m: CatalogModel) => setter("faceModel")(offerKey(m));
  const setEditModel = (m: CatalogModel) => setter("editModel")(offerKey(m));

  const [dir, setDir] = useState(1);
  const [saving, setSaving] = useState(false);
  const [zoom, setZoom] = useState<Slot | null>(null);
  const [zoomId, setZoomId] = useState<string>("");

  // Generations from before a restart: their results land once the library has them.
  const assets = useStudio((s) => s.assets);
  const library = useStudio((s) => s.library);
  const hasPending = Object.keys(busy).length > 0;
  useEffect(() => {
    if (!hasPending) return;
    updateDraft(key, (x) =>
      resumePending(x, assets, library === "ready", (slot) => awaiting.has(`${key}|${slot}`)),
    );
  }, [assets, library, key, hasPending]);

  const who = characterText(fields);
  const outfit = outfits.find((o) => o.key === activeOutfit);

  /** What one slot needs: the view it is shot as, its references, prompt and model. */
  const slotSpec = (slot: Slot) => {
    const o = /^o:(.+):(front|side|back)$/.exec(slot);
    if (o) {
      const d = outfits.find((x) => x.key === o[1]);
      const side = o[2] as OutfitSide;
      const view: View = side === "front" ? "body" : side;
      const refs = [
        chosen.face,
        side === "front" ? chosen.body : chosen[outfitSlot(o[1] ?? "", "front")],
      ];
      return {
        view,
        refs,
        model: editModel,
        prompt: viewPrompt(view, who, { outfit: d?.prompt ?? "" }),
      };
    }
    const view = slot as View;
    const refs =
      view === "face" ? [] : view === "body" ? [chosen.face] : [chosen.face, chosen.body];
    return {
      view,
      refs,
      model: view === "face" ? faceModel : editModel,
      prompt: viewPrompt(view, who, { underwear }),
    };
  };

  const stepOf = (slot: Slot): Step | null => {
    const s = slotSpec(slot);
    const refs = s.refs.filter((x): x is string => !!x);
    if (!s.model || refs.length !== s.refs.length) return null;
    return { view: s.view, model: s.model, prompt: s.prompt, refs, count, draft };
  };

  const generate = async (slots: Slot[]) => {
    const list = slots.filter((s) => !busy[s]);
    const steps = list.map(stepOf);
    if (!list.length || steps.some((s) => !s)) return;
    if (steps.some((s) => s && overBudget(s))) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    const since = now();
    patch((x) => ({
      ...x,
      pending: {
        ...x.pending,
        ...Object.fromEntries(list.map((s) => [s, { since, n: count, jobs: [] }])),
      },
    }));
    // Results go to the store, not to this component: they land even when the studio is closed.
    // Only into the draft that started them (Start over drops the pending entry).
    const ours = (x: Draft, slot: Slot) => x.pending[slot]?.since === since;
    await Promise.all(
      list.map((slot, i) => {
        const tag = `${key}|${slot}`;
        awaiting.add(tag);
        return runStep(steps[i] as Step, (jobs) =>
          updateDraft(key, (x) =>
            ours(x, slot)
              ? { ...x, pending: { ...x.pending, [slot]: { since, n: count, jobs } } }
              : x,
          ),
        )
          .then(
            (made) =>
              updateDraft(key, (x) =>
                ours(x, slot)
                  ? landResults(
                      x,
                      slot,
                      made.map((a) => a.id),
                    )
                  : x,
              ),
            (e: unknown) => {
              updateDraft(key, (x) => (ours(x, slot) ? landResults(x, slot, []) : x));
              fail(t("characters.generateFailed"))(e);
            },
          )
          .finally(() => awaiting.delete(tag));
      }),
    );
  };

  const choose = (slot: Slot, id: string) =>
    setChosen((c) => {
      const next = { ...c, [slot]: id };
      // A new face invalidates the body made from the old one.
      if (slot === "face" && c.face !== id) delete next.body;
      return next;
    });

  const outfitsToSave = outfits.filter((o) => outfitName(o.name));
  const names = outfitsToSave.map((o) => outfitName(o.name).toLowerCase());
  const duplicate = names.some((n, i) => names.indexOf(n) !== i);

  const save = () => {
    setSaving(true);
    const base = (["face", "body", ...TURN_VIEWS, ...extras] as Slot[])
      .filter((v) => chosen[v])
      .map((v) => ({ view: v, assetId: chosen[v] as string }));
    const dressed = outfitsToSave.flatMap((o) =>
      OUTFIT_SIDES.filter((s) => chosen[outfitSlot(o.key, s)]).map((s) => ({
        view: outfitView(o.name, s),
        assetId: chosen[outfitSlot(o.key, s)] as string,
      })),
    );
    characterSave({
      id: character?.id ?? null,
      name: name.trim(),
      description: serializeCharacter({ fields, outfits: outfitsToSave }),
      images: [...base, ...dressed],
    })
      .then(
        async (c) => {
          putDraft(key, null);
          await live.loadReferences();
          toast({ tone: "ok", title: t("characters.saved", { name: c.name }) });
          onSaved(c.id);
        },
        fail(t("characters.saveFailed")),
      )
      .finally(() => setSaving(false));
  };

  const filled = FIELDS.filter((k) => fields[k].trim()).length;
  const ready: Record<StepId, boolean> = {
    describe: filled > 0,
    face: !!chosen.face,
    body: !!chosen.body,
    outfit: true,
    save: true,
  };
  const index = STEPS.indexOf(step);
  const reachable = (i: number) => STEPS.slice(0, i).every((s) => ready[s]);
  const go = (to: StepId) => {
    setDir(STEPS.indexOf(to) >= index ? 1 : -1);
    setStep(to);
  };

  const addOutfit = () => {
    const k = newKey();
    patch((x) => ({
      ...x,
      outfits: [
        ...x.outfits,
        {
          key: k,
          name: t("characters.newOutfit", { n: x.outfits.length + 1 }),
          prompt: "",
          sides: false,
        },
      ],
      activeOutfit: k,
    }));
  };
  const patchOutfit = (k: string, change: Partial<OutfitDraft>) =>
    patch((x) => ({
      ...x,
      outfits: x.outfits.map((o) => (o.key === k ? { ...o, ...change } : o)),
    }));
  const removeOutfit = (k: string) =>
    patch((x) => ({
      ...x,
      outfits: x.outfits.filter((o) => o.key !== k),
      chosen: Object.fromEntries(
        Object.entries(x.chosen).filter(([s]) => !s.startsWith(`o:${k}:`)),
      ),
      activeOutfit:
        x.activeOutfit === k ? (x.outfits.find((o) => o.key !== k)?.key ?? "") : x.activeOutfit,
    }));

  /** Back to an empty draft (a new character) or to the saved character. */
  const startOver = () => {
    putDraft(key, fromCharacter(character));
    setDir(-1);
  };

  const openZoom = (slot: Slot, id: string) => {
    setZoom(slot);
    setZoomId(id);
  };
  // The chosen image may be missing from the list (older drafts): it is shown anyway.
  const zoomList = zoom
    ? [...new Set([...(candidates[zoom] ?? []), ...(chosen[zoom] ? [chosen[zoom]] : [])])]
    : [];

  /** Slots the action bar's Generate makes on this step. */
  const barSlots: Slot[] =
    step === "face"
      ? ["face"]
      : step === "body"
        ? chosen.body
          ? [...TURN_VIEWS, ...extras]
          : ["body"]
        : step === "outfit" && outfit
          ? chosen[outfitSlot(outfit.key, "front")] && outfit.sides
            ? [outfitSlot(outfit.key, "side"), outfitSlot(outfit.key, "back")]
            : [outfitSlot(outfit.key, "front")]
          : [];
  const barStep = barSlots[0] ? stepOf(barSlots[0]) : null;
  const barCost = barStep && { ...barStep, count: count * barSlots.length };
  const barBusy = barSlots.some((s) => busy[s]);
  const barLabel =
    step === "body"
      ? chosen.body
        ? t("characters.generateTurn", { count: barSlots.length })
        : t("characters.generateFront")
      : step === "outfit" && outfit && chosen[outfitSlot(outfit.key, "front")] && outfit.sides
        ? t("characters.generateTurn", { count: 2 })
        : t(
            candidates[barSlots[0] ?? ""]?.length
              ? "characters.generateMore"
              : "characters.generate",
          );
  const barDisabled =
    !barStep || (step === "outfit" && !outfit?.prompt.trim()) || barSlots.every((s) => busy[s]);

  const slotProps = (slot: Slot) => ({
    slot,
    candidates: candidates[slot] ?? [],
    chosen: chosen[slot],
    busy: busy[slot],
    onChoose: (id: string) => choose(slot, id),
    onZoom: (id: string) => openZoom(slot, id),
  });

  return (
    <div className="page cs">
      <PanelHeader
        title={
          character ? t("characters.editTitle", { name: character.name }) : t("characters.studio")
        }
        actions={
          <>
            <StartOver dirty={d.dirty} editing={!!character} onConfirm={startOver} />
            <Tooltip content={t("characters.closeHint")}>
              <Button size="sm" variant="ghost" icon={<X />} onClick={onClose}>
                {t("common.close")}
              </Button>
            </Tooltip>
          </>
        }
      />
      <div className="cs-main">
        <Rail
          step={step}
          ready={ready}
          reachable={reachable}
          onGo={go}
          filled={filled}
          chosen={chosen}
          outfits={outfits}
        />
        <ScrollArea className="cs-scroll">
          <div
            key={step}
            className="cs-stage"
            style={{ "--slide": `calc(${dir} * var(--slide-panel))` } as CSSProperties}
          >
            <div className="cs-adult">
              <span className="t-meta fg-3">{t("characters.adultOnly")}</span>
            </div>
            {step === "describe" && <DescribeStep fields={fields} onChange={setFields} />}

            {step === "face" && (
              <section className="cs-step">
                <StepHead n={2} title={t("characters.faceTitle")} body={t("characters.faceBody")} />
                <Gallery {...slotProps("face")} large />
              </section>
            )}

            {step === "body" && (
              <section className="cs-step">
                <StepHead n={3} title={t("characters.bodyTitle")} body={t("characters.bodyBody")}>
                  <Switch
                    label={t("characters.underwear")}
                    checked={underwear}
                    onCheckedChange={setUnderwear}
                  />
                </StepHead>
                <div className="cs-turn">
                  {(["body", ...TURN_VIEWS] as View[]).map((v) => (
                    <ViewColumn
                      key={v}
                      label={t(v === "body" ? "characters.front" : `views.${v}`)}
                      locked={v !== "body" && !chosen.body}
                      lockedHint={t("characters.needFront")}
                      onGenerate={() => void generate([v])}
                      canGenerate={!!stepOf(v)}
                      {...slotProps(v)}
                    />
                  ))}
                </div>
                <div className="cs-extras">
                  <span className="t-label">{t("characters.extras")}</span>
                  <span className="t-meta fg-3">{t("characters.extrasHint")}</span>
                  <div className="cs-extras-checks">
                    {OPTIONAL_VIEWS.map((v) => (
                      <Checkbox
                        key={v}
                        label={t(`views.${v}`)}
                        checked={extras.includes(v)}
                        onCheckedChange={(on) =>
                          setExtras(on ? [...extras, v] : extras.filter((x) => x !== v))
                        }
                      />
                    ))}
                  </div>
                </div>
                {extras.length > 0 && (
                  <div className="cs-turn">
                    {extras.map((v) => (
                      <ViewColumn
                        key={v}
                        label={t(`views.${v}`)}
                        locked={!chosen.body}
                        lockedHint={t("characters.needFront")}
                        onGenerate={() => void generate([v])}
                        canGenerate={!!stepOf(v)}
                        {...slotProps(v)}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}

            {step === "outfit" && (
              <section className="cs-step">
                <StepHead
                  n={4}
                  title={t("characters.outfitTitle")}
                  body={t("characters.outfitBody")}
                />
                <OutfitTabs
                  outfits={outfits}
                  active={activeOutfit}
                  chosen={chosen}
                  onPick={setActiveOutfit}
                  onAdd={addOutfit}
                />
                {outfit ? (
                  <div key={outfit.key} className="cs-outfit">
                    <div className="cs-outfit-head">
                      <Input
                        aria-label={t("characters.outfitName")}
                        value={outfit.name}
                        onChange={(e) => patchOutfit(outfit.key, { name: e.target.value })}
                      />
                      <Switch
                        label={t("characters.outfitSides")}
                        checked={outfit.sides}
                        onCheckedChange={(on) => patchOutfit(outfit.key, { sides: on })}
                      />
                      <IconButton
                        label={t("characters.removeOutfit")}
                        icon={<Trash2 />}
                        onClick={() => removeOutfit(outfit.key)}
                      />
                    </div>
                    <FieldCard
                      field="outfit"
                      label={t("characters.field.outfit")}
                      placeholder={t("characters.fieldHint.outfit")}
                      value={outfit.prompt}
                      onChange={(v) => patchOutfit(outfit.key, { prompt: v })}
                      context={() =>
                        `${fieldsForAi(fields)}\nOutfit: ${outfit.prompt || "(empty)"}`
                      }
                      wide
                    />
                    <div className="cs-turn">
                      {(outfit.sides ? OUTFIT_SIDES : (["front"] as const)).map((s) => {
                        const slot = outfitSlot(outfit.key, s);
                        return (
                          <ViewColumn
                            key={slot}
                            label={t(s === "front" ? "characters.front" : `views.${s}`)}
                            locked={s !== "front" && !chosen[outfitSlot(outfit.key, "front")]}
                            lockedHint={t("characters.needFront")}
                            onGenerate={() => void generate([slot])}
                            canGenerate={!!stepOf(slot) && !!outfit.prompt.trim()}
                            {...slotProps(slot)}
                          />
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="cs-empty-outfit">
                    <p className="fg-2">{t("characters.noOutfits")}</p>
                    <Button icon={<Plus />} onClick={addOutfit}>
                      {t("characters.addOutfit")}
                    </Button>
                  </div>
                )}
              </section>
            )}

            {step === "save" && (
              <section className="cs-step">
                <StepHead n={5} title={t("characters.saveTitle")} body={t("characters.saveBody")} />
                <div className="cs-name">
                  <label className="t-label" htmlFor="cs-name">
                    {t("characters.name")}
                  </label>
                  <Input
                    id="cs-name"
                    value={name}
                    placeholder={t("characters.nameHint")}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                {duplicate && <p className="t-meta err-text">{t("characters.duplicateOutfits")}</p>}
              </section>
            )}
          </div>
        </ScrollArea>
        <Sheet
          name={name}
          who={filled ? who : ""}
          prompt={barSlots[0] ? slotSpec(barSlots[0]).prompt : ""}
          chosen={chosen}
          extras={extras}
          outfits={outfits}
          onZoom={(slot) => chosen[slot] && openZoom(slot, chosen[slot])}
        />
      </div>
      <Lightbox
        open={!!zoom}
        list={zoomList}
        id={zoomId}
        chosen={zoom ? chosen[zoom] : undefined}
        onMove={setZoomId}
        onPick={(id) => {
          if (zoom) choose(zoom, id);
          setZoom(null);
        }}
        onClose={() => setZoom(null)}
      />
      <div className="cs-bar">
        <Button
          icon={<ArrowLeft />}
          disabled={index === 0}
          onClick={() => go(STEPS[index - 1] ?? "describe")}
        >
          {t("characters.backStep")}
        </Button>
        {barSlots.length > 0 ? (
          <div className="cs-bar-gen">
            <ModelChoice
              label={step === "face" ? t("characters.portraitModel") : t("characters.editModel")}
              models={step === "face" ? portraits : edit.map((x) => x.model)}
              suitable={
                step === "face" ? undefined : (m) => !!edit.find((x) => x.model === m)?.suitable
              }
              value={step === "face" ? faceModel : editModel}
              onChange={step === "face" ? setFaceModel : setEditModel}
            />
            <Segmented
              mono
              aria-label={t("characters.variants")}
              value={String(count)}
              onValueChange={(v) => setCount(Number(v))}
              options={["1", "2", "3", "4"].map((v) => ({ value: v, label: `×${v}` }))}
            />
            <Tooltip content={t("characters.draftHint")}>
              <span>
                <Switch
                  label={t("characters.draftShort")}
                  checked={draft}
                  onCheckedChange={setDraft}
                />
              </span>
            </Tooltip>
            <CostLine step={barCost} />
          </div>
        ) : (
          <span className="cs-bar-gen" />
        )}
        <div className="cs-bar-end">
          {barSlots.length > 0 && (
            <Button
              variant={ready[step] && step !== "outfit" ? "secondary" : "primary"}
              icon={<WandSparkles />}
              loading={barBusy}
              disabled={barDisabled}
              onClick={() => void generate(barSlots)}
            >
              {barLabel}
            </Button>
          )}
          {step === "save" ? (
            <Button
              variant="primary"
              icon={<Save />}
              loading={saving}
              disabled={!inTauri || !name.trim() || !chosen.face || duplicate}
              onClick={save}
            >
              {t("characters.saveAction")}
            </Button>
          ) : (
            <Button
              variant={ready[step] && (step !== "outfit" || !outfit) ? "primary" : "secondary"}
              icon={<ArrowRight />}
              disabled={!ready[step]}
              onClick={() => go(STEPS[index + 1] ?? "save")}
            >
              {t(step === "outfit" && !outfits.length ? "characters.skip" : "characters.next")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function StepHead({
  n,
  title,
  body,
  children,
}: {
  n: number;
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <header className="cs-head">
      <span className="cs-head-n t-mono">{String(n).padStart(2, "0")}</span>
      <div>
        <h2 className="t-page">{title}</h2>
        <p className="fg-2">{body}</p>
      </div>
      {children && <div className="cs-head-aux">{children}</div>}
    </header>
  );
}

function Rail({
  step,
  ready,
  reachable,
  onGo,
  filled,
  chosen,
  outfits,
}: {
  step: StepId;
  ready: Record<StepId, boolean>;
  reachable: (i: number) => boolean;
  onGo: (s: StepId) => void;
  filled: number;
  chosen: Record<Slot, string>;
  outfits: OutfitDraft[];
}) {
  const { t } = useTranslation();
  const ind = useIndicator<HTMLOListElement>('[aria-current="step"]');
  const thumbs: Record<StepId, string[]> = {
    describe: [],
    face: [chosen.face].filter((x): x is string => !!x),
    body: ["body", ...TURN_VIEWS].map((v) => chosen[v]).filter((x): x is string => !!x),
    outfit: outfits.map((o) => chosen[outfitSlot(o.key, "front")]).filter((x): x is string => !!x),
    save: [],
  };
  const index = STEPS.indexOf(step);
  return (
    <nav className="cs-rail" aria-label={t("characters.steps")}>
      <ol ref={ind} className="ind ind-fill">
        {STEPS.map((s, i) => {
          const state = i === index ? "current" : i < index && ready[s] ? "done" : "next";
          return (
            <li key={s} aria-current={i === index ? "step" : undefined} data-state={state}>
              <button type="button" disabled={!reachable(i)} onClick={() => onGo(s)}>
                <span className="cs-rail-n t-mono">
                  {state === "done" ? <Check aria-hidden /> : i + 1}
                </span>
                <span className="cs-rail-label">
                  {t(`characters.step.${s}`)}
                  <span className="t-meta fg-3">
                    {s === "describe"
                      ? t("characters.fieldsFilled", { count: filled, total: FIELDS.length })
                      : s === "outfit"
                        ? t("characters.outfitCount", { count: outfits.length })
                        : t(`characters.stepHint.${s}`)}
                  </span>
                </span>
              </button>
              {thumbs[s].length > 0 && (
                <span className="cs-rail-thumbs">
                  {thumbs[s].slice(0, 4).map((id) => (
                    <img key={id} src={thumbOf(id)} alt="" />
                  ))}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Sheet({
  name,
  who,
  prompt,
  chosen,
  extras,
  outfits,
  onZoom,
}: {
  name: string;
  who: string;
  prompt: string;
  chosen: Record<Slot, string>;
  extras: View[];
  outfits: OutfitDraft[];
  onZoom: (slot: Slot) => void;
}) {
  const { t } = useTranslation();
  const slot = (key: Slot, label: string, portrait?: boolean) => {
    const id = chosen[key];
    return (
      <figure className={cx("cs-sheet-slot", portrait && "is-portrait", !id && "is-empty")}>
        {id && (
          <button
            type="button"
            className="cs-sheet-zoom"
            aria-label={t("characters.zoomOf", { view: label })}
            onClick={() => onZoom(key)}
          >
            <img key={id} src={thumbOf(id)} alt="" />
          </button>
        )}
        <figcaption className="t-micro t-mono">{label}</figcaption>
      </figure>
    );
  };
  const dressed = outfits.filter((o) => OUTFIT_SIDES.some((s) => chosen[outfitSlot(o.key, s)]));
  return (
    <aside className="cs-sheet" aria-label={t("characters.sheet")}>
      <ScrollArea className="cs-sheet-scroll">
        <div className="cs-sheet-body">
          <div className="cs-sheet-title">
            <span className="t-label fg-3">{t("characters.sheet")}</span>
            <span className="t-panel">{name.trim() || t("characters.unnamed")}</span>
          </div>
          {slot("face", t("views.face"), true)}
          <span className="t-label fg-3">{t("characters.turnaround")}</span>
          <div className="cs-sheet-row">
            {slot("body", t("characters.front"))}
            {TURN_VIEWS.map((v) => (
              <span key={v} className="cs-sheet-cell">
                {slot(v, t(`views.${v}`))}
              </span>
            ))}
          </div>
          {extras.length > 0 && (
            <div className="cs-sheet-row">
              {extras.map((v) => (
                <span key={v} className="cs-sheet-cell">
                  {slot(v, t(`views.${v}`))}
                </span>
              ))}
            </div>
          )}
          {dressed.length > 0 && <span className="t-label fg-3">{t("characters.outfits")}</span>}
          {dressed.map((o) => (
            <div key={o.key} className="cs-sheet-outfit">
              <span className="t-meta fg-2">{outfitName(o.name)}</span>
              <div className="cs-sheet-row">
                {OUTFIT_SIDES.filter((s) => chosen[outfitSlot(o.key, s)]).map((s) => (
                  <span key={s} className="cs-sheet-cell">
                    {slot(
                      outfitSlot(o.key, s),
                      t(s === "front" ? "characters.front" : `views.${s}`),
                    )}
                  </span>
                ))}
              </div>
            </div>
          ))}
          <details className="cs-sheet-prompt" open={!!who}>
            <summary className="t-label">
              <ChevronRight aria-hidden />
              {t("characters.promptPreview")}
            </summary>
            <p className="t-mono t-meta fg-2">{who || t("characters.promptEmpty")}</p>
            {prompt && who && <p className="t-mono t-meta fg-3">{prompt}</p>}
          </details>
        </div>
      </ScrollArea>
    </aside>
  );
}

function OutfitTabs({
  outfits,
  active,
  chosen,
  onPick,
  onAdd,
}: {
  outfits: OutfitDraft[];
  active: string;
  chosen: Record<Slot, string>;
  onPick: (key: string) => void;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  const ind = useIndicator<HTMLDivElement>('[aria-pressed="true"]', true);
  return (
    <div className="cs-outfit-tabs">
      <div ref={ind} className="ind ind-line cs-outfit-list">
        {outfits.map((o) => {
          const front = chosen[outfitSlot(o.key, "front")];
          return (
            <button
              key={o.key}
              type="button"
              aria-pressed={o.key === active}
              className="cs-outfit-tab"
              onClick={() => onPick(o.key)}
            >
              {front ? <img src={thumbOf(front)} alt="" /> : <span className="cs-outfit-dot" />}
              {outfitName(o.name) || t("characters.unnamed")}
            </button>
          );
        })}
      </div>
      <Button size="sm" variant="ghost" icon={<Plus />} onClick={onAdd}>
        {t("characters.addOutfit")}
      </Button>
    </div>
  );
}

/** Streams prompt-AI field suggestions; complete lines become chips as they arrive. */
function useSuggestions() {
  const [chips, setChips] = useState<{ text: string; leaving?: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const cancel = useRef<() => void>(undefined);
  const { t } = useTranslation();
  useEffect(() => () => cancel.current?.(), []);
  const show = (list: string[]) =>
    setChips((prev) => {
      const kept = prev.filter((c) => list.includes(c.text));
      return [
        ...kept,
        ...list.filter((s) => !kept.some((c) => c.text === s)).map((text) => ({ text })),
      ];
    });
  const run = (field: string, note: string) => {
    cancel.current?.();
    setBusy(true);
    setChips([]);
    cancel.current = ai(
      "characterField",
      { prompt: "", modality: "image", field, note },
      {
        onText: (text) => show(parseFieldSuggestions(text.slice(0, text.lastIndexOf("\n") + 1))),
        onDone: (text) => {
          setBusy(false);
          const list = parseFieldSuggestions(text);
          show(list);
          if (!list.length) toast({ tone: "warn", title: t("promptAi.empty") });
        },
        onError: (e) => {
          setBusy(false);
          toast({
            tone: "err",
            title: t("promptAi.failed"),
            description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
          });
        },
      },
    );
  };
  /** Chips leave with a short exit animation (the timeout keeps reduced motion working). */
  const drop = (text?: string) => {
    setChips((l) =>
      l.map((c) => (text === undefined || c.text === text ? { ...c, leaving: true } : c)),
    );
    setTimeout(() => setChips((l) => l.filter((c) => !c.leaving)), 160);
  };
  return { chips, busy, run, drop };
}

function FieldCard({
  field,
  label,
  placeholder,
  value,
  onChange,
  context,
  optional,
  wide,
  locked,
}: {
  field: FieldKey | "outfit";
  label: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  /** What the prompt AI knows about the character, read when Suggest is pressed. */
  context: () => string;
  optional?: boolean;
  wide?: boolean;
  locked?: boolean;
}) {
  const { t } = useTranslation();
  const s = useSuggestions();
  const id = `cs-field-${field}`;
  return (
    <div className={cx("cs-field", wide && "is-wide", locked && "is-locked")}>
      <div className="cs-field-head">
        <label className="t-label" htmlFor={id}>
          {label}
        </label>
        {optional && <span className="t-micro fg-3">{t("characters.optional")}</span>}
        <Button
          size="sm"
          variant="ghost"
          icon={<Sparkles />}
          loading={s.busy}
          disabled={locked}
          aria-label={t("characters.suggestFor", { field: label })}
          onClick={() => s.run(fieldLabel(field), context())}
        >
          {t("characters.suggestField")}
        </Button>
      </div>
      <Textarea
        id={id}
        className="cs-field-input"
        placeholder={placeholder}
        value={value}
        readOnly={locked}
        onChange={(e) => onChange(e.target.value)}
      />
      {s.chips.length > 0 && (
        <div className="cs-chips">
          {s.chips.map((c) => (
            <button
              key={c.text}
              type="button"
              className={cx("cs-chip", c.leaving && "is-leaving")}
              onClick={() => {
                onChange(insertSuggestion(value, c.text));
                s.drop(c.text);
              }}
            >
              <Plus aria-hidden />
              {c.text}
            </button>
          ))}
          {!s.busy && (
            <IconButton
              size="sm"
              label={t("characters.dismiss")}
              icon={<X />}
              onClick={() => s.drop()}
            />
          )}
        </div>
      )}
    </div>
  );
}

function DescribeStep({
  fields,
  onChange,
}: {
  fields: Fields;
  onChange: Dispatch<SetStateAction<Fields>>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<"expand" | "suggest" | null>(null);
  const [ideas, setIdeas] = useState<CharacterIdea[]>([]);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const filled = FIELDS.some((k) => fields[k].trim());

  const run = (kind: "expand" | "suggest") => {
    setBusy(kind);
    if (kind === "suggest") setIdeas([]);
    const onError = (e: string) => {
      setBusy(null);
      toast({
        tone: "err",
        title: t("promptAi.failed"),
        description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
      });
    };
    cancel.current = ai(
      kind === "expand" ? "characterExpand" : "characterSuggest",
      { prompt: "", modality: "image", note: filled ? fieldsForAi(fields) : "" },
      {
        onText: () => undefined,
        onDone: (text) => {
          setBusy(null);
          if (kind === "expand") {
            const got = parseExpand(text);
            if (!Object.keys(got).length) toast({ tone: "warn", title: t("promptAi.empty") });
            // Fields the AI left empty keep what the user wrote.
            else onChange((f) => ({ ...f, ...got }));
          } else {
            const list = parseIdeas(text);
            setIdeas(list);
            if (!list.length) toast({ tone: "warn", title: t("promptAi.empty") });
          }
        },
        onError,
      },
    );
  };

  return (
    <section className="cs-step">
      <StepHead n={1} title={t("characters.describeTitle")} body={t("characters.describeBody")}>
        <Button
          icon={<Sparkles />}
          loading={busy === "expand"}
          disabled={!filled || !!busy}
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
      </StepHead>
      <AiModelLine task="character" label={t("characters.aiLine")} />
      {(ideas.length > 0 || busy === "suggest") && (
        <div className="cs-ideas">
          {busy === "suggest"
            ? [0, 1, 2, 3].map((i) => <span key={i} className="cs-idea skeleton" />)
            : ideas.map((idea) => (
                <button
                  key={idea.name}
                  type="button"
                  className="cs-idea"
                  onClick={() => {
                    onChange({ ...emptyFields(), ...idea.fields });
                    setIdeas([]);
                  }}
                >
                  <span className="t-strong">{idea.name}</span>
                  <span className="t-meta fg-2">
                    {[idea.fields.general, idea.fields.hair].filter(Boolean).join(" · ")}
                  </span>
                  <span className="cs-idea-use t-label">{t("characters.useSuggestion")}</span>
                </button>
              ))}
        </div>
      )}
      <div className="cs-fields">
        {FIELDS.map((k) => (
          <FieldCard
            key={k}
            field={k}
            label={t(`characters.field.${k}`)}
            placeholder={t(`characters.fieldHint.${k}`)}
            value={fields[k]}
            onChange={(v) => onChange((f) => ({ ...f, [k]: v }))}
            context={() => fieldsForAi(fields)}
            optional={k === "features" || k === "general"}
            wide={k === "general"}
            locked={busy === "expand"}
          />
        ))}
      </div>
    </section>
  );
}

function ViewColumn({
  label,
  locked,
  lockedHint,
  onGenerate,
  canGenerate,
  ...g
}: {
  label: string;
  locked: boolean;
  lockedHint: string;
  onGenerate: () => void;
  canGenerate: boolean;
} & GalleryProps) {
  const { t } = useTranslation();
  return (
    <div className={cx("cs-col", locked && "is-locked")}>
      <div className="cs-col-head">
        <span className="t-label">{label}</span>
        {g.chosen && <Check aria-hidden className="cs-col-ok" />}
        <Button
          size="sm"
          variant="ghost"
          icon={<WandSparkles />}
          disabled={locked || !canGenerate || !!g.busy}
          onClick={onGenerate}
        >
          {t(g.candidates.length ? "characters.generateMore" : "characters.generate")}
        </Button>
      </div>
      {locked && !g.candidates.length ? (
        <div className="cs-locked t-meta fg-3">{lockedHint}</div>
      ) : (
        <Gallery {...g} />
      )}
    </div>
  );
}

interface GalleryProps {
  slot: Slot;
  candidates: string[];
  chosen: string | undefined;
  busy: { since: number; n: number } | undefined;
  onChoose: (id: string) => void;
  onZoom: (id: string) => void;
  large?: boolean;
}

function Gallery({ slot, candidates, chosen, busy, onChoose, onZoom, large }: GalleryProps) {
  const { t } = useTranslation();
  return (
    <div className={cx("cs-gallery", large && "is-large", slot === "face" && "is-square")}>
      {busy &&
        Array.from({ length: busy.n }, (_, i) => (
          <Pending key={`p${i}`} since={busy.since} i={i} />
        ))}
      {candidates.map((id) => (
        <div key={id} className="cs-cand-wrap">
          <button
            type="button"
            className={cx("cs-cand", chosen === id && "is-chosen")}
            aria-pressed={chosen === id}
            aria-label={t("characters.choose")}
            onClick={() => onChoose(id)}
            onKeyDown={(e) => {
              // Space looks (like Quick Look), Enter chooses.
              if (e.key !== " ") return;
              e.preventDefault();
              onZoom(id);
            }}
            // WebKit activates buttons on Space keyup: without this Space would also choose.
            onKeyUp={(e) => e.key === " " && e.preventDefault()}
          >
            <img src={thumbOf(id)} alt="" />
            <span className="cs-cand-mark t-label">
              <Check aria-hidden />
              {t("characters.chosen")}
            </span>
          </button>
          <IconButton
            size="sm"
            className="cs-cand-zoom"
            label={t("characters.zoom")}
            icon={<Maximize2 />}
            onClick={() => onZoom(id)}
          />
        </div>
      ))}
      {!busy && !candidates.length && (
        <div className="cs-cand is-empty">
          <WandSparkles aria-hidden />
          <span className="t-meta fg-3">{t("characters.emptyGallery")}</span>
        </div>
      )}
    </div>
  );
}

/** A candidate still being generated: shimmer plus elapsed seconds. */
function Pending({ since, i }: { since: number; i: number }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <div
      className="cs-cand is-running skeleton"
      style={{ "--i": i } as CSSProperties}
      aria-label={t("characters.generating")}
    >
      <span className="cs-cand-time t-mono t-meta">
        {t("characters.elapsed", { s: Math.max(0, Math.round((now - since) / 1000)) })}
      </span>
    </div>
  );
}

/** Confirms before throwing away work; without changes it starts over at once. */
function StartOver({
  dirty,
  editing,
  onConfirm,
}: {
  dirty: boolean;
  editing: boolean;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = t(editing ? "characters.revert" : "characters.startOver");
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant="ghost" icon={<RotateCcw />} disabled={!dirty}>
          {label}
        </Button>
      }
      title={label}
      description={t(editing ? "characters.revertConfirm" : "characters.startOverConfirm")}
      footer={
        <>
          <Button onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            onClick={() => {
              setOpen(false);
              onConfirm();
            }}
          >
            {t("characters.discardDraft")}
          </Button>
        </>
      }
    />
  );
}

/** Full-size view of a slot's candidates: arrows step, Esc closes, "Use this" picks. */
function Lightbox({
  open,
  list,
  id,
  chosen,
  onMove,
  onPick,
  onClose,
}: {
  open: boolean;
  list: string[];
  id: string;
  chosen: string | undefined;
  onMove: (id: string) => void;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const i = Math.max(0, list.indexOf(id));
  const move = (by: number) => {
    const next = list[(i + by + list.length) % list.length];
    if (next) onMove(next);
  };
  const src = id ? fullOf(id) : undefined;
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="dialog-scrim" />
        <D.Content
          className="dialog cs-lightbox"
          aria-describedby={undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              move(e.key === "ArrowRight" ? 1 : -1);
            }
          }}
        >
          <div className="dialog-head">
            <div>
              <D.Title className="t-panel">{t("characters.lightbox")}</D.Title>
              <span className="t-mono t-meta fg-3">
                {t("characters.lightboxCount", { i: i + 1, n: list.length })}
              </span>
            </div>
            <D.Close asChild>
              <IconButton label={t("common.close")} icon={<X />} size="sm" />
            </D.Close>
          </div>
          <div className="stage cs-lightbox-stage">{src && <img key={id} src={src} alt="" />}</div>
          <div className="dialog-foot">
            <IconButton
              label={t("characters.prevImage")}
              icon={<ChevronLeft />}
              disabled={list.length < 2}
              onClick={() => move(-1)}
            />
            <IconButton
              label={t("characters.nextImage")}
              icon={<ChevronRight />}
              disabled={list.length < 2}
              onClick={() => move(1)}
            />
            <span className="cs-lightbox-gap" />
            <Button
              variant="primary"
              icon={<Check />}
              disabled={chosen === id}
              onClick={() => onPick(id)}
            >
              {t(chosen === id ? "characters.chosen" : "characters.useThis")}
            </Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
