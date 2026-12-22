/**
 * The editor's AI surface: a prompt bar that floats under the selection (docked to the bottom without
 * one), the variants strip of a generative layer, and the generative layer's Properties section.
 * Every paid step shows its price and runs only on an explicit Run click.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Check,
  ChevronDown,
  CircleHelp,
  Copy,
  Eye,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  Plus,
} from "lucide-react";
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  ModelSelect,
  Section,
  Select,
  Switch,
  Textarea,
  cx,
} from "../../../components";
import type { TKey } from "../../../i18n";
import { formatUsd } from "../../../catalog/price";
import { loadIntel } from "../../../catalog/intel";
import type { CatalogModel } from "../../../catalog/types";
import { catalogOf, getState, useStudio } from "../../../data/store";
import { offerKey } from "../../../data/catalog";
import { modelChoices } from "../../composer/options";
import { openOnboarding } from "../../onboarding/state";
import { AssetPicker, fullOf } from "../../references/common";
import {
  findLayer,
  removeLayers,
  updateLayer,
  type GenerativeLayer,
  type PixelRef,
} from "../document";
import { isEmpty, selBounds } from "../selection/selection";
import { useEd } from "../store";
import { docToCss } from "../tools/view";
import { layerBox, type Ctx } from "../actions";
import { blobGet } from "../storage";
import {
  ACTIONS,
  ACTION_DEFS,
  ACTION_GROUPS,
  GROUPS,
  editStyle,
  isCommand,
  type ActionId,
  type Sides,
} from "./actions";
import {
  choicesFor,
  defaultChoice,
  effectKey,
  modelsFor,
  picksFor,
  resolveChoice,
  unavailable,
  whyKey,
} from "./guide";
import { snapSize, sidesForAspect, type Rect } from "./region";
import {
  cancelLocalRun,
  chooseVariant,
  estimate,
  priceInput,
  regionFor,
  type RunSpec,
} from "./run";
import { aiPrefs, setAiPrefs, setLast, useAiPrefs } from "./prefs";
import { LoraPick, loraInput, type PickedLora } from "./LoraPick";
import { live } from "../../../data/store";
import { editorSamples } from "./samples";
import { setAi, startRun, useAi } from "./state";
import { isLocal, localOffers } from "../local/catalog";
import { modelsState, useLocalModels } from "../local/models";
import { PART_CLASSES, type Part } from "../local/infer";
import { DownloadButton } from "../local/ModelDownload";
import { AiPresetsMenu } from "../panels/Presets";

const EXPAND_PRESETS = ["grow", "16:9", "4:5", "1:1", "9:16"] as const;
export type ExpandPreset = (typeof EXPAND_PRESETS)[number];

/** Pixels per side for an Expand preset on a `w`×`h` canvas. */
export function expandSides(p: ExpandPreset, w: number, h: number): Sides {
  if (p === "grow") {
    const x = Math.round(w * 0.125);
    const y = Math.round(h * 0.125);
    return { left: x, right: x, top: y, bottom: y };
  }
  const [a, b] = p.split(":").map(Number);
  return sidesForAspect(w, h, (a ?? 1) / (b ?? 1));
}

/** Catalog for the editor: the live one, or the samples plus the editor's own in the preview. */
export function useEditorCatalog(): CatalogModel[] {
  const live = useStudio((s) => s.scenario === "live");
  const cat = useStudio((s) => catalogOf(s));
  const locals = useLocalModels((s) => s.list);
  return useMemo(
    () => [...(live ? cat : [...cat, ...editorSamples()]), ...localOffers(locals)],
    [live, cat, locals],
  );
}

/** The task a model runs an action as (the picker's grouping and Elo board). */
const taskFor = (a: ActionId) => (m: CatalogModel) =>
  ACTION_DEFS[a].tasks.find((t) => m.tasks.includes(t)) ??
  (m.tasks.includes("edit") ? "edit" : m.tasks[0]);

/** The action's label: the instruction edit names what it changes. */
export const actionLabel = (t: TFunction, a: ActionId, hasSel: boolean) =>
  a === "instruct" && hasSel ? t("editorAi.actionSel.instruct") : t(`editorAi.actions.${a}`);

export function PromptBar({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const store = c.store;
  const sel = useEd(store, (s) => s.sel);
  const doc = useEd(store, (s) => s.doc);
  const ai = useAi();
  const catalog = useEditorCatalog();
  const hasSel = !!sel && !isEmpty(sel);
  const open = ai.open;
  const setOpen = (o: boolean) => setAi({ open: o });
  const picked = ai.pick;
  const setAction = (a: ActionId) => setAi({ pick: a });
  // Without a pick: Edit selection on a selection, Edit image without one.
  const action: ActionId =
    picked && !(ACTION_DEFS[picked].selection === "need" && !hasSel) ? picked : "instruct";
  const [prompts, setPrompts] = useState<Partial<Record<ActionId, string>>>({});
  const [offers, setOffers] = useState<Partial<Record<ActionId, string>>>({});
  const [count, setCount] = useState(1);
  const [strength, setStrength] = useState(30);
  const [preset, setPreset] = useState<ExpandPreset>("grow");
  const [fillHole, setFillHole] = useState(false);
  const [part, setPart] = useState<Part>("face");
  const [invert, setInvert] = useState(false);
  const [refs, setRefs] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [loras, setLoras] = useState<PickedLora[]>([]);
  const [scope, setScope] = useState<"image" | "layer">("image");
  const activeId = useEd(store, (s) => s.active);
  const activeLayer = doc.layers.find((l) => l.id === activeId);
  // Without a selection, Edit image and Upscale can take the active pixel layer alone.
  const scoped =
    (action === "instruct" || action === "upscale") &&
    !hasSel &&
    doc.layers.length > 1 &&
    (activeLayer?.kind === "raster" || activeLayer?.kind === "generative");
  const def = ACTION_DEFS[action];
  // One prompt per action: a selection text is not a fill prompt.
  const prompt = prompts[action] ?? "";

  const prefs = useAiPrefs();
  // Edit styles and the ranking come from the Arena data and curated tags.
  const [intelReady, setIntelReady] = useState(false);
  useEffect(() => void loadIntel().then(setIntelReady), []);
  const choices = useMemo(
    () => choicesFor(action, catalog),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-rank once the data is in
    [action, catalog, intelReady],
  );
  const models = choices.map((x) => x.model);
  // Picked in this session, or by a preset: also a local model that must be downloaded first.
  const mine = choices.find((x) => offerKey(x.model) === offers[action]);
  const resolved = mine
    ? { choice: mine, auto: false }
    : resolveChoice(choices, prefs.last[action], offerKey);
  const model = resolved?.choice.model;
  /** A model by hand, kept for this action; "" is Auto again. */
  const pickOffer = (v: string) => {
    setOffers((o) => ({ ...o, [action]: v || undefined }));
    setLast(action, v);
  };
  const best = resolveChoice(choices, undefined, offerKey)?.choice;
  const priceOf = (m: CatalogModel) =>
    estimate(
      { action, model: m, prompt: "", count: 1, references: [], strength: 0.3 },
      [1024, 1024],
    );
  const picks = useMemo(
    () => picksFor(choices, priceOf),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the price depends on the action alone
    [choices],
  );
  // Picks, recommended models, the chosen one and, with the switch on, every compatible model.
  const listed = choices.filter(
    (x) =>
      prefs.showAll || x.recommended || x.model === model || picks.some((k) => k.model === x.model),
  );
  const plain = modelChoices(
    listed.map((x) => x.model),
    t,
    taskFor(action),
  );
  const optionOf = (m: CatalogModel) =>
    plain.find((o) => o.providers.some((k) => k.id === offerKey(m)))?.id;
  const pickNote = new Map(
    [...picks].reverse().map((k) => [optionOf(k.model), t(`editorAi.picks.${k.kind}`)]),
  );
  const options = plain.map((o) => {
    const why = listed.find((x) => o.providers.some((k) => k.id === offerKey(x.model)))?.reason;
    return { ...o, note: pickNote.get(o.id) ?? (why && t(`editorAi.reason.${why}`)) };
  });
  const pickIds = [...new Set(picks.flatMap((k) => optionOf(k.model) ?? []))];
  const recommendedIds = [
    ...new Set(
      listed
        .filter((x) => x.recommended)
        .flatMap((x) =>
          options
            .filter((o) => o.providers.some((p) => p.id === offerKey(x.model)))
            .map((o) => o.id),
        ),
    ),
  ];
  const canHarmonize =
    !!activeLayer && activeLayer.kind !== "adjustment" && doc.layers[0] !== activeLayer;
  const blocked = unavailable(action, catalog, hasSel, canHarmonize);
  // Ratio-only endpoints cannot grow every side alike.
  const ratioOnly =
    model?.expand?.shape === "aspect_ratio" || model?.expand?.shape === "target_size";
  const shape: ExpandPreset = ratioOnly && preset === "grow" ? "1:1" : preset;
  const sides = action === "expand" ? expandSides(shape, doc.width, doc.height) : undefined;
  const layerArea = action === "harmonize" && activeLayer ? layerBox(activeLayer, doc) : null;
  const bounds = layerArea ?? (hasSel && sel ? selBounds(sel) : null);
  const target =
    action === "harmonize"
      ? (activeId ?? undefined)
      : scoped && scope === "layer" && (action === "instruct" || action === "upscale")
        ? (activeId ?? undefined)
        : undefined;
  // The region the model will see: marked on the stage while the bar is open.
  const frame =
    bounds &&
    (def.onLayer || def.selection !== "none") &&
    def.result !== "local" &&
    action !== "bg_replace"
      ? regionFor(action, bounds, doc.width, doc.height)
      : null;
  const size = snapSize(frame?.w ?? doc.width, frame?.h ?? doc.height);
  const spec = model && {
    action,
    model,
    prompt: def.prompt === "none" ? "" : prompt,
    name: t(`editorAi.actions.${action}`),
    count: def.result === "layer" ? count : 1,
    references: refs,
    strength: strength / 100,
    sides,
    fillHole,
    part,
    invert,
    target,
    loras: model?.lora ? loraInput(loras) : [],
  };
  const onDevice = !!model && isLocal(model);
  const missing = model && isLocal(model) && !model.installed ? model : null;
  const catalogPrice = spec && !onDevice ? estimate(spec, size) : null;
  const quoteKey =
    spec && !onDevice
      ? `${offerKey(spec.model)}|${JSON.stringify(priceInput(spec, size))}|${spec.count}`
      : "";
  const [quoted, setQuoted] = useState<{ key: string; usd: number | null } | null>(null);
  useEffect(() => {
    if (!spec || onDevice || getState().scenario !== "live") return;
    let stale = false;
    const timer = window.setTimeout(() => {
      // The provider's free quote where it has one, as in the Composer; the catalog price otherwise.
      void live
        .quote(spec.model, priceInput(spec, size))
        .then(
          (usd) =>
            !stale && setQuoted({ key: quoteKey, usd: usd === null ? null : usd * spec.count }),
        )
        .catch(() => undefined);
    }, 400);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // The key covers model, input and count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);
  const price = quoted?.key === quoteKey && quoted.usd !== null ? quoted.usd : catalogPrice;
  const local = def.result === "local";
  const remover = modelsFor("remove", catalog).find((m) => !isLocal(m) || m.installed);
  const slots = (model?.media.images ?? []).reduce((n, s) => n + s.max, 0);
  const needsPrompt = def.prompt === "required" && !prompt.trim();
  const style = model && !def.tasks.some((k) => model.tasks.includes(k)) ? editStyle(model) : null;
  // A command typed for a model that paints what it is told to show: offer one that follows it.
  const follower =
    style && style !== "instruct" && isCommand(prompt)
      ? choices.find(
          (x) => editStyle(x.model) === "instruct" && !(isLocal(x.model) && !x.model.installed),
        )?.model
      : undefined;
  const running = ai.phase !== null;
  const [elapsed, setElapsed] = useState(0);
  // Long local runs (the subject matte) count seconds so the bar never looks frozen.
  useEffect(() => {
    if (ai.phase !== "local") return;
    const since = ai.since;
    const id = window.setInterval(() => setElapsed(Math.round((Date.now() - since) / 1000)), 1000);
    return () => {
      window.clearInterval(id);
      setElapsed(0);
    };
  }, [ai.phase, ai.since]);

  const run = async () => {
    if (local) {
      await startRun(c, {
        action,
        model: models[0] as CatalogModel,
        prompt: "",
        count: 1,
        references: [],
        strength: 0,
      });
      if (fillHole && remover && c.store.s.sel)
        await startRun(c, {
          action: "remove",
          model: remover,
          prompt: "",
          count: 1,
          references: [],
          strength: 0,
        });
      return;
    }
    if (spec) await startRun(c, spec);
  };

  if (!open)
    return (
      <div className="edp-ai is-docked is-closed">
        <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={() => setOpen(true)}>
          {t("editorAi.open")}
        </Button>
      </div>
    );

  return (
    <AiFloat
      c={c}
      bounds={bounds}
      frame={frame}
      label={t("editorAi.title")}
      contextLabel={t("editorAi.contextArea")}
    >
      <div className="edp-ai-row">
        <Sparkles className="edp-ai-icon" aria-hidden />
        <div className="edp-ai-action">
          <Select
            compact
            aria-label={t("editorAi.action")}
            value={action}
            onValueChange={(v) => setAction(v as ActionId)}
            options={GROUPS.flatMap((g) =>
              ACTION_GROUPS[g].map((a) => ({
                value: a,
                label: actionLabel(t, a, hasSel),
                group: t(`editorAi.groups.${g}`),
                disabled: ["selection", "layer"].includes(
                  unavailable(a, catalog, hasSel, canHarmonize)?.reason ?? "",
                ),
              })),
            )}
          />
        </div>
        {def.prompt !== "none" && (
          <Input
            className="edp-ai-prompt"
            aria-label={t("editorAi.prompt")}
            placeholder={t(
              (action === "instruct" && hasSel
                ? "editorAi.placeholderSel.instruct"
                : action === "fill" && style === "instruct"
                  ? "editorAi.placeholderInstruct.fill"
                  : `editorAi.placeholder.${action}`) as TKey,
            )}
            value={prompt}
            onChange={(e) => setPrompts((p) => ({ ...p, [action]: e.target.value }))}
          />
        )}
        {def.prompt === "none" && (
          <span className="t-meta fg-2 edp-ai-hint">{t(`editorAi.hint.${action}` as TKey)}</span>
        )}
        <AiPresetsMenu
          current={{
            action,
            prompt,
            count,
            strength,
            ...(model && !isLocal(model) ? { model: offerKey(model) } : {}),
          }}
          onApply={(p) => {
            if (!(ACTIONS as readonly string[]).includes(p.action)) return;
            const a = p.action as ActionId;
            setAction(a);
            setPrompts((x) => ({ ...x, [a]: p.prompt }));
            setCount(p.count);
            setStrength(p.strength);
            const want = p.model;
            if (want && modelsFor(a, catalog).some((m) => offerKey(m) === want))
              setOffers((o) => ({ ...o, [a]: want }));
            if (
              want &&
              !prefs.showAll &&
              !choicesFor(a, catalog).some((x) => x.recommended && offerKey(x.model) === want)
            )
              setAiPrefs({ showAll: true });
          }}
        />
        <IconButton
          label={t("editorAi.guide.open")}
          icon={<CircleHelp />}
          onClick={() => store.set({ dialog: "models" })}
        />
        <IconButton
          label={t("editorAi.close")}
          icon={<ChevronDown />}
          onClick={() => setOpen(false)}
        />
      </div>
      {blocked?.reason === "noModel" ? (
        <div className="edp-ai-row edp-ai-blocked">
          <span className="t-meta fg-2">
            {t("editorAi.noModel", {
              tasks: blocked.tasks.map((k) => t(`tasks.${k}` as TKey)).join(", "),
            })}
          </span>
          <Button size="sm" variant="ghost" onClick={() => openOnboarding("providers")}>
            {t("onboarding.setUpProvider")}
          </Button>
        </div>
      ) : blocked?.reason === "selection" || blocked?.reason === "layer" ? (
        <div className="edp-ai-row edp-ai-blocked">
          <span className="t-meta fg-2">
            {t(blocked.reason === "layer" ? "editorAi.needLayer" : "editorAi.needSelection")}
          </span>
        </div>
      ) : (
        <div className="edp-ai-row">
          {!local && model && (
            <div className="edp-ai-model">
              <ModelSelect
                aria-label={t("editorAi.model")}
                wide
                models={options}
                value={offerKey(model)}
                onValueChange={pickOffer}
                auto={{
                  label: t("editorAi.auto", { model: best?.model.name ?? "" }),
                  note: best && t(`editorAi.why.${whyKey(best)}` as TKey),
                  on: !!resolved?.auto,
                }}
                picks={{ heading: t("editorAi.topPicks"), values: pickIds }}
                pinned={{ heading: t("editorAi.recommended"), values: recommendedIds }}
                header={
                  <Switch
                    label={t("editorAi.showAll")}
                    checked={prefs.showAll}
                    onCheckedChange={(on) => setAiPrefs({ showAll: on })}
                  />
                }
              />
            </div>
          )}
          {model && !local && model.lora && (
            <LoraPick model={model} value={loras} onChange={setLoras} />
          )}
          {scoped && (action === "instruct" || action === "upscale") && (
            <Select
              compact
              aria-label={t("editorAi.scope")}
              value={scope}
              onValueChange={(v) => setScope(v as "image" | "layer")}
              options={(["image", "layer"] as const).map((k) => ({
                value: k,
                label: t(`editorAi.scopes.${k}`),
              }))}
            />
          )}
          {action === "expand" && (
            <Select
              compact
              aria-label={t("editorAi.expandTo")}
              value={shape}
              onValueChange={(v) => setPreset(v as ExpandPreset)}
              options={EXPAND_PRESETS.filter((p) => !ratioOnly || p !== "grow").map((p) => ({
                value: p,
                label: p === "grow" ? t("editorAi.expandGrow") : p,
              }))}
            />
          )}
          {action === "select_subject" && (
            <Select
              compact
              aria-label={t("editorLocal.target")}
              value={invert ? "background" : "subject"}
              onValueChange={(v) => setInvert(v === "background")}
              options={(["subject", "background"] as const).map((k) => ({
                value: k,
                label: t(`editorLocal.targets.${k}`),
              }))}
            />
          )}
          {action === "select_parts" && (
            <Select
              compact
              aria-label={t("editorLocal.part")}
              value={part}
              onValueChange={(v) => setPart(v as Part)}
              options={(Object.keys(PART_CLASSES) as Part[]).map((k) => ({
                value: k,
                label: t(`editorLocal.parts.${k}`),
              }))}
            />
          )}
          {action === "detail" && (
            <Select
              compact
              aria-label={t("editorAi.strength")}
              value={String(strength)}
              onValueChange={(v) => setStrength(Number(v))}
              options={[15, 30, 45].map((n) => ({
                value: String(n),
                label: t("editorAi.strengthValue", { n }),
              }))}
            />
          )}
          {action === "extract" && (
            <Checkbox
              label={t("editorAi.fillHole")}
              checked={fillHole}
              disabled={!remover}
              onCheckedChange={setFillHole}
            />
          )}
          {def.result === "layer" && (
            <Select
              compact
              aria-label={t("editorAi.variants")}
              value={String(count)}
              onValueChange={(v) => setCount(Number(v))}
              options={[1, 2, 3, 4].map((n) => ({
                value: String(n),
                label: t("editorAi.variantCount", { count: n }),
              }))}
            />
          )}
          {slots > 1 && (
            <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => setPicking(true)}>
              {refs.length
                ? t("editorAi.referencesN", { count: refs.length })
                : t("editorAi.references")}
            </Button>
          )}
          {refs.length > 0 && (
            <IconButton
              label={t("editorAi.clearReferences")}
              icon={<X />}
              onClick={() => setRefs([])}
            />
          )}
          <div className="edp-ai-run">
            <span className="t-mono fg-2 edp-ai-price">
              {local
                ? fillHole && remover && !isLocal(remover)
                  ? t("editorAi.priceUnknown")
                  : t("editorAi.free")
                : running
                  ? ai.phase === "local"
                    ? t("editorAi.localElapsed", { s: elapsed })
                    : t(`editorAi.phase.${ai.phase}` as TKey)
                  : onDevice
                    ? t("editorLocal.free")
                    : price !== null
                      ? t("editorAi.price", { usd: formatUsd(price) })
                      : t("editorAi.priceUnknown")}
            </span>
            {ai.phase === "local" ? (
              <Button size="sm" variant="ghost" onClick={cancelLocalRun}>
                {t("common.cancel")}
              </Button>
            ) : missing ? (
              <DownloadButton id={missing.model} />
            ) : (
              <Button
                size="sm"
                variant="primary"
                loading={running}
                disabled={running || needsPrompt || (!local && !model)}
                onClick={() => void run()}
              >
                {t("editorAi.run")}
              </Button>
            )}
          </div>
        </div>
      )}
      {!blocked && (
        <p className="t-meta fg-2 edp-ai-effect">
          {t(`editorAi.effect.${effectKey(action, hasSel, !!target)}` as TKey)}{" "}
          {resolved?.auto && !local && t(`editorAi.autoWhy.${whyKey(resolved.choice)}` as TKey)}
        </p>
      )}
      {!blocked && follower && (
        <p className="t-meta edp-ai-effect edp-warn" role="status">
          {t("editorAi.commandWarning")}{" "}
          <Button size="sm" variant="ghost" onClick={() => pickOffer(offerKey(follower))}>
            {t("editorAi.useModel", { model: follower.name })}
          </Button>
        </p>
      )}
      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(ids) => {
          setPicking(false);
          setRefs((r) => [...r, ...ids].slice(0, Math.max(0, slots - 1)));
        }}
      />
    </AiFloat>
  );
}

const GAP = 8;
/** The bar takes most of the stage, 600 to 820 px, and always fits it. */
export const barWidth = (stage: number) =>
  Math.round(Math.min(stage - 2 * GAP, Math.max(600, Math.min(820, stage * 0.75))));

/**
 * The bar's frame: floats under the selection while it is on screen, docks to the bottom otherwise.
 * It alone follows the view, so panning and zooming re-render this box and not the bar's contents
 * (model lists, prices), which arrive as the same `children` element and are skipped by React.
 */
function AiFloat({
  c,
  bounds,
  frame,
  label,
  contextLabel,
  children,
}: {
  c: Ctx;
  bounds: Rect | null;
  /** The region sent to the model, drawn dashed on the stage. */
  frame: Rect | null;
  label: string;
  contextLabel: string;
  children: ReactNode;
}) {
  const view = useEd(c.store, (s) => s.view);
  const dw = useEd(c.store, (s) => s.doc.width);
  const dh = useEd(c.store, (s) => s.doc.height);
  const [stage, setStage] = useState<{ w: number; h: number } | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [barH, setBarH] = useState(150);
  useEffect(() => {
    const el = document.querySelector(".edp-stage");
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setStage({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    const own = new ResizeObserver(() => bar.current && setBarH(bar.current.offsetHeight));
    if (bar.current) own.observe(bar.current);
    return () => {
      ro.disconnect();
      own.disconnect();
    };
  }, []);
  const width = stage ? barWidth(stage.w) : undefined;
  let place: { left: number; top: number } | null = null;
  if (bounds && stage && width) {
    const D = { w: dw, h: dh };
    const [x0] = docToCss(view, D, stage, bounds.x, bounds.y);
    const [x1, y1] = docToCss(view, D, stage, bounds.x + bounds.w, bounds.y + bounds.h);
    const top = y1 + 12;
    if (top + barH + GAP <= stage.h && top > 0)
      place = {
        left: Math.max(GAP, Math.min((x0 + x1 - width) / 2, stage.w - width - GAP)),
        top,
      };
  }
  let box: { left: number; top: number; width: number; height: number } | null = null;
  if (frame && stage) {
    const D = { w: dw, h: dh };
    const [x0, y0] = docToCss(view, D, stage, frame.x, frame.y);
    const [x1, y1] = docToCss(view, D, stage, frame.x + frame.w, frame.y + frame.h);
    box = { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
  }
  return (
    <>
      {box && (
        <div className="edp-ai-context" style={box} aria-hidden>
          <span className="edp-ai-context-label t-meta fg-2">{contextLabel}</span>
        </div>
      )}
      <div
        ref={bar}
        className={cx("edp-ai", !place && "is-docked")}
        style={{ width, ...place }}
        role="group"
        aria-label={label}
      >
        {children}
      </div>
    </>
  );
}

/** A data URL for a variant (the CSP has no `blob:`). */
async function variantUrl(docId: string, ref: PixelRef): Promise<string> {
  if ("asset" in ref) return fullOf(ref.asset) ?? `media://asset/${ref.asset}`;
  const b = await blobGet(docId, ref.file);
  return await new Promise<string>((ok) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.readAsDataURL(b);
  });
}

function Thumb({ docId, refv, blur }: { docId: string; refv: PixelRef; blur: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    void variantUrl(docId, refv).then((u) => !gone && setUrl(u));
    return () => {
      gone = true;
    };
  }, [docId, refv]);
  return url ? <img src={url} alt="" className={cx(blur && "is-blurred")} /> : <span />;
}

export function VariantsStrip({ c }: { c: Ctx }) {
  const { t } = useTranslation();
  const ai = useAi();
  const doc = useEd(c.store, (s) => s.doc);
  const blurAll = useStudio((s) => s.blurAll);
  const revealed = useStudio((s) => s.revealed);
  const l = ai.strip ? findLayer(doc.layers, ai.strip) : null;
  if (!l || l.kind !== "generative") return null;
  const gen = l.gen;
  const similar = similarSpec(l);
  const hide = (v: boolean) =>
    c.store.set({ doc: updateLayer(c.store.s.doc, l.id, (x) => ({ ...x, visible: !v })) });
  return (
    <div className="edp-variants" role="group" aria-label={t("editorAi.variantsTitle")}>
      <span className="t-meta fg-2">
        {t("editorAi.variantOf", { n: gen.chosen + 1, count: gen.variants.length })}
      </span>
      <div className="edp-variants-list">
        {gen.variants.map((v, i) => (
          <button
            key={i}
            type="button"
            className={cx("edp-variant", i === gen.chosen && "is-active")}
            aria-label={t("editorAi.variantN", { n: i + 1 })}
            aria-pressed={i === gen.chosen}
            onClick={() => void chooseVariant(c, l.id, i)}
          >
            <Thumb
              docId={c.store.s.docId}
              refv={v}
              blur={blurAll && "asset" in v && !revealed.has(v.asset)}
            />
          </button>
        ))}
      </div>
      <IconButton
        label={t("editorAi.compare")}
        icon={<Eye />}
        onPointerDown={() => hide(true)}
        onPointerUp={() => hide(false)}
        onPointerLeave={() => hide(false)}
      />
      <Button
        size="sm"
        variant="ghost"
        icon={<RefreshCw />}
        disabled={ai.phase !== null}
        loading={ai.phase !== null}
        onClick={() => void regenerate(c, l, gen.prompt)}
      >
        {t("editorAi.regenerateFor", { price: regenPrice(l, gen.prompt, t) })}
      </Button>
      {similar && (
        <Button
          size="sm"
          variant="ghost"
          icon={<Copy />}
          title={t("editorAi.similarHint", { model: similar.model.name })}
          disabled={ai.phase !== null}
          onClick={() => void startRun(c, similar)}
        >
          {t("editorAi.similarFor", { price: specPrice(similar, l, t) })}
        </Button>
      )}
      <IconButton
        label={t("editorAi.discard")}
        icon={<Trash2 />}
        onClick={() => {
          c.store.commit(removeLayers(c.store.s.doc, [l.id]), "discard");
          setAi({ strip: null });
        }}
      />
      <Button size="sm" variant="primary" icon={<Check />} onClick={() => setAi({ strip: null })}>
        {t("editorAi.accept")}
      </Button>
    </div>
  );
}

/** `useEditorCatalog` outside React. */
export function editorCatalog(): CatalogModel[] {
  const cat = catalogOf(getState());
  return [
    ...(getState().scenario === "live" ? cat : [...cat, ...editorSamples()]),
    ...localOffers(modelsState().list),
  ];
}

function modelOf(l: GenerativeLayer): CatalogModel | undefined {
  return editorCatalog().find((m) => m.provider === l.gen.provider && m.model === l.gen.model);
}

export function regenSpec(l: GenerativeLayer, prompt: string) {
  const model = modelOf(l);
  if (!model) return null;
  const p = l.gen.params;
  const refs = Array.isArray(p.references) ? p.references : [];
  return {
    action: (ACTIONS as readonly string[]).includes(l.gen.action)
      ? (l.gen.action as ActionId)
      : ("fill" as const),
    model,
    prompt,
    count: 1,
    references: refs.filter((x): x is string => typeof x === "string"),
    strength: typeof p.strength === "number" ? p.strength : 0.3,
    layerId: l.id,
  };
}

const SIMILAR = new Set<string>(["fill", "instruct", "bg_replace", "relight", "expand"]);

/** One more variant like the chosen one: the layer's own model when it takes commands, else Auto's. */
export function similarSpec(l: GenerativeLayer): RunSpec | null {
  if (!SIMILAR.has(l.gen.action)) return null;
  const own = modelOf(l);
  const model =
    own && editStyle(own) === "instruct"
      ? own
      : defaultChoice(choicesFor("instruct", editorCatalog()), aiPrefs().last.instruct, offerKey);
  if (!model) return null;
  return {
    action: "instruct",
    model,
    prompt: l.gen.prompt,
    count: 1,
    references: [],
    strength: 0,
    layerId: l.id,
    similar: true,
  };
}

/** Price of one more variant, for the label next to Regenerate. */
const regenPrice = (l: GenerativeLayer, prompt: string, t: TFunction) =>
  specPrice(regenSpec(l, prompt), l, t);

function specPrice(spec: RunSpec | null, l: GenerativeLayer, t: TFunction) {
  if (spec && isLocal(spec.model)) return t("editorLocal.free");
  const usd = spec ? estimate(spec, snapSize(l.gen.region.w, l.gen.region.h)) : null;
  return usd !== null ? t("editorAi.price", { usd: formatUsd(usd) }) : t("editorAi.priceUnknown");
}

async function regenerate(c: Ctx, l: GenerativeLayer, prompt: string) {
  const spec = regenSpec(l, prompt);
  if (spec) await startRun(c, spec);
}

/** Properties of a generative layer: what made it, the prompt to change, Regenerate. */
export function GenerativeSection({ c, layer }: { c: Ctx; layer: GenerativeLayer }) {
  const { t } = useTranslation();
  const ai = useAi();
  const [prompt, setPrompt] = useState(layer.gen.prompt);
  const model = modelOf(layer);
  const action = (ACTIONS as readonly string[]).includes(layer.gen.action)
    ? (layer.gen.action as ActionId)
    : null;
  return (
    <Section label={t("editorAi.generative")}>
      <p className="t-meta fg-2">
        {t("editorAi.madeWith", {
          action: action ? t(`editorAi.actions.${action}`) : layer.gen.action,
          model: model?.name ?? layer.gen.model,
        })}
      </p>
      {action && ACTION_DEFS[action].prompt !== "none" && (
        <Textarea
          aria-label={t("editorAi.prompt")}
          value={prompt}
          rows={3}
          onChange={(e) => setPrompt(e.target.value)}
        />
      )}
      {!model && <p className="t-meta fg-3">{t("editorAi.modelGone")}</p>}
      <p className="t-mono fg-2">{regenPrice(layer, prompt, t)}</p>
      <div className="ed-actions">
        <Button
          size="sm"
          variant="primary"
          icon={<RefreshCw />}
          disabled={!model || ai.phase !== null}
          loading={ai.phase !== null}
          onClick={() => void regenerate(c, layer, prompt)}
        >
          {t("editorAi.regenerate")}
        </Button>
        {layer.gen.variants.length > 1 && (
          <Button size="sm" variant="ghost" onClick={() => setAi({ strip: layer.id })}>
            {t("editorAi.variantsN", { count: layer.gen.variants.length })}
          </Button>
        )}
      </div>
    </Section>
  );
}
