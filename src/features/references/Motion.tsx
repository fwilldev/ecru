import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  ChevronRight,
  Clapperboard,
  Film,
  ImagePlus,
  Maximize2,
  WandSparkles,
  X,
} from "lucide-react";
import {
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  PanelHeader,
  ScrollArea,
  Segmented,
  Select,
  Textarea,
  cx,
  toast,
} from "../../components";
import { offerKey } from "../../data/catalog";
import { budgetLeft, catalogOf, getState, useStudio } from "../../data/store";
import { inTauri } from "../../shell/window-controls";
import { characterModels, characterOutfits, recommendedFirst } from "../../characters/characters";
import { characterText, outfitView, parseCharacter } from "../../characters/fields";
import {
  MOTION_PRESETS,
  MOTION_RATIOS,
  SCENES,
  framePrompt,
  motionEstimate,
  motionInput,
  motionModels,
  motionPrompt,
  runMotion,
  takesDrivingVideo,
  type MotionJob,
} from "../../characters/motion";
import type { TKey } from "../../i18n";
import { phraseOf } from "../../characters/phrase";
import { runStep, type Step } from "../../characters/studio";
import { CostLine, EstimateLine, ModelChoice, overBudget } from "./Characters";
import { AssetPicker, Lightbox, Thumb, thumbOf } from "./common";

const fail = (title: string) => (err: unknown) =>
  toast({ tone: "err", title, description: String(err instanceof Error ? err.message : err) });

const CUSTOM = "custom";
const BASE = ":base";

/**
 * Motion: turns a saved character into a short video. A preset (or own) motion in a scene, then
 * either the character images go straight to an R2V model, or the edit model first places the
 * character in the scene as a start frame for an I2V model.
 */
export function MotionStudio({ characterId, onBack }: { characterId: string; onBack: () => void }) {
  const { t } = useTranslation();
  const characters = useStudio((s) => s.characters);
  const catalog = useStudio(catalogOf);
  const [chId, setChId] = useState(characterId);
  const ch = characters.find((c) => c.id === chId) ?? characters[0];
  const [outfit, setOutfit] = useState(BASE);
  const [preset, setPreset] = useState<string>(MOTION_PRESETS[0].id);
  const [custom, setCustom] = useState("");
  const [scene, setScene] = useState<string>(SCENES[0].text);
  const [ratio, setRatio] = useState<string>(MOTION_RATIOS[0]);
  const videoModels = motionModels(catalog);
  const [modelKey, setModelKey] = useState<string | undefined>();
  const model = videoModels.find((m) => offerKey(m) === modelKey) ?? videoModels[0];
  const edits = recommendedFirst(characterModels(catalog), (x) => x.model);
  const [editKey, setEditKey] = useState<string | undefined>();
  const editModel = edits.find((x) => offerKey(x.model) === editKey)?.model ?? edits[0]?.model;
  const [wantFrame, setWantFrame] = useState(false);
  const [frames, setFrames] = useState<string[]>([]);
  const [frame, setFrame] = useState<string | undefined>();
  const [framing, setFraming] = useState(false);
  const [video, setVideo] = useState<string | undefined>();
  const [pickVideo, setPickVideo] = useState(false);
  const [zoom, setZoom] = useState({ open: false, id: "" });
  const [sending, setSending] = useState(false);

  if (!ch)
    return (
      <div className="page">
        <PanelHeader title={t("motion.title")} />
        <EmptyState
          icon={<Film />}
          title={t("characters.missing")}
          actions={<Button onClick={onBack}>{t("characters.back")}</Button>}
        />
      </div>
    );

  const outfits = characterOutfits(ch);
  const dress = outfits.find((o) => o.name === outfit);
  const spec = parseCharacter(ch.description);
  const p = MOTION_PRESETS.find((x) => x.id === preset);
  const motion = preset === CUSTOM ? custom : (p?.motion ?? "");
  const base = { motion, scene, ratio, phrase: phraseOf(ch), wear: dress?.prompt ?? "" };

  // R2V takes the character images; an I2V-only model needs a start frame.
  const canDirect = !!model?.tasks.includes("r2v");
  const canFrame = !!model?.tasks.includes("i2v");
  const frameMode = canFrame && (!canDirect || wantFrame);

  const job: MotionJob | null = model
    ? {
        model,
        prompt: motionPrompt(base),
        ratio,
        images: ch.images,
        outfit: dress?.name,
        frame: frameMode ? frame : undefined,
        video,
      }
    : null;
  const ready = !!job && !!motion.trim() && (!frameMode || !!frame);
  const input = job && ready ? motionInput(job) : null;

  const anchor = (view: string) => ch.images.find((i) => i.view === view)?.assetId;
  const frameRefs = [anchor("face"), anchor(dress ? outfitView(dress.name, "front") : "body")]
    .concat(dress ? [] : [anchor("three_quarter")])
    .filter((x): x is string => !!x);
  const frameStep: Step | null =
    editModel && frameRefs.length
      ? {
          view: "body",
          model: editModel,
          prompt: framePrompt({
            ...base,
            frame: preset === CUSTOM ? "" : (p?.frame ?? ""),
            who: characterText(spec.fields),
          }),
          refs: frameRefs,
          count: 2,
          ratio,
          character: ch.name,
        }
      : null;

  const makeFrames = () => {
    if (!frameStep || framing) return;
    if (overBudget(frameStep)) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setFraming(true);
    runStep(frameStep)
      .then(
        (made) => {
          const ids = made.map((a) => a.id);
          setFrames((f) => [...ids, ...f]);
          if (ids[0] && !frame) setFrame(ids[0]);
        },
        fail(t("characters.generateFailed")),
      )
      .finally(() => setFraming(false));
  };

  const send = () => {
    if (!job || !input || sending) return;
    if (!inTauri || getState().scenario !== "live") {
      toast({ tone: "info", title: t("motion.desktopOnly") });
      return;
    }
    const est = motionEstimate(job);
    const left = budgetLeft(getState());
    if (est && left !== null && est.totalUsd > left + 1e-9) {
      toast({ tone: "warn", title: t("composer.blocker.budget") });
      return;
    }
    setSending(true);
    runMotion(job, ch.name)
      .then(
        () => toast({ tone: "ok", title: t("motion.started", { name: ch.name }) }),
        fail(t("motion.failed")),
      )
      .finally(() => setSending(false));
  };

  return (
    <div className="page">
      <PanelHeader
        title={t("motion.titleOf", { name: ch.name })}
        actions={
          <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={onBack}>
            {t("characters.back")}
          </Button>
        }
      />
      <ScrollArea className="page-body">
        <div className="refs-col mo">
          <p className="fg-2">{t("motion.intro")}</p>
          <div className="mo-row">
            <Field label={t("motion.character")}>
              {(id) => (
                <Select
                  id={id}
                  value={ch.id}
                  onValueChange={(v) => {
                    setChId(v);
                    setOutfit(BASE);
                    setFrames([]);
                    setFrame(undefined);
                  }}
                  options={characters.map((c) => ({ value: c.id, label: c.name }))}
                />
              )}
            </Field>
            <Field label={t("motion.outfit")}>
              {(id) => (
                <Select
                  id={id}
                  value={dress ? dress.name : BASE}
                  onValueChange={setOutfit}
                  options={[
                    { value: BASE, label: t("motion.baseOutfit") },
                    ...outfits.map((o) => ({ value: o.name, label: o.name })),
                  ]}
                />
              )}
            </Field>
          </div>

          <section className="mo-section" aria-labelledby="mo-motion">
            <h3 id="mo-motion" className="t-label">
              {t("motion.motion")}
            </h3>
            <div className="ib-tiles" role="group" aria-labelledby="mo-motion">
              {[...MOTION_PRESETS.map((x) => x.id), CUSTOM].map((id) => (
                <button
                  key={id}
                  type="button"
                  className="ib-tile"
                  aria-pressed={preset === id}
                  onClick={() => setPreset(id)}
                >
                  {t(`motion.preset.${id}` as TKey)}
                </button>
              ))}
            </div>
            {preset === CUSTOM && (
              <Textarea
                aria-label={t("motion.customLabel")}
                rows={2}
                autoFocus
                placeholder={t("motion.customHint")}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            )}
          </section>

          <section className="mo-section" aria-labelledby="mo-scene">
            <h3 id="mo-scene" className="t-label">
              {t("motion.scene")}
            </h3>
            <Input
              aria-labelledby="mo-scene"
              value={scene}
              placeholder={t("motion.sceneHint")}
              onChange={(e) => setScene(e.target.value)}
            />
            <div className="cs-chips">
              {SCENES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="cs-chip"
                  aria-pressed={scene === s.text}
                  onClick={() => setScene(s.text)}
                >
                  {t(`motion.sceneOption.${s.id}`)}
                </button>
              ))}
            </div>
          </section>

          <section className="mo-section">
            <span className="t-label">{t("motion.format")}</span>
            <Segmented
              mono
              aria-label={t("motion.format")}
              value={ratio}
              onValueChange={(v) => {
                setRatio(v);
                setFrames([]);
                setFrame(undefined);
              }}
              options={MOTION_RATIOS.map((r) => ({ value: r, label: r }))}
            />
          </section>

          <section className="mo-section">
            <span className="t-label">{t("motion.videoModel")}</span>
            {videoModels.length ? (
              <ModelChoice
                label={t("motion.videoModel")}
                models={videoModels}
                value={model}
                onChange={(m) => {
                  setModelKey(offerKey(m));
                  setVideo(undefined);
                }}
              />
            ) : (
              <p className="t-meta fg-3">{t("motion.noModels")}</p>
            )}
            {canDirect && canFrame && (
              <Segmented
                aria-label={t("motion.path")}
                value={wantFrame ? "frame" : "direct"}
                onValueChange={(v) => setWantFrame(v === "frame")}
                options={[
                  { value: "direct", label: t("motion.pathDirect") },
                  { value: "frame", label: t("motion.pathFrame") },
                ]}
              />
            )}
            {model && (
              <p className="t-meta fg-3">
                {t(frameMode ? "motion.pathFrameHint" : "motion.pathDirectHint")}
              </p>
            )}
          </section>

          {model && takesDrivingVideo(model) && (
            <section className="mo-section">
              <span className="t-label">{t("motion.driving")}</span>
              <span className="t-meta fg-3">{t("motion.drivingHint")}</span>
              {video ? (
                <div className="ib-photo-pick">
                  <Thumb id={video} />
                  <IconButton
                    size="sm"
                    label={t("motion.drivingRemove")}
                    icon={<X />}
                    onClick={() => setVideo(undefined)}
                  />
                </div>
              ) : (
                <Button size="sm" icon={<ImagePlus />} onClick={() => setPickVideo(true)}>
                  {t("motion.drivingPick")}
                </Button>
              )}
              <AssetPicker
                kind="video"
                open={pickVideo}
                onOpenChange={setPickVideo}
                onPick={(ids) => {
                  setPickVideo(false);
                  setVideo(ids[0]);
                }}
              />
            </section>
          )}

          {frameMode && (
            <section className="mo-section" aria-labelledby="mo-frame">
              <h3 id="mo-frame" className="t-label">
                {t("motion.frame")}
              </h3>
              <span className="t-meta fg-3">{t("motion.frameHint")}</span>
              <div className="mo-row">
                <ModelChoice
                  label={t("characters.editModel")}
                  models={edits.map((x) => x.model)}
                  suitable={(m) => !!edits.find((x) => x.model === m)?.suitable}
                  value={editModel}
                  onChange={(m) => setEditKey(offerKey(m))}
                />
                <Button
                  icon={<WandSparkles />}
                  loading={framing}
                  disabled={!frameStep || !motion.trim()}
                  onClick={makeFrames}
                >
                  {t(frames.length ? "motion.frameMore" : "motion.frameMake")}
                </Button>
                <CostLine step={frameStep} />
              </div>
              {!frameRefs.length && <p className="t-meta err-text">{t("motion.noImages")}</p>}
              {frames.length > 0 && (
                <div className="mo-frames">
                  {frames.map((id) => (
                    <div key={id} className="cs-cand-wrap">
                      <button
                        type="button"
                        className={cx("cs-cand", frame === id && "is-chosen")}
                        aria-pressed={frame === id}
                        aria-label={t("characters.choose")}
                        onClick={() => setFrame(id)}
                      >
                        <img src={thumbOf(id)} alt="" />
                      </button>
                      <IconButton
                        size="sm"
                        className="cs-cand-zoom"
                        label={t("characters.zoom")}
                        icon={<Maximize2 />}
                        onClick={() => setZoom({ open: true, id })}
                      />
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <details className="cs-sheet-prompt">
            <summary className="t-label">
              <ChevronRight aria-hidden />
              {t("characters.promptPreview")}
            </summary>
            <p className="t-mono t-meta fg-2">{job?.prompt ?? ""}</p>
          </details>

          <div className="mo-go">
            <EstimateLine model={input ? (job?.model ?? null) : null} input={input} count={1} />
            <Button
              variant="primary"
              icon={<Clapperboard />}
              loading={sending}
              disabled={!ready}
              onClick={send}
            >
              {t("motion.generate")}
            </Button>
          </div>
        </div>
      </ScrollArea>
      <Lightbox
        open={zoom.open}
        list={frames}
        id={zoom.id}
        chosen={frame}
        onMove={(id) => setZoom({ open: true, id })}
        onPick={(id) => {
          setFrame(id);
          setZoom((z) => ({ ...z, open: false }));
        }}
        onClose={() => setZoom((z) => ({ ...z, open: false }))}
      />
    </div>
  );
}
