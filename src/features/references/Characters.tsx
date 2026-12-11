import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Clapperboard,
  GraduationCap,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserRoundPlus,
  Wand2,
  X,
} from "lucide-react";
import { Command } from "cmdk";
import { Popover as P } from "radix-ui";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Select,
  Textarea,
  modelFilter,
  toast,
} from "../../components";
import { characterDelete, characterSave, type Character } from "../../core";
import { estimateCost, formatUsd } from "../../catalog/price";
import type { CatalogModel } from "../../catalog/types";
import { PROVIDERS, offerKey } from "../../data/catalog";
import { actions, budgetLeft, catalogOf, getState, live, useStudio } from "../../data/store";
import type { Asset } from "../../data/assets";
import {
  VIEWS,
  addImages,
  anchorsFor,
  characterOutfits,
  renameOutfitImages,
  type CharacterOutfit,
  isExtraView,
  setView,
  characterModels,
  portraitModels,
  recommendedFirst,
  recommendedRank,
  viewPrompt,
  type View,
} from "../../characters/characters";
import { isNewKey, putDraft, useDrafts } from "../../characters/draft";
import { runStep, stepEstimate, stepInput, type Step } from "../../characters/studio";
import {
  FIELDS,
  OUTFIT_SIDES,
  characterText,
  parseCharacter,
  parseFieldSuggestions,
  outfitName,
  outfitView,
  serializeCharacter,
  type Fields,
} from "../../characters/fields";
import { defaultPhrase, phraseOf } from "../../characters/phrase";
import type { CharacterImage } from "../../core";
import { runAi } from "../../prompt-ai/state";
import { inTauri } from "../../shell/window-controls";
import { AiModelLine } from "../prompt-ai/TaskChoice";
import { DeleteButton } from "./ReferencesPage";
import { AddImages, Lightbox, Thumb, thumbOf } from "./common";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

export function CharactersTab({
  onNew,
  onOpen,
  onOpenDraft,
}: {
  onNew: () => void;
  onOpen: (id: string) => void;
  onOpenDraft: (key: string) => void;
}) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const all = useDrafts();
  const drafts = all.filter((x) => isNewKey(x.key));
  const editing = new Set(all.map((x) => x.key));
  if (!characters.length && !drafts.length)
    return (
      <EmptyState
        icon={<UserRoundPlus />}
        title={t("characters.emptyTitle")}
        body={t("characters.emptyBody")}
        actions={
          <Button variant="primary" icon={<UserRoundPlus />} onClick={onNew}>
            {t("characters.new")}
          </Button>
        }
      />
    );
  return (
    <div className="char-grid">
      {drafts.map(({ key, draft }) => {
        const face =
          draft.chosen.face ??
          draft.candidates.face?.[0] ??
          Object.values(draft.candidates).flat()[0];
        return (
          <div key={key} className="char-card-wrap">
            <button type="button" className="char-card" onClick={() => onOpenDraft(key)}>
              {face ? <Thumb id={face} /> : <span className="ref-thumb ref-thumb-missing" />}
              <span className="t-strong">{draft.name.trim() || t("characters.untitled")}</span>
              <span className="t-mono fg-3 t-meta">
                {Object.keys(draft.pending).length
                  ? t("characters.draftRunning")
                  : t(`characters.step.${draft.step}`)}
              </span>
              <span>
                <Badge>{t("characters.draftBadge")}</Badge>
              </span>
            </button>
            <span className="char-card-delete">
              <DeleteButton
                label={t("characters.draftDelete")}
                confirm={t("characters.draftDeleteConfirm")}
                onConfirm={() => putDraft(key, null)}
              />
            </span>
          </div>
        );
      })}
      {characters.map((c) => {
        const face = c.images.find((i) => i.view === "face") ?? c.images[0];
        return (
          <button key={c.id} type="button" className="char-card" onClick={() => onOpen(c.id)}>
            {face ? <Thumb id={face.assetId} /> : <span className="ref-thumb ref-thumb-missing" />}
            <span className="t-strong">{c.name}</span>
            <span className="t-mono fg-3 t-meta">
              {t("characters.viewCount", { count: c.images.length })}
            </span>
            {editing.has(c.id) && (
              <span>
                <Badge>{t("characters.draftBadge")}</Badge>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Model choice with provider, price and the "suitable for characters" mark. */
export function ModelChoice({
  models,
  value,
  onChange,
  suitable,
  label,
}: {
  models: CatalogModel[];
  value: CatalogModel | undefined;
  onChange: (m: CatalogModel) => void;
  suitable?: (m: CatalogModel) => boolean;
  label: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const recommended = models.filter((m) => recommendedRank(m) >= 0);
  const rest = models.filter((m) => recommendedRank(m) < 0);
  const row = (m: CatalogModel) => (
    <span className="char-model-opt">
      {m.name}
      <span className="fg-3 t-mono">
        {PROVIDERS[m.provider] ?? m.provider}
        {m.priceHint ? ` · ${formatUsd(m.priceHint.usd)}` : ""}
      </span>
      {suitable?.(m) && <Badge tone="ok">{t("characters.suitable")}</Badge>}
    </span>
  );
  const item = (m: CatalogModel) => (
    <Command.Item
      key={offerKey(m)}
      value={offerKey(m)}
      keywords={[m.name, PROVIDERS[m.provider] ?? m.provider, m.family ?? ""]}
      className="menu-item"
      onSelect={() => {
        onChange(m);
        setOpen(false);
      }}
    >
      <span className="menu-check">
        {value && offerKey(value) === offerKey(m) && <Check aria-hidden />}
      </span>
      {row(m)}
    </Command.Item>
  );
  return (
    <P.Root open={open} onOpenChange={setOpen}>
      <P.Trigger className="select-trigger" aria-label={label}>
        <span className="char-model-value">{value ? row(value) : t("characters.noModel")}</span>
        <ChevronDown aria-hidden />
      </P.Trigger>
      <P.Portal>
        <P.Content
          className="popover cmd-popover char-model-pop"
          sideOffset={4}
          align="start"
          collisionPadding={8}
          style={{ padding: 0 }}
        >
          {/* Catalogs list hundreds of image models: search by name, provider or family. */}
          <Command className="cmd" loop filter={modelFilter}>
            <div className="cmd-input">
              <Search aria-hidden />
              <Command.Input placeholder={t("picker.search")} />
            </div>
            <Command.List className="cmd-list">
              <Command.Empty className="cmd-empty">{t("picker.noMatch")}</Command.Empty>
              {recommended.length > 0 && (
                <Command.Group heading={t("characters.recommended")}>
                  {recommended.map(item)}
                </Command.Group>
              )}
              <Command.Group heading={recommended.length ? t("characters.allModels") : undefined}>
                {rest.map(item)}
              </Command.Group>
            </Command.List>
          </Command>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}

/** Estimate line plus a budget check, as in the Composer. */
export function CostLine({ step }: { step: Step | null }) {
  return (
    <EstimateLine
      model={step?.model ?? null}
      input={step ? stepInput(step) : null}
      count={step?.count ?? 1}
    />
  );
}

/** Estimate (the provider's free quote when it has one) for any model and input, times `count`. */
export function EstimateLine({
  model,
  input,
  count,
}: {
  model: CatalogModel | null;
  input: Record<string, unknown> | null;
  count: number;
}) {
  const { t } = useTranslation();
  const left = useStudio(budgetLeft);
  const quoted = useQuote(model, input);
  const catalogEst = model && input ? estimateCost(model, input, count) : null;
  // The provider's quote (references included) is exact; per job, times the count.
  const est =
    quoted !== null && catalogEst
      ? { ...catalogEst, totalUsd: quoted * count, floor: false }
      : catalogEst;
  const over = est && left !== null && est.totalUsd > left + 1e-9;
  return (
    <span className={over ? "t-mono t-meta err-text" : "t-mono t-meta fg-2"}>
      {est
        ? t(
            over ? "characters.overBudget" : est.floor ? "characters.costFloor" : "characters.cost",
            {
              price: formatUsd(est.totalUsd),
            },
          )
        : t("composer.noPrice")}
    </span>
  );
}

/** Free quote for a model and input, refreshed when the input changes. */
function useQuote(
  model: CatalogModel | null,
  input: Record<string, unknown> | null,
): number | null {
  const [quote, setQuote] = useState<{ key: string; usd: number } | null>(null);
  const key = model && input ? `${offerKey(model)}|${JSON.stringify(input)}` : "";
  useEffect(() => {
    if (!model || !input) return;
    let alive = true;
    void live.quote(model, input).then((usd) => {
      if (alive && usd !== null) setQuote({ key, usd });
    });
    return () => {
      alive = false;
    };
    // `key` covers model and input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return quote?.key === key ? quote.usd : null;
}

export const overBudget = (step: Step) => {
  const est = stepEstimate(step);
  const left = budgetLeft(getState());
  return !!est && left !== null && est.totalUsd > left + 1e-9;
};

export function CharacterDetail({
  id,
  onBack,
  onTrain,
  onEdit,
  onMotion,
}: {
  id: string;
  onBack: () => void;
  onTrain: () => void;
  onEdit: () => void;
  onMotion: () => void;
}) {
  const { t } = useTranslation();
  const ch = useStudio((s) => s.characters.find((c) => c.id === id));
  const catalog = useStudio(catalogOf);
  const editModels = recommendedFirst(characterModels(catalog), (x) => x.model);
  const faceModels = portraitModels(catalog);
  const [model, setModel] = useState<CatalogModel | undefined>(editModels[0]?.model);
  const [faceModel, setFaceModel] = useState<CatalogModel | undefined>(faceModels[0]);
  const [busy, setBusy] = useState<View | null>(null);
  const [pending, setPending] = useState<{ view: View; asset: Asset } | null>(null);
  const loras = useStudio((s) => s.loras).filter((l) => l.characterId === id);
  // The id stays while the lightbox closes, so the image does not vanish mid-animation.
  const [zoom, setZoom] = useState({ open: false, id: "" });
  const [editing, setEditing] = useState(false);
  const [editingOutfit, setEditingOutfit] = useState<string | null>(null);

  if (!ch)
    return (
      <div className="page">
        <PanelHeader title={t("characters.title")} />
        <EmptyState
          icon={<UserRoundPlus />}
          title={t("characters.missing")}
          actions={<Button onClick={onBack}>{t("characters.back")}</Button>}
        />
      </div>
    );

  const spec = parseCharacter(ch.description);
  const stepFor = (view: View): Step | null => {
    const m = view === "face" ? faceModel : model;
    return m
      ? {
          view,
          model: m,
          prompt: viewPrompt(view, characterText(spec.fields)),
          refs: anchorsFor(view, ch.images),
          count: 1,
          character: ch.name,
        }
      : null;
  };

  const regenerate = (view: View) => {
    const step = stepFor(view);
    if (!step || busy) return;
    if (overBudget(step)) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setBusy(view);
    runStep(step)
      .then(
        (made) => {
          if (made[0]) setPending({ view, asset: made[0] });
        },
        fail(t("characters.generateFailed")),
      )
      .finally(() => setBusy(null));
  };

  const outfits = characterOutfits(ch);

  const extras = ch.images.filter((i) => isExtraView(i.view));
  // Lightbox order: the views as shown, then the free images, then the outfits.
  const gallery = [
    ...VIEWS.flatMap((v) => ch.images.filter((i) => i.view === v).map((i) => i.assetId)),
    ...extras.map((i) => i.assetId),
    ...outfits.flatMap((o) => o.images.map((i) => i.assetId)),
  ];
  const update = (images: CharacterImage[]) =>
    characterSave({ id: ch.id, name: ch.name, description: ch.description, images })
      .then(() => live.loadReferences())
      .catch(fail(t("characters.saveFailed")));
  /** Renames (with a new clothing prompt) or, with `to` null, deletes an outfit; its images stay as extras. */
  const changeOutfit = (from: string, to: { name: string; prompt: string } | null) => {
    const list = outfits
      .filter((o) => o.name !== from || to)
      .map((o) => (o.name === from && to ? to : { name: o.name, prompt: o.prompt }));
    return characterSave({
      id: ch.id,
      name: ch.name,
      description: serializeCharacter({ ...spec, outfits: list }),
      images: renameOutfitImages(ch.images, from, to && outfitName(to.name)),
    })
      .then(() => live.loadReferences())
      .then(
        () => {
          const c = getState().composer;
          if (c.character !== ch.id) return;
          if (c.outfit === from) actions.setOutfit(to ? outfitName(to.name) : undefined);
          else actions.setPhrase({});
        },
        fail(t("characters.saveFailed")),
      );
  };
  const manage = (assetId: string, view: string) => (
    <div className="char-manage">
      <Select
        compact
        aria-label={t("characters.category")}
        value={isExtraView(view) ? "none" : view}
        onValueChange={(v) => void update(setView(ch.images, assetId, v === "none" ? null : v))}
        options={[
          { value: "none", label: t("characters.noCategory") },
          ...VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) })),
          ...outfits.flatMap((o) =>
            OUTFIT_SIDES.map((side) => ({
              value: outfitView(o.name, side),
              label: t("characters.outfitSideOf", {
                name: o.name,
                side: t(`characters.side.${side}`),
              }),
            })),
          ),
        ]}
      />
      <IconButton
        size="sm"
        label={t("characters.removeImage")}
        icon={<Trash2 />}
        onClick={() => void update(ch.images.filter((i) => i.assetId !== assetId))}
      />
    </div>
  );
  const zoomThumb = (assetId: string, label: string) => (
    <button
      type="button"
      className="char-zoom"
      aria-label={t("characters.zoomOf", { view: label })}
      onClick={() => setZoom({ open: true, id: assetId })}
    >
      <Thumb id={assetId} />
    </button>
  );

  const keep = (c: Character, view: View, assetId: string) =>
    characterSave({
      id: c.id,
      name: c.name,
      description: c.description,
      images: [...c.images.filter((i) => i.view !== view), { view, assetId }],
    })
      .then(() => live.loadReferences())
      .then(() => setPending(null), fail(t("characters.saveFailed")));

  return (
    <div className="page">
      <PanelHeader
        title={ch.name}
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onBack}>
              {t("characters.back")}
            </Button>
            <Button size="sm" icon={<Pencil />} onClick={onEdit}>
              {t("characters.editInStudio")}
            </Button>
            <Button size="sm" icon={<Clapperboard />} onClick={onMotion}>
              {t("motion.open")}
            </Button>
            <Button size="sm" icon={<GraduationCap />} onClick={onTrain}>
              {t("characters.trainLora")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Wand2 />}
              onClick={() => actions.useCharacterNow(ch.id)}
            >
              {t("characters.useInComposer")}
            </Button>
            <DeleteButton
              label={t("characters.delete")}
              confirm={t("characters.deleteConfirm", { name: ch.name })}
              onConfirm={() =>
                characterDelete(ch.id)
                  .then(() => live.loadReferences())
                  .then(onBack, fail(t("characters.saveFailed")))
              }
            />
          </>
        }
      />
      <ScrollArea className="page-body">
        <div className="refs-col">
          {editing ? (
            <DetailsForm key={ch.updatedAt} ch={ch} onDone={() => setEditing(false)} />
          ) : (
            <div className="char-details">
              <dl className="char-fields">
                {FIELDS.filter((k) => spec.fields[k].trim()).map((k) => (
                  <div key={k}>
                    <dt className="t-label fg-3">{t(`characters.field.${k}`)}</dt>
                    <dd className="fg-2">{spec.fields[k]}</dd>
                  </div>
                ))}
                <div>
                  <dt className="t-label fg-3">{t("characters.phrase")}</dt>
                  <dd className="fg-2 t-mono">
                    {phraseOf(ch)}
                    {!spec.phrase && (
                      <span className="fg-3"> {t("characters.phraseDefaultTag")}</span>
                    )}
                  </dd>
                </div>
              </dl>
              <Button size="sm" icon={<Pencil />} onClick={() => setEditing(true)}>
                {t("characters.editDetails")}
              </Button>
            </div>
          )}
          {loras.length > 0 && (
            <div className="char-loras">
              <span className="t-label">{t("characters.loras")}</span>
              {loras.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  className="chip"
                  onClick={() => actions.useLora(l.id)}
                  title={t("loras.useInComposer")}
                >
                  {l.name}
                </button>
              ))}
            </div>
          )}
          <div className="char-models">
            <label className="t-label">{t("characters.portraitModel")}</label>
            <ModelChoice
              label={t("characters.portraitModel")}
              models={faceModels}
              value={faceModel}
              onChange={setFaceModel}
            />
            <label className="t-label">{t("characters.editModel")}</label>
            <ModelChoice
              label={t("characters.editModel")}
              models={editModels.map((x) => x.model)}
              suitable={(m) => !!editModels.find((x) => x.model === m)?.suitable}
              value={model}
              onChange={setModel}
            />
          </div>
          <div className="char-views">
            {VIEWS.map((view) => {
              const img = ch.images.find((i) => i.view === view);
              const step = stepFor(view);
              return (
                <div key={view} className="char-view">
                  {pending?.view === view ? (
                    <figure className="ref-thumb is-pending">
                      <img src={thumbOf(pending.asset.id)} alt="" />
                    </figure>
                  ) : img ? (
                    zoomThumb(img.assetId, t(`views.${view}`))
                  ) : (
                    <span className="ref-thumb ref-thumb-missing" />
                  )}
                  <span className="t-label">{t(`views.${view}`)}</span>
                  {pending?.view === view ? (
                    <div className="char-view-actions">
                      <Button
                        size="sm"
                        variant="primary"
                        icon={<Check />}
                        onClick={() => keep(ch, view, pending.asset.id)}
                      >
                        {t("characters.keep")}
                      </Button>
                      <Button size="sm" icon={<X />} onClick={() => setPending(null)}>
                        {t("characters.discard")}
                      </Button>
                    </div>
                  ) : (
                    <div className="char-view-actions">
                      {img && manage(img.assetId, view)}
                      <Button
                        size="sm"
                        icon={<RefreshCw />}
                        loading={busy === view}
                        disabled={
                          !step ||
                          (busy !== null && busy !== view) ||
                          (view !== "face" && !anchorsFor(view, ch.images).length)
                        }
                        onClick={() => regenerate(view)}
                      >
                        {t(img ? "characters.regenerate" : "characters.generate")}
                      </Button>
                      <CostLine step={step} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="char-extras">
            <span className="t-label">{t("characters.freeImages")}</span>
            <p className="t-meta fg-3">{t("characters.freeImagesHint")}</p>
            {extras.length > 0 && (
              <div className="char-extra-grid">
                {extras.map((i) => (
                  <figure key={i.assetId} className="char-extra">
                    {zoomThumb(i.assetId, t("characters.noCategory"))}
                    {manage(i.assetId, i.view)}
                  </figure>
                ))}
              </div>
            )}
            <AddImages onAdd={(ids) => void update(addImages(ch.images, ids))} />
          </div>
          {outfits.length > 0 && (
            <div className="char-outfits">
              <span className="t-label">{t("characters.outfits")}</span>
              {outfits.map((o) => (
                <div key={o.name} className="char-outfit">
                  {editingOutfit === o.name ? (
                    <OutfitForm
                      outfit={o}
                      taken={outfits.filter((x) => x !== o).map((x) => x.name)}
                      onSave={(next) =>
                        void changeOutfit(o.name, next).then(() => setEditingOutfit(null))
                      }
                      onCancel={() => setEditingOutfit(null)}
                    />
                  ) : (
                    <div className="char-outfit-info">
                      <p className="t-strong">{o.name}</p>
                      <p className="fg-2 t-meta">{o.prompt || t("characters.outfitNoPrompt")}</p>
                      <div className="char-outfit-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Pencil />}
                          onClick={() => setEditingOutfit(o.name)}
                        >
                          {t("characters.outfitEdit")}
                        </Button>
                        <DeleteButton
                          label={t("characters.outfitDelete")}
                          confirm={t("characters.outfitDeleteConfirm", { name: o.name })}
                          onConfirm={() => void changeOutfit(o.name, null)}
                        />
                      </div>
                    </div>
                  )}
                  <div className="char-outfit-views">
                    {o.images.map((i) => (
                      <figure key={i.view} className="char-outfit-view">
                        {zoomThumb(i.assetId, `${o.name} ${t(`characters.side.${i.side}`)}`)}
                        <figcaption className="t-micro t-mono fg-3">
                          {t(`characters.side.${i.side}`)}
                        </figcaption>
                        {manage(i.assetId, i.view)}
                      </figure>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
      <Lightbox
        open={zoom.open}
        list={gallery}
        id={zoom.id}
        onMove={(id) => setZoom({ open: true, id })}
        onClose={() => setZoom((z) => ({ ...z, open: false }))}
      />
    </div>
  );
}

/** Name and clothing prompt of one outfit, edited in place. */
function OutfitForm({
  outfit,
  taken,
  onSave,
  onCancel,
}: {
  outfit: CharacterOutfit;
  taken: string[];
  onSave: (next: { name: string; prompt: string }) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(outfit.name);
  const [prompt, setPrompt] = useState(outfit.prompt);
  const clash = taken.some((x) => x.toLowerCase() === outfitName(name).toLowerCase());
  return (
    <div className="char-outfit-edit">
      <Field
        label={t("characters.outfitName")}
        hint={clash ? t("characters.outfitClash") : undefined}
      >
        {(id) => (
          <Input
            id={id}
            autoFocus
            value={name}
            invalid={clash}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={t("characters.outfitPrompt")}>
        {(id) => (
          <Textarea id={id} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        )}
      </Field>
      <div className="char-edit-actions">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Check />}
          disabled={!outfitName(name) || clash}
          onClick={() => onSave({ name, prompt })}
        >
          {t("characters.saveDetails")}
        </Button>
      </div>
    </div>
  );
}

/** Name, fields and prompt phrase of a saved character, edited in place. */
function DetailsForm({ ch, onDone }: { ch: Character; onDone: () => void }) {
  const { t } = useTranslation();
  const spec = parseCharacter(ch.description);
  const [name, setName] = useState(ch.name);
  const [fields, setFields] = useState<Fields>(spec.fields);
  const [phrase, setPhrase] = useState(spec.phrase ?? "");
  const [saving, setSaving] = useState(false);
  const [writing, setWriting] = useState(false);
  const cancel = useRef<() => void>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const description = (p: string) =>
    serializeCharacter({ fields, outfits: spec.outfits, phrase: p });

  const generate = () => {
    if (!inTauri) {
      toast({ tone: "info", title: t("promptAi.desktopOnly") });
      return;
    }
    setWriting(true);
    cancel.current = runAi(
      "characterPhrase",
      { prompt: name.trim() || ch.name, modality: "image", note: description("") },
      {
        onText: () => undefined,
        onDone: (text) => {
          setWriting(false);
          const line = parseFieldSuggestions(text, 1)[0];
          if (line) setPhrase(line);
          else toast({ tone: "warn", title: t("promptAi.empty") });
        },
        onError: (e) => {
          setWriting(false);
          toast({
            tone: "err",
            title: t("promptAi.failed"),
            description: e === "noProvider" ? t("promptAi.noProviderBody") : e,
          });
        },
      },
    );
  };

  const save = () => {
    setSaving(true);
    characterSave({
      id: ch.id,
      name: name.trim(),
      description: description(phrase),
      images: ch.images,
    })
      .then(
        async () => {
          await live.loadReferences();
          // A Composer that uses this character picks up the new phrase.
          if (getState().composer.character === ch.id) actions.setPhrase({});
          onDone();
        },
        fail(t("characters.saveFailed")),
      )
      .finally(() => setSaving(false));
  };

  return (
    <div className="char-edit">
      <Field label={t("characters.name")}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
      </Field>
      {FIELDS.map((k) => (
        <Field key={k} label={t(`characters.field.${k}`)}>
          {(id) => (
            <Textarea
              id={id}
              rows={k === "general" ? 4 : 3}
              value={fields[k]}
              onChange={(e) => setFields({ ...fields, [k]: e.target.value })}
            />
          )}
        </Field>
      ))}
      <Field
        label={t("characters.phrase")}
        hint={t("characters.phraseHint", { phrase: defaultPhrase(name, description("")) })}
      >
        {(id) => (
          <Textarea
            id={id}
            rows={2}
            value={phrase}
            placeholder={defaultPhrase(name, description(""))}
            onChange={(e) => setPhrase(e.target.value)}
          />
        )}
      </Field>
      <div className="char-edit-ai">
        <Button size="sm" icon={<Sparkles />} loading={writing} onClick={generate}>
          {t("characters.phraseGenerate")}
        </Button>
        <AiModelLine task="character" label={t("characters.aiLine")} />
      </div>
      <div className="char-edit-actions">
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<Check />}
          loading={saving}
          disabled={!name.trim()}
          onClick={save}
        >
          {t("characters.saveDetails")}
        </Button>
      </div>
    </div>
  );
}
